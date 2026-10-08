# Architecture

Status: draft for Founder review · 2026-09-26. Stack is fixed by the master prompt §4; changes only via ADR.

## 1. Style

- **Modular monolith** (NestJS) with bounded contexts: Identity & Access, Contacts, Conversations, Sales, Visa Cases, Immigration Cases, Bookings, Finance, Documents, Recruitment, People, Marketing, Automation, Notifications, Analytics, Audit, Settings, Migration.
- Each module is `controller → application service → domain → repository`. Modules talk through application-service interfaces or domain events, never through each other's tables.
- **Transactional outbox**: domain writes and an `outbox` row commit together; a relay pushes to BullMQ. Consumers are idempotent (dedupe table keyed on event ID).
- **Adapters** for every vendor: `MessagingChannel`, `PaymentGateway`, `FlightSupplier`, `HotelSupplier`, `ESignProvider`, `AccountingExport`, `AIProvider`, `EmailProvider`, `ObjectStore`.
- Three deployables from one repo: `web` (Next.js), `api` (NestJS HTTP + Socket.IO), `worker` (BullMQ consumers + schedulers). The worker scales horizontally by queue.

## 2. System context

```mermaid
flowchart LR
  staff([Staff L0–L3<br/>browser / PWA])
  client([Clients L4<br/>browser / PWA])
  cand([Candidates])
  web[[demotravel.example website<br/>forms + chat widget]]
  subgraph FD[FlyDesk on Contabo]
    sys[FlyDesk CRM]
  end
  meta[(Meta Platform<br/>WhatsApp Cloud API · IG · Messenger<br/>Lead Ads · Marketing API · CAPI)]
  rio[(Respond.io API v2<br/>migration only)]
  pay[(Payment gateway<br/>TBD)]
  mail[(Email provider)]
  gcal[(Google / Microsoft<br/>calendar + SSO)]
  ai[(Anthropic Claude API<br/>optional)]
  gads[(Google Ads<br/>optional)]
  s3[(Offsite S3 storage<br/>backups)]

  staff --> sys
  client --> sys
  cand --> web
  web --> sys
  sys <--> meta
  rio --> sys
  sys <--> pay
  sys --> mail
  sys <--> gcal
  sys --> ai
  sys <--> gads
  sys --> s3
```

## 3. Containers

```mermaid
flowchart TB
  subgraph edge[Edge]
    caddy[Caddy<br/>TLS, HTTP/2/3, headers]
  end
  subgraph app[Application]
    web[web<br/>Next.js App Router<br/>staff + portal route groups]
    api[api<br/>NestJS REST /api/v1<br/>+ Socket.IO gateway]
    worker[worker ×N<br/>BullMQ consumers + cron]
  end
  subgraph data[Data]
    pgb[PgBouncer]
    pg[(PostgreSQL 16<br/>RLS, partitions)]
    redis[(Redis 7<br/>queues, cache, pub/sub,<br/>Socket.IO adapter)]
    minio[(MinIO<br/>SSE, presigned URLs)]
  end
  subgraph svc[Support services]
    clam[ClamAV]
    turn[coturn<br/>Phase 7]
  end
  subgraph obs[Observability, VPN-only]
    prom[Prometheus]
    graf[Grafana]
    loki[Loki + Promtail]
    kuma[Uptime Kuma]
    glitch[GlitchTip]
  end

  caddy -->|crm. / my. / careers.| web
  caddy -->|api.| api
  caddy -->|files.| minio
  web -->|REST + WS| api
  api --> pgb --> pg
  worker --> pgb
  api <--> redis
  worker <--> redis
  api --> minio
  worker --> minio
  worker --> clam
  api -. metrics/logs/errors .-> obs
  worker -. metrics/logs/errors .-> obs
```

## 4. Contabo deployment

```mermaid
flowchart TB
  internet((Internet))
  dns[DNS demotravel.example<br/>crm · my · api · files · careers · status]
  internet --> dns
  subgraph prod[Production VPS · Ubuntu 24.04 · ≥8 vCPU / 32 GB / NVMe]
    ufw[UFW: 80, 443, SSH restricted,<br/>TURN ports Phase 7, WireGuard]
    subgraph compose[docker compose --profile prod]
      caddy --> web & api
      api & worker --> pgbouncer --> postgres
      api & worker --> redis
      api & worker --> minio
      worker --> clamav
      coturn
      monitoring[prometheus · grafana · loki · promtail<br/>uptime-kuma · glitchtip]
    end
    wg[WireGuard<br/>admin access]
  end
  subgraph staging[Staging VPS · 4 vCPU / 8 GB<br/>anonymised data only]
    stg[same compose, --profile staging]
  end
  subgraph off[Offsite · Contabo Object Storage or B2]
    wal[pgBackRest WAL + base backups]
    rep[MinIO bucket replication]
  end
  gh[GitHub Actions → GHCR] -->|SSH deploy, backup-before-migrate,<br/>health check, auto-rollback| prod
  gh --> staging
  postgres --> wal
  minio --> rep
  dns --> ufw --> caddy
  wg -.-> monitoring
```

Ports never public: Postgres, PgBouncer, Redis, MinIO API/console, Grafana, GlitchTip, Prometheus.

## 5. Key sequences

### 5.1 WhatsApp inbound message

```mermaid
sequenceDiagram
  participant M as Meta Cloud API
  participant A as api /webhooks/meta
  participant R as Redis (BullMQ)
  participant W as worker
  participant DB as Postgres
  participant S as MinIO
  participant UI as Staff browser (Socket.IO)
  M->>A: POST webhook (X-Hub-Signature-256)
  A->>A: verify HMAC with app secret (constant-time)
  A->>DB: INSERT webhook_inbox (raw, encrypted, sha256 dedupe key)
  A->>R: enqueue wa.inbound(inbox_id)
  A-->>M: 200 OK (< 200 ms)
  R->>W: job
  W->>DB: dedupe on wamid (unique), skip if seen
  W->>DB: resolve ContactIdentity (BSUID → phone → create)
  W->>DB: upsert Conversation, INSERT Message, open 24h window, CTWA referral → AttributionTouch
  W->>DB: outbox: message.received
  opt has media
    W->>R: enqueue media.download(message_id)
    W->>S: fetch short-lived media URL, ClamAV scan, sharp/ffmpeg, store with hash + thumbs
  end
  W->>R: publish conversation event
  R-->>UI: message.new via Socket.IO (< 1 s)
  W->>R: enqueue automation.evaluate / assignment
```

### 5.2 WhatsApp outbound session message

```mermaid
sequenceDiagram
  participant UI as Agent composer
  participant A as api
  participant DB as Postgres
  participant R as Redis
  participant W as worker
  participant M as Meta Cloud API
  UI->>A: POST /conversations/:id/messages (Idempotency-Key)
  A->>A: authz (assignee/team), 24h window open? opt-in ok?
  A->>DB: INSERT Message(status=queued) + outbox
  A-->>UI: 202 + optimistic message
  R->>W: wa.send job (rate-limited per phone number)
  W->>M: POST /{phone-number-id}/messages
  M-->>W: wamid
  W->>DB: Message.status=sent, external_id=wamid
  M->>A: status webhooks delivered/read/failed (may be out of order)
  A->>R: enqueue wa.status
  W->>DB: apply status only if it advances state (sent, delivered, read in order, failed is terminal with reason)
  W-->>UI: ticks update via Socket.IO
```

### 5.3 Template send (window closed)

```mermaid
sequenceDiagram
  participant UI as Agent
  participant A as api
  participant DB as Postgres
  participant W as worker
  participant M as Meta
  UI->>A: GET templates?number=…&lang=…
  A->>DB: approved, not paused, category allowed for contact consent
  UI->>A: POST send-template (vars, Idempotency-Key)
  A->>A: validate variables vs template version, check opt-in + opt-out
  A->>DB: Message(type=template, est_cost from rate card) + outbox
  W->>M: POST messages {type: template}
  M-->>W: wamid
  M->>A: status webhooks incl. pricing → store actual category/cost
```

### 5.4 Payment gateway webhook

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant A as api /webhooks/payments/:gateway
  participant W as worker
  participant DB as Postgres
  C->>G: pays via payment link
  G->>A: webhook (signature)
  A->>A: adapter.verifySignature()
  A->>DB: webhook_inbox (dedupe on gateway event id)
  A-->>G: 200
  W->>G: adapter.fetchPayment(id) — confirm server-to-server, never trust payload alone
  W->>DB: one transaction: Payment(captured) unique per gateway id, allocate to Invoice, ledger entries, outbox payment.received
  W->>W: receipt PDF, WhatsApp/email confirmation, automation triggers (e.g. create visa case)
  Note over W,DB: duplicates are a no-op, amount/currency mismatch → hold + finance alert
```

### 5.5 Respond.io import and shadow sync

```mermaid
sequenceDiagram
  participant O as Operator (L0)
  participant W as worker (import queue)
  participant RIO as Respond.io API v2
  participant S as MinIO
  participant DB as Postgres
  participant M as Meta webhook (our app on same WABA)
  O->>W: start ImportJob (dry-run on staging)
  loop contacts (paged, rate-limit aware, checkpointed)
    W->>RIO: list contacts
    W->>DB: upsert Contact + identities, MigrationRecordMap(respondio id → our id)
    loop per contact messages
      W->>RIO: list messages (cursor)
      W->>S: download + re-host attachments (hash)
      W->>DB: insert Message(external_source=respondio, external_id) ON CONFLICT DO NOTHING
    end
  end
  W->>DB: reconciliation report (counts, first/last ts, media hashes)
  par Shadow mode (M2)
    M->>DB: live inbound via our webhook (dedupe on wamid)
  and every few minutes
    W->>RIO: delta sync since checkpoint (outbound, notes, assignments)
    W->>DB: merge, dedupe on wamid / respondio message id
  end
```

## 6. Cross-cutting decisions

| Topic        | Decision                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| IDs          | UUIDv7 (time-ordered) generated in app.                                                                                 |
| Time         | `timestamptz` in UTC; display in user TZ (default Asia/Dubai).                                                          |
| Money        | `bigint` minor units + `char(3)` currency; FX snapshot on quote/invoice.                                                |
| Tenancy      | `organization_id`, `branch_id` on every business table; service-layer scoping + Postgres RLS on HR, documents, finance. |
| Search       | Postgres FTS + `pg_trgm` on names, phones, message text.                                                                |
| Realtime     | Socket.IO rooms per conversation / inbox / user; Redis adapter.                                                         |
| Files        | MinIO private buckets, served only via short-lived presigned URLs on `files.demotravel.example`.                        |
| Errors       | RFC 9457 problem+json with correlation ID.                                                                              |
| Config       | Feature flags table + env; integrations show live health.                                                               |
| Partitioning | `messages`, `message_status_events`, `audit_logs`, `webhook_inbox` monthly via raw SQL + pg_partman or scheduled job.   |

ADRs: see docs/adr/ (0002 UUIDv7 · 0003 outbox · 0004 RLS scope · 0005 field encryption · 0006 Graph API pinning · 0007 modular monolith · 0008 simple staff sign-in · 0009 in-house TOTP · 0010 one web app, two hosts · 0011 rate-limit storage · 0012 TypeScript 5.9 · 0013 MinIO image · 0014 Grafana Alloy).
