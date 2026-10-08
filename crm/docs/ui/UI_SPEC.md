# UI Spec: Workspace wireframes and navigation maps

Status: draft for Founder review · 2026-09-26. Tokens: `DESIGN_TOKENS.md`. Visual preview of the tokens and Workspace layout is published as a separate page (link in the kick-off thread). High-fidelity screens come in Phase 0 (shells) and Phase 1 (Workspace) as Playwright screenshots, light + dark, LTR + RTL.

## 1. Workspace, desktop (≥ 1280 px)

```
┌────┬──────────────────────────┬─────────────────────────────────────────────┬──────────────────────────┐
│RAIL│ CHAT LIST (~30%)         │ CONVERSATION                                │ CONTACT INFO (collapsible)│
│ 64 │                          │                                             │ 360 px                    │
│ px │ [Inbox ▾ All]   [✎][⋮]  │ (●) Ahmed Al-Mansoori   +971 50 … · WA Sales│ ( photo )                 │
│    │ 🔍 Search or start a new │     Last message 14:02  [📞][🔍][👤 Assign] │ Ahmed Al-Mansoori         │
│ 💬 │    chat                  │                        [⏰ Snooze][✓ Resolve]│ +971 50 … · BSUID · @user │
│ 📞 │ (Unread)(Awaiting)(SLA!) │─────────────────────────────────────────────│ UAE resident · EN/AR      │
│ 📣 │ (Mine)(Labels ▾)(Stage▾)│         ── Today ──                         │ Source: CTWA ad "Schengen │
│ 👥 │──────────────────────────│ ┌──────────────────────┐                    │   Summer" · Score 72      │
│ 🧭 │ (●) Ahmed Al-Mansoori  14:02│ │ Hi, I need Schengen  │                    │ Stage: Qualified · Owner: │
│ 🗂 │  ✓✓ Please send pass…  (2)│ │ visa for August      │ 13:58              │   Sara · Tags [VIP]       │
│ ✈️ │  [WA] [Schengen] 👤Sara ⏱│ └──────────────────────┘                    │ Consent: WA opt-in ✓      │
│ ☑️ │──────────────────────────│                    ┌──────────────────────┐ │───────────────────────────│
│ 📊 │ (●) Maria Santos     13:40│                    │ Sure! Which country  │ │[Deals][Cases][Bookings]   │
│    │  🎤 Voice message 0:14    │                    │ first? — Sara  ✓✓ 14:00│ │[Invoices][Media][Tasks]  │
│    │  [IG] [Hotel]             │                    └──────────────────────┘ │[Timeline]                 │
│    │──────────────────────────│ ┌─ NOTE ───────────────────────────────────┐│  Visa case VC-2026-0142   │
│    │ (●) +44 7700 …       Yday │ │ @Omar he's a repeat client, offer        ││  Schengen · France · Docs │
│    │  📄 bank_statement.pdf    │ │ insurance bundle                   Sara ││  collection  ▓▓▓░░ 3/5    │
│ ⚙️ │  [WA Visa] SLA 2m ⚠      │ └──────────────────────────────────────────┘│───────────────────────────│
│    │  …virtualised list…      │  ⓘ Sara assigned this chat to herself      │ Quick actions:            │
│ ◐  │                          │  Omar is replying…                          │ [+Lead][+Case][+Booking]  │
│(me)│                          │─────────────────────────────────────────────│ [Quote][Invoice][Pay link]│
│    │                          │ Window closes in 21h 14m   [Reply | Note]   │ [Request docs][Follow-up] │
│    │                          │ [😊][📎] Type a message… (/ quick replies) [🎤]│                          │
└────┴──────────────────────────┴─────────────────────────────────────────────┴──────────────────────────┘
```

Notes:

- Rail items: Chats, Calls, Broadcasts, Contacts, Pipelines, Cases, Bookings, Tasks, Reports; bottom: Settings, theme toggle, avatar with presence.
- Chat row: 72 px, avatar 48 px, name, preview with ticks, time, unread badge, pinned/muted icons, channel badge, labels, assignee avatar, SLA dot.
- When the 24 h window is closed the composer becomes: `Window closed · [Send template ▾]` → picker → variables → preview → estimated cost → Send.
- Header shows "Last message 14:02" (never "online"/"last seen").
- RTL: whole layout mirrors (rail on the right, inbound bubbles on the right); timestamps and phone numbers stay LTR-isolated.

## 2. Workspace, mobile (< 768 px)

```
 List                     Chat                      Contact info
┌──────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐
│ OmniX Global Ai   [🔍][⋮]   │ │ ← (●) Ahmed   [📞][⋮]│ │ ←  Contact info      │
│ (All)(Unread)(Mine)… │ │  Last message 14:02  │ │     ( photo )        │
│──────────────────────│ │──────────────────────│ │ Ahmed Al-Mansoori    │
│ (●) Ahmed      14:02 │ │ ┌──────────────┐     │ │ +971 50 …            │
│  ✓✓ Please send… (2) │ │ │ Hi, I need…  │     │ │ Stage · Owner · Tags │
│ ◀ swipe: archive/pin │ │ └──────────────┘     │ │ [Deals][Cases][…]    │
│ (●) Maria      13:40 │ │      ┌─────────────┐ │ │ Quick actions        │
│  🎤 0:14             │ │      │ Sure! ✓✓    │ │ │ [+Case][Quote][Pay]  │
│ …                    │ │      └─────────────┘ │ │                      │
│                 (✎)  │ │ [😊] Message… [📎][🎤]│ │                      │
│──────────────────────│ └──────────────────────┘ └──────────────────────┘
│ 💬 Chats 📞 Calls 🗂 Cases ☑️ Tasks ≡ More │
└──────────────────────┘
```

Swipe actions (archive, pin, mark unread), long-press menu, floating new-chat button, hold-to-record voice notes with slide-to-cancel.

## 3. Navigation map per portal

### L0 Founder (soft.omnixglobalai.com)

```
Cockpit (3D globe, KPIs)
├─ Workspace (all inboxes incl. Recruitment)
├─ Sales: Leads · Deals (Kanban/Table) · Quotes · Pipelines
├─ Cases: Visa · Immigration · Appointments · Passport custody
├─ Bookings: All · Itineraries · Suppliers · Deadlines
├─ Finance: Invoices · Payments · Refunds · Credit notes · Reconciliation · Commissions · Daily close
├─ Marketing: Campaigns · Broadcasts · Templates · Attribution · Segments
├─ HR: Requisitions · Jobs · Candidates · Interviews · Offers · Employees · Leave
├─ Automation: Flows · Bots · Runs
├─ Tasks & Calendar
├─ Reports: Dashboards · Report builder · Scheduled
└─ Back-desk: Users & teams · Roles & permissions · Integrations & secrets · Channels · Feature flags · Audit log · Approvals · Data (import/export/DSR) · Migration (Respond.io) · System health · Settings
```

### L1 Owner

Same as L0 minus: Integrations & secrets (health view only), Feature flags, Impersonation, API keys. Home = Business dashboard.

### L2 Manager (example: Visa Ops Manager)

```
Team dashboard
├─ Workspace (department inboxes + team queues)
├─ Cases: Visa (dept) · Workload board · SLA risks · Appointments
├─ Contacts (dept scope)
├─ Approvals (within limits)
├─ Tasks & Calendar
└─ Reports (team)
```

HR Manager additionally sees the whole HR section; other managers never do (except interview-panel scorecards).

### L3 Executive

```
My Day (tasks, SLAs, targets, commission)
├─ Workspace (mine + my queues)
├─ My leads / deals · My cases · My bookings (by role)
├─ Contacts (own)
├─ Tasks & Calendar
└─ My performance
```

### L4 Client (user.omnixglobalai.com, mobile-first, bottom tabs)

```
Home (active cases timeline, upcoming trips, pending actions)
├─ Messages (same thread as WhatsApp)
├─ Cases → case detail (timeline, checklist, uploads)
├─ Trips (bookings, e-tickets, itineraries)
├─ Payments (invoices, receipts, pay)
├─ Documents (vault, e-sign)
└─ Profile (details, consents, referrals, language, theme, support)
```

No HR or recruitment entries anywhere.

### Candidates (careers.omnixglobalai.com, Phase 5)

Public jobs list → job detail → apply (form or WhatsApp) → application status link. No login into the CRM.

## 4. Logo placement

| Where                                                                         | Light                       | Dark                   |
| ----------------------------------------------------------------------------- | --------------------------- | ---------------------- |
| Expanded sidebar header, login, portal header, email header                   | `logo-wide-white-bg`        | `logo-wide-black-bg`   |
| Collapsed rail, favicon, PWA, splash, chat business avatar, notification icon | `logo-square-white-bg`      | `logo-square-black-bg` |
| PDFs                                                                          | `logo-wide-white-bg` always | same                   |

Because the PNGs have opaque backgrounds, logo containers use exactly `#FFFFFF` (light) and `#000000` (dark) behind the image so edges never show. Dark theme app background is `#0A0F1A`, so the dark logo sits in a pure-black header strip.

## 5. Login screen

Split layout: left 60% lazy-loaded 3D globe with flight arcs in the theme accent colour from Dubai (static image fallback when WebGL unavailable or reduced motion); right 40% card with wide logo, email/password, then a Google Authenticator code on a new device (first sign-in: QR setup), language toggle EN/AR, theme toggle.
