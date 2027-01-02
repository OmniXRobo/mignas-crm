# RBAC Matrix

Status: draft for Founder review · 2026-09-26. The seeded default; the Founder can clone and edit roles in the Role editor. The automated permission test matrix (Phase 0) asserts exactly this table.

## Model

`permission = action : resource` granted to a role with a **scope** (`own` · `team` · `dept` · `branch` · `all`) and optional **field rules** (mask/hide). A user's effective permissions are the union of their roles. HR resources additionally require membership of the HR domain (HR department, Founder, Owners). The Founder is invisible to every other role (ADR 0015). Clients (L4) are a separate principal type and can only ever reach `portal:*` resources bound to their own contact ID.

Legend: **A** all · **B** branch · **D** own department · **T** team · **O** own/assigned · **R** read-only · **✗** none · **(ap)** needs maker–checker approval · (su) marks are void: step-up was removed by ADR 0008.

## Roles (seeded)

| Level | Roles                                                                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L0    | Founder                                                                                                                                                |
| L1    | Owner                                                                                                                                                  |
| L2    | Admin (company-wide, ADR 0025), Sales Manager, Visa Ops Manager, Immigration Manager, Bookings Manager, Finance Manager, HR Manager, Marketing Manager |
| L3    | Sales Executive, Document/Visa Executive, Booking Agent, Recruiter, Accountant, Social Media Manager (ADR 0047)                                        |
| L4    | Client                                                                                                                                                 |

## Business data

Admin (Founder, 2026-10-07; ADR 0025): a company-wide L2 role in the Management department. It has the department managers' grants at scope `all` (chats, contacts, leads, deals, quotes, approvals, reports), reads visa cases, bookings, invoices and payments, and adds staff (`user.read`, `user.invite`, `user.offboard` at `all`). Role levels limit it to granting and managing level-3 roles: it cannot create Owners, Admins or managers, change roles, or reach HR, pay, integrations, flags or secrets. Staff can sign in with a staff ID instead of an email.

Chats (Founder, 2026-09-27): every staff role handles chats. A chat assigned to a staff member is hidden from other staff; Admins (department managers), Owners and the Founder see every chat. The queue is unassigned chats on the number's department, or on a number with no department. Migration 0009 adds these grants to the seeded roles.

| Resource · action            | Founder     | Owner      | Dept Manager                     | Executive                      | Client                        |
| ---------------------------- | ----------- | ---------- | -------------------------------- | ------------------------------ | ----------------------------- |
| Conversations · read/reply   | A           | A          | A (every chat)                   | O + queues                     | own thread (portal)           |
| Conversations · assign       | A           | A          | A (one or many at once)          | ✗ (self-claim from queue only) | ✗                             |
| Internal notes               | A           | A          | A                                | O + queues                     | ✗ never visible               |
| New chat from a phone number | A           | A          | A                                | A (the chat becomes theirs)    | ✗                             |
| Contact details from a chat  | A           | A          | A                                | O + queues (where they reply)  | ✗                             |
| Labels · manage the list     | A           | A          | A                                | ✗                              | ✗                             |
| Labels · set on a chat       | A           | A          | A                                | O + queues (where they reply)  | ✗ never visible               |
| Contacts · read/edit         | A           | A          | D                                | O                              | own profile (limited fields)  |
| Contacts · merge             | A           | A          | D (ap)                           | ✗                              | ✗                             |
| Contacts · delete            | A (ap)      | A (ap)     | ✗                                | ✗                              | request via DSR               |
| Passport number · full view  | A (su)      | A (su)     | D (su) with `pii.passport.view`  | masked (last 4)                | own (masked, reveal with OTP) |
| Leads / deals                | A           | A          | D                                | O                              | ✗                             |
| Quotes · create              | A           | A          | D                                | O                              | accept own                    |
| Discounts above threshold    | A           | A (ap)     | D (ap)                           | request only                   | ✗                             |
| Cost price / margin          | A           | A          | D                                | ✗ hidden                       | ✗                             |
| Visa / immigration cases     | A           | A          | D                                | O                              | own (status, docs, messages)  |
| Change case outcome          | A           | A (ap)     | D (ap)                           | ✗                              | ✗                             |
| Passport custody log         | A           | A          | D                                | O (add events)                 | R own                         |
| Bookings                     | A           | A          | D                                | O                              | own (view, e-tickets)         |
| Suppliers / payables         | A           | A          | Bookings/Finance D               | R (Booking Agent)              | ✗                             |
| Invoices · issue             | A           | A          | Finance D                        | Accountant O                   | view/pay own                  |
| Payments · record manual     | A           | A          | Finance D                        | Accountant O                   | ✗                             |
| Refunds / write-offs         | A (ap)      | A (ap)     | Finance D (ap)                   | request only                   | request via support           |
| Commissions · view           | A           | A          | D (team)                         | own                            | ✗                             |
| Commission rules · edit      | A           | A (ap)     | ✗                                | ✗                              | ✗                             |
| Broadcasts · send            | A           | A          | Marketing D; > N recipients (ap) | ✗                              | ✗                             |
| Templates · submit to Meta   | A           | A          | Marketing D                      | ✗                              | ✗                             |
| Automations · edit/publish   | A           | A          | D (ap to publish)                | ✗                              | ✗                             |
| Reports · dashboards         | A (cockpit) | A          | D                                | own                            | ✗                             |
| Data export (CSV)            | A (su)(ap)  | A (su)(ap) | D (su)(ap)                       | ✗                              | own data (DSR)                |

## Social media (ADR 0047, module `social`)

| Resource · action                            | Founder / Owner | Admin | Team leader | Social Media Manager | Staff (consultant)           | Client |
| -------------------------------------------- | --------------- | ----- | ----------- | -------------------- | ---------------------------- | ------ |
| Social inbox · read / reply                  | A               | A     | A           | A                    | O (threads assigned to them) | ✗      |
| Social inbox · assign (up to 5 people)       | A               | A     | A           | A                    | ✗                            | ✗      |
| Social accounts · connect, app keys, AI keys | A               | A     | ✗           | A                    | ✗                            | ✗      |
| Posts and plans · ask for AI drafts          | A               | A     | ✗           | A                    | ✗                            | ✗      |
| Posts · approve, reject, edit, publish       | A               | A     | ✗           | A                    | ✗                            | ✗      |

Permissions: `social_inbox.read/reply/assign`, `social_account.manage`, `social_post.create/approve`,
`social_report.read` (ADR 0074: the social media report, its exports and the dashboard card; given to
every role that may create or approve posts or manage accounts).
Approvers get a phone notification when a draft is ready. With the module off every route answers 404.

## Attendance (ADR 0048, module `attendance`)

| Resource · action                                     | Founder / Owner | Admin | Team leader | Staff, Social Media Manager | Client |
| ----------------------------------------------------- | --------------- | ----- | ----------- | --------------------------- | ------ |
| Sign in / out, share own live location (with consent) | A               | A     | O           | O                           | ✗      |
| Attendance report, sign-in places, routes, team map   | A               | A     | D           | O (own days only)           | ✗      |
| Attendance settings, close someone's forgotten shift  | A               | A     | ✗           | ✗                           | ✗      |
| Monthly late / absent / leave counts, leave list      | A               | A     | D           | O (own row only)            | ✗      |
| Give or remove leave, office range, working hours     | A               | A     | ✗           | ✗                           | ✗      |

Permissions: `attendance.record`, `attendance.read`, `attendance.manage`. Each look at someone
else's route is audit-logged. With the module off every route answers 404. Office range, leave and
monthly counts: ADR 0049.

## HR domain (sealed)

| Resource · action           | Founder | Owner  | HR Manager | Recruiter         | Other managers                                             | Other executives | Client |
| --------------------------- | ------- | ------ | ---------- | ----------------- | ---------------------------------------------------------- | ---------------- | ------ |
| Recruitment inbox           | A       | A      | A          | O + HR queues     | ✗                                                          | ✗                | ✗      |
| Requisitions · create       | A       | A      | A          | ✗                 | own dept (request)                                         | ✗                | ✗      |
| Requisitions · approve      | A       | A (ap) | A (ap)     | ✗                 | ✗                                                          | ✗                | ✗      |
| Candidates / applications   | A       | A      | A          | O (assigned jobs) | interview panel: only scheduled candidates, scorecard only | ✗                | ✗      |
| Candidate CVs and files     | A       | A      | A          | O (assigned jobs) | ✗                                                          | ✗                | ✗      |
| WhatsApp interview reminder | A       | A      | A          | O (assigned jobs) | ✗                                                          | ✗                | ✗      |
| Offers · issue              | A       | A      | A (ap)     | ✗                 | ✗                                                          | ✗                | ✗      |
| Employees · profile         | A       | A      | A          | ✗                 | own direct reports (limited)                               | own self-service | ✗      |
| Compensation                | A (su)  | A (su) | A (su)     | ✗                 | ✗                                                          | own payslip data | ✗      |
| Leave · approve             | A       | A      | A          | ✗                 | direct reports                                             | request own      | ✗      |

## System

| Resource · action                          | Founder                             | Owner               | Managers                       | Executives | Client |
| ------------------------------------------ | ----------------------------------- | ------------------- | ------------------------------ | ---------- | ------ |
| Integrations & secrets                     | A (su)                              | health status only  | ✗                              | ✗          | ✗      |
| Role editor / permission changes           | A (su)(ap if second Founder exists) | request only        | ✗                              | ✗          | ✗      |
| Users · invite/offboard                    | A                                   | A                   | request for own team           | ✗          | ✗      |
| Impersonate ("view as")                    | A (reason + audit)                  | ✗                   | ✗                              | ✗          | ✗      |
| Feature flags, kill switches, maintenance  | A                                   | ✗                   | ✗                              | ✗          | ✗      |
| Audit log viewer                           | A                                   | A (business events) | ✗                              | ✗          | ✗      |
| Settings (pipelines, SLAs, tax, numbering) | A                                   | A                   | D (pipelines/SLAs of own dept) | ✗          | ✗      |
| API keys / outgoing webhooks               | A (su)                              | ✗                   | ✗                              | ✗          | ✗      |

## Enforcement layers

1. **API guard** on every route: `@Can('reply', 'conversation')` resolves scope into a query filter; denial → 403 problem+json + audit event.
2. **Repository scoping**: every query takes a `ScopeFilter`; unscoped repository methods don't exist outside the admin/audit module.
3. **Postgres RLS** on `hr.*`, `documents`, `finance.*` using `SET LOCAL app.user_id / app.scopes` per transaction.
4. **Field serializer** applies masks/hides by permission before responses leave the API.
5. **UI** hides what can't be used, but is never the control.

Test matrix: for each role × resource × action × scope, a fixture world (two branches, three departments, records owned by different users, one client, one candidate) asserts allowed rows returned, denied rows absent, masked fields masked.

## Social library and lead automation (ADRs 0051, 0052)

| Resource · action                                                                    | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ------------------------------------------------------------------------------------ | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| Social library, schedules (`social_post.create`)                                     | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Approve schedules (`social_post.approve`)                                            | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Destinations, groups, publishing rules (`social_account.manage`)                     | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Group library, protection limits, resume a pause (`social_account.manage`)           | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Group recommendations, library read (`social_post.create`)                           | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Posting accounts, imports, daily limit switch (`social_account.manage`)              | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Reschedule a waiting task (`social_post.create`)                                     | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Publishing through Buffer: key, channels, provider, limits (`social_account.manage`) | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| X queue: read, retry, approve, edit, cancel (`social_post.approve`)                  | A                       | A                    | A                 | ✗             | ✗                          | ✗     |
| Post to a Buffer X account limited to chosen people (`social_post.create`)           | O                       | O                    | O                 | ✗             | ✗                          | ✗     |
| Lead automation · read (`lead_routing.read`)                                         | A                       | ✗                    | A                 | A             | D                          | ✗     |
| Lead automation · rules, teams, settings, keys (`lead_routing.manage`)               | A                       | ✗                    | A                 | A             | ✗                          | ✗     |
| Assign or reassign a lead (`lead_routing.assign`)                                    | A                       | ✗                    | ✗                 | A             | D                          | ✗     |

## Consultant workspace and My WhatsApp (ADR 0062)

| Resource · action                                                   | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ------------------------------------------------------------------- | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| Assign a chat or lead to a colleague (`conversation.transfer`)      | A                       | O                    | O                 | A             | A                          | O     |
| Follow-ups and tasks · read (`task.read`)                           | A                       | O                    | O                 | A             | D                          | O     |
| Follow-ups and tasks · create, change (`task.manage`)               | A                       | O                    | O                 | A             | D                          | O     |
| My Leads (own leads; `conversation.read`)                           | O                       | O                    | O                 | O             | O                          | O     |
| My WhatsApp: connect, check, sync own number (`conversation.reply`) | O                       | O                    | O                 | O             | O                          | O     |
| Consultants' WhatsApp numbers overview (`conversation.assign`)      | A                       | ✗                    | ✗                 | A             | A                          | ✗     |

## WhatsApp by QR code (ADR 0073)

| Resource · action                                                         | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ------------------------------------------------------------------------- | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| Switch on, daily limits, link for someone (`integration.manage`)          | Founder only            | ✗                    | ✗                 | ✗             | ✗                          | ✗     |
| Own number: link, code, reconnect, unlink (`conversation.reply`)          | O                       | O                    | O                 | O             | O                          | O     |
| Write from a colleague's number, chat stays theirs (`conversation.reply`) | A                       | ✗                    | ✗                 | A             | D                          | ✗     |

The Founder can also see the code of, reconnect and unlink any number. Nobody else can.

Chats on a consultant's own number are seen by that consultant and by roles that read every chat (`conversation.read` at `all`). They never enter the open queue, even when nobody holds them.

## Company email (ADR 0065)

| Resource · action                                             | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ------------------------------------------------------------- | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| Own mailbox: connect, read, send, signature (`email.use`)     | O                       | O                    | O                 | O             | O                          | O     |
| Mail server, connected mailboxes, remove one (`email.manage`) | A                       | ✗                    | ✗                 | ✗             | ✗                          | ✗     |

Nobody can open another person's mailbox: every mail route works on the caller's own mailbox.

O = own only. A consultant's number is refused to anyone else (409); the hidden Founder is never offered as a colleague.

## WhatsApp catalogue (ADR 0063)

| Resource · action                                           | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ----------------------------------------------------------- | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| Catalogue products · add, change, remove (`catalog.manage`) | A                       | ✗                    | ✗                 | ✗             | ✗                          | ✗     |
| Make a new catalogue for a number (`integration.manage`)    | Founder only            | ✗                    | ✗                 | ✗             | ✗                          | ✗     |
| Share a contact card in a chat (`conversation.reply`)       | O                       | O                    | O                 | O             | O                          | O     |

## Lead register import and export (ADR 0067)

| Resource · action                                                   | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ------------------------------------------------------------------- | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| Import leads for a consultant, history, failed rows (`lead.import`) | A                       | ✗                    | ✗                 | A             | D                          | ✗     |
| Export the lead register (`lead.export`)                            | A                       | ✗                    | ✗                 | A             | D                          | O     |
| Lead list, details, activity (`conversation.read`, `lead.read`)     | A                       | O                    | O                 | A             | D                          | O     |
| Edit a lead, new lead by hand (`lead.update`)                       | A                       | ✗                    | ✗                 | A             | D                          | O     |

## Connected apps (ADR 0072)

| Resource · action                               | Founder / Owner / Admin | Social Media Manager | Marketing Manager | Sales Manager | Dept Manager / Team leader | Staff |
| ----------------------------------------------- | ----------------------- | -------------------- | ----------------- | ------------- | -------------------------- | ----- |
| API keys: list, make, revoke (`api_key.manage`) | Founder only            | ✗                    | ✗                 | ✗             | ✗                          | ✗     |

A key has no rights of its own: it holds the acting person's grants, cut down to the key's access. It never acts as the Founder.
