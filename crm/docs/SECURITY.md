# Security and Threat Model (outline)

Status: outline for Founder review · 2026-09-26. Baseline: **OWASP ASVS 4.0 Level 2**. Filled in per phase; pre-go-live pen-test checklist in Phase 8.

## 1. Assets

| Asset                                                                 | Sensitivity      | Where                                                   |
| --------------------------------------------------------------------- | ---------------- | ------------------------------------------------------- |
| Passport numbers, national IDs, Emirates ID, passport scans           | Critical         | `passport.*_enc`, MinIO `documents` bucket              |
| HR records, compensation, candidate CVs                               | Critical         | `hr` schema (RLS), MinIO `hr` bucket                    |
| Payment data (no card data stored; gateway tokens only), bank details | Critical         | `finance` schema, `*_enc`                               |
| Meta System User token, app secret, gateway keys, API keys            | Critical         | `integration_credential` (encrypted), server `.env` 600 |
| Chat history and media                                                | High             | `messages` partitions, MinIO                            |
| Audit log                                                             | High (integrity) | `audit_logs` hash chain                                 |
| Business config, pricing, margins                                     | Medium           | Postgres                                                |

## 2. Trust boundaries

Internet → Caddy → (web | api) → Postgres/Redis/MinIO (private network) · Meta/gateway webhooks → api · worker → external APIs · admin tools reachable only via WireGuard · client-uploaded content served from `files.mignasllc.com` (separate origin).

## 3. STRIDE outline per surface

### 3.1 Staff login and sessions

| Threat | Example                            | Controls                                                                                                                                                                                                                                                                                 |
| ------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S      | Credential stuffing, phishing      | Argon2id, Google Authenticator code on each new device (ADR 0008), breached-password check, lockout + notification, anomaly alerts (new country/device), optional IP allowlist L0/L1                                                                                                     |
| T      | Session fixation, cookie tampering | HttpOnly/Secure/SameSite=Lax cookies, rotation on login/MFA, signed tokens                                                                                                                                                                                                               |
| R      | "I didn't do that"                 | Audit log with IP, UA, request ID, hash chain                                                                                                                                                                                                                                            |
| I      | Token leakage                      | Short-lived access (≤ 15 min) + rotating refresh with reuse detection; sessions slide: each refresh extends to 400 days (the browser cookie maximum), so a device stays signed in until Sign out, and a new device always signs in (sessions can be revoked per device; ADR 0008 update) |
| D      | Login flood                        | Rate limits per IP/account, bot protection                                                                                                                                                                                                                                               |
| E      | Privilege escalation via role edit | Role changes need L0 + audit; impersonation needs reason, banner, audit                                                                                                                                                                                                                  |

### 3.2 Payments

| Threat                           | Controls                                                           |
| -------------------------------- | ------------------------------------------------------------------ |
| Forged gateway webhook           | Signature verification + server-to-server re-fetch of the payment  |
| Replay / duplicate callbacks     | Dedupe on gateway event ID; unique `(gateway, gateway_payment_id)` |
| Amount tampering in payment link | Amount/currency set server-side; mismatch → hold + alert           |
| Insider refund fraud             | Maker–checker above threshold, anomaly alerts, immutable documents |
| Duplicate payments               | Detection rule + finance alert                                     |

### 3.3 Documents

| Threat                     | Controls                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| Malware upload             | MIME sniffing, size limits, ClamAV before availability, no execution, separate origin               |
| IDOR on file URLs          | Presigned URLs ≤ 5 min, generated only after authz check; bucket private                            |
| Data exfiltration by staff | Watermarked previews, permissioned download, export approvals, audit on every view of critical docs |
| Loss                       | Versioning, offsite replication, encrypted backups                                                  |

### 3.4 Webhooks (Meta, gateways, Lead Ads)

| Threat           | Controls                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Spoofed payloads | `X-Hub-Signature-256` HMAC (constant-time compare) with app secret; reject + alert on failure   |
| Replay           | Dedupe on message/event ID; raw payload stored; timestamp sanity checks                         |
| Flood / DoS      | Enqueue-only handler (< 200 ms), body size limit, rate limit per source, queue backpressure     |
| Silent failure   | Scheduled `subscribed_apps` health check; alert on zero inbound for N minutes in business hours |

### 3.4a WhatsApp by QR code (ADR 0073)

| Threat                                    | Controls                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Stolen session reads and sends as someone | Keys encrypted per number (AES-256-GCM), never in a response or log; unlinking logs out and deletes them |
| QR code seen by someone else              | Owner and Founder only, encrypted at rest, expires in seconds, `no-store`                                |
| Spam or a ban                             | Daily limit, random gaps, same-message limit and STOP enforced on the server                             |
| Library compromised                       | Exact versions, install scripts blocked, own container with no published port                            |

### 3.5 Client portal

| Threat                          | Controls                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Account takeover via OTP        | OTP rate limits, short expiry, device binding                                                          |
| Cross-client data access (IDOR) | Every portal query bound to session's contact ID; permission tests with two clients                    |
| Seeing HR/internal data         | Portal API is a separate controller set exposing only `portal:*` DTOs; internal notes never serialized |
| XSS via chat content            | Output encoding, strict CSP with nonces, sanitised rich text                                           |

## 4. Platform controls (summary)

- Transport: TLS 1.2+/HSTS preload, CSP with nonces, `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy.
- Input: Zod on every input, parameterised queries only, SSRF allowlist for server-side fetches (media downloads only from Meta CDN hosts [verify list]).
- Crypto: AES-256-GCM envelope encryption; data keys wrapped by a master key held outside the DB (file on host with 600 perms, or sops/age); rotation runbook.
- Secrets: never in git (gitleaks in CI + pre-commit), `.env.example` documented.
- VPS: non-root deploy user, SSH keys only, UFW, fail2ban, unattended-upgrades, no public DB/Redis/MinIO ports, admin UIs behind WireGuard.
- CI: dependency audit, Trivy, Semgrep/CodeQL, gitleaks, ZAP baseline on staging.
- Alerting: failed-login spikes, permission-denial spikes, exports, impersonation, webhook signature failures, token expiry.

## 5. Compliance tooling

UAE PDPL (Federal Decree-Law No. 45 of 2021) and GDPR: privacy notices, consent ledger, lawful basis per purpose, data-subject request workflow, processing register, breach log and notification workflow, candidate anonymisation after retention. Legal review is the Founder's responsibility; the system provides tooling only.

## 6. To be completed

- Full data-flow diagrams per surface (Phase 0).
- Abuse cases for automations and broadcasts (Phase 6).
- WebRTC/TURN threat model (Phase 7).
- Pen-test checklist and ZAP results (Phase 8).
