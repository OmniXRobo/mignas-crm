# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow SemVer.

## [Unreleased]

### Added

- Replies from the CRM on consultants' own WhatsApp Business app numbers (ADR 0053): consultants (and managers and admins, who see every chat) can now answer, send files and templates on those chats from the CRM; messages go out from the consultant's number and also show on their phone. Only the number's owner can start new chats on it; the chats still stay with their owner and stay hidden from other consultants. The 24-hour rule and Cloud API pricing apply to messages sent from the CRM. English and Arabic.
- Social media management (ADR 0051, migration 0035): a content library with photos and videos, captions, hashtags, links, brand, department, category, campaign and templates; publish now, once, on a repeat (every n hours, daily, every few days, chosen weekdays, monthly, several times a day, between dates or for n posts) or by hand; publishing groups; a month, week and day calendar with drag and drop; recurring schedules to pause, resume, edit and stop; publishing history with Try again; and a dashboard. Facebook Pages publish photos and videos, Instagram publishes Reels. Places without an official posting API (Facebook and LinkedIn Groups, LinkedIn profiles, TikTok, Pinterest, YouTube, Snapchat, WhatsApp Channels and Status) get by-hand tasks with the caption and files ready and a reminder. Publishing rules: gap between posts, daily maximum, no repeats, catch-up after downtime, approval. English and Arabic.
- Lead automation (ADR 0052, migration 0035, module `lead_automation`): every new lead from Meta lead forms, click-to-WhatsApp ads, WhatsApp chats and the new intake API goes to a team or consultant by rules on Meta campaign, ad set, ad and form IDs (then names), the WhatsApp number, the ad clicked, keywords, service, country, language and UTM; teams share by round robin (safe for simultaneous leads), weighted round robin, least workload or skills, skipping people on leave; returning customers stay with their consultant; unmatched leads wait in an unassigned queue; repeat enquiries are linked; escalation reassigns or notifies when nobody replies; every decision is logged with its rule and reason. Meta campaign sync, rule testing, a dashboard and new Marketing Manager, Sales Manager and Department Manager roles. Off until an admin switches it on. English and Arabic.
- Google Gemini as a Text AI for social posts (ADR 0050): in Settings → Social media → AI the admin picks "Google Gemini (free tier)", saves the Gemini API key (stored encrypted) and chooses one of the models Google's free tier covers; Facebook and Instagram captions are then drafted with Gemini. When the free quota runs out the post is kept with a clear message: the earlier captions stay, or the captions can be written by hand and sent for approval with the new "Send for approval" button; nothing falls back to a paid service. Post photos are now a separate choice, "We upload our own photos (free)" or "AI photos with OpenAI (paid)": staff can upload their own JPEG, PNG or WebP photo when asking for a post or on any draft, and it is cut to each platform's size and never replaced by the AI. Approval and scheduling are unchanged. English and Arabic.
- Attendance office range, lateness and leave (ADR 0049, migration 0034): admins set the office on a map (or type it, or use their own location) with a radius, default 100 m, in Attendance → Settings; staff can then sign in and out only within that range and get a clear message with the distance when they are outside. Settings also hold working hours, grace minutes and working days: the day's first sign-in after start plus grace is marked late. Admins give leave (annual, sick, unpaid, day off, other) in the new Leave tab. The new Monthly tab counts, per person, working days, present, late (and minutes), leave, absent and hours, with each day's status; staff see only their own month. Staff are told on their Attendance page, and on the phone app, when they are late, marked absent after the working day, or given leave. The office location is field-encrypted; refusals, leave changes and absences are in the audit log without coordinates. English and Arabic.
- Attendance (ADR 0048, migration 0033, module `attendance`): staff sign in and out of work on the new Attendance page and the CRM saves where they were each time (the device's location, field-encrypted). A header sign shows who is signed in. With Settings → Live location on, staff who agree share their location every few minutes while signed in and the CRM or phone app is open, with a visible "Sharing location" sign; they can stop at any time. Team leaders see their department and admins everyone: who is in now on a map, a report of days and hours with sign-in and sign-out places, and each day's route. Forgotten shifts close by themselves after a set number of hours; old tracking points are deleted after a set number of days. Every sign-in, sign-out, consent change and look at someone's route is in the audit log, without coordinates. English and Arabic, light and dark.
- Social media (ADR 0047, migration 0032): connect Facebook Pages with their Instagram accounts, X, LinkedIn Pages and YouTube channels in Settings → Social media; their comments and private messages come into one Social inbox where admins assign each chat to one or two consultants, who see and answer only their own. Posts: ask the AI for a post or set a weekly plan; it writes a caption per platform and makes the photo in each platform's size two days ahead, admins and the new Social Media Manager role get a notification, and approved posts publish on time by themselves. TikTok and Snapchat show "Not available yet" until those platforms approve access. English and Arabic, light and dark.
- Cinematic client portal (my.mignasllc.com only; the staff CRM is unchanged): a moving emerald, gold and blue aurora behind glass cards, neon glowing buttons, a welcome banner with the logo in a golden orbit, a big live trading screen with a rainbow frame, a counting equity figure, a ticker of open trades and a glowing equity chart, a new sign-in and sign-up page, and a bottom tab bar on phones. Light and dark, English and Arabic; motion stops for people who ask for reduced motion.
- Phone-app notifications (ADR 0029, migration 0018): the Mignas CRM app registers for Firebase notifications after sign-in; every new WhatsApp message rings the phones of whoever holds the chat, or of everyone who can take it while nobody does, with the customer's name and the message, and tapping opens the chat. Signing out stops them. Off until the worker has `FCM_SERVICE_ACCOUNT`.
- New chats by ad (ADR 0028, migration 0017): customers from a Facebook or Instagram ad go to the people chosen for that ad (Chats > Assign chats > New chats by ad); chats show an "Ad" tag and the ad in Contact info.
- The new transparent Mignas logo everywhere (header, login, careers, privacy, favicon and phone home-screen icon).
- A public privacy policy page at /privacy on both hosts, in English and Arabic, for the Meta app's Privacy policy URL (https://crm.mignasllc.com/privacy).
- Respond.io import, from the dry run on the real export: an `--assignees` file maps Respond.io staff emails to FlyDesk logins (email or staff ID), staff replies are credited by Respond.io user id, closing notes become "Closing note" lines in the chat, and template messages keep their text.
- Recruitment (Interviews): jobs with a stage board, candidates, interview scheduling with a panel, scorecards, and an Interviews page; English and Arabic (migration 0006, ADR 0017).
- WhatsApp inbox foundation: message schema (migration 0005), webhook signature check and payload parsing.
- WhatsApp receiver: Meta webhooks are stored, then filed into contacts, chats and messages by the worker; Settings > WhatsApp connection for the Founder (migration 0007, ADR 0016).
- WhatsApp inbox (Chats): chat list with All / Mine / Unassigned and search, WhatsApp-style conversation with ticks, reactions and quoted replies, text replies inside the 24-hour window, take / assign / close chats, internal notes and a contact panel; English and Arabic, light and dark. Chats check for news every 5 seconds until realtime arrives.
- Chat files (2026-09-27): photos, videos, documents, audio and voice notes both ways, locations, a photo viewer, downloads, a "Media and documents" list in the contact panel, forwarding to up to 5 chats, and quick replies typed with / (migration 0008). Incoming files are saved to private storage and virus-scanned; outgoing files are checked against WhatsApp's limits first.
- WhatsApp calls (ADR 0018, migration 0010): incoming calls ring on any page with Answer and Decline, calls run in the browser with mute and a timer, staff call customers from the chat, and each call is added to the chat when it ends ("Voice call · 1:35", "Missed voice call"). The Founder switches calling on per number in Settings > WhatsApp connection.
- Assign chats: one screen to tick many chats and hand them to a colleague (or back to waiting) in one click, showing how many open chats each person holds.
- WhatsApp templates (ADR 0019, migration 0011): approved templates are copied from Meta and sent from the chat with their variables filled in and a preview; after 24 hours the chat offers "Send a template". Status changes arrive from Meta's template webhook.
- Opening a chat marks the customer's messages read on WhatsApp (blue ticks).
- Live updates (ADR 0020): new messages, ticks and calls appear at once instead of on the next check; the API reads `REDIS_URL`.
- New chat (ADR 0021): start a WhatsApp chat by typing a customer's number; the chat is yours and opens on "Send a template".
- Chat labels (ADR 0021, migration 0012): managers keep a shared list of coloured labels, staff put them on chats, and the chat list filters by label.
- Chats: fix a person's name, kind of contact and preferred language from the contact panel; the chat header shows when a colleague is replying (ADR 0021).
- Candidate CVs (ADR 0022, migration 0013): upload PDF, Word or photo CVs and documents on the candidate's page, virus-scanned and downloadable.
- WhatsApp interview reminders (ADR 0022): send the candidate an approved template about their interview, with the date, time, place and job filled in; the interview shows when it was reminded.

- Chats for daily work (ADR 0027, migration 0016): the chat list scrolls through every chat; Unread and Waiting for reply filters; a count on Chats and the browser tab, a sound and desktop notifications for new customer messages (Settings → Chat alerts); new chats on a number shared automatically among chosen people, fewest open chats first, with returning customers kept with their person; a Clients page listing everyone chatted with, searchable and filtered by kind.
- Respond.io import (ADR 0026): a server command copies Respond.io contacts, chats, messages and files into Chats with their original times and senders, from the API export or the Data export CSVs; safe to run again, with a per-contact check report.
- Staff IDs and Admin (ADR 0025, migration 0015): staff can sign in with a staff ID and no email; a company-wide Admin role adds staff (staff IDs or emails) but not Owners or other Admins.
- Careers page (ADR 0024, migration 0014): open jobs that HR marks "Show on the careers page" are listed at my.mignasllc.com/careers, where anyone can apply with an optional CV; applications arrive as candidates on the job's first stage.
- Temporary passwords (ADR 0023): Users → Add staff makes an account with a temporary password shown once (no expiry; replaced at first sign-in), "New temporary password" for a forgotten one, and a server script that creates many logins from a list.

### Fixed

- Facebook Page connection (#210): the CRM now checks a Page access token call by call before saving it and names the call that failed. `GET /me?fields=id,name` must answer with the Page id entered (otherwise the token is a User or System User token, or another Page's, and connecting stops with how to get the right one); `debug_token` shows the type (must be PAGE), expiry and missing permissions; then the Page, the webhook subscription, Page conversations, posts and comments are each tested on their own. Each failure shows the HTTP status, Meta's code and subcode, what it means and Meta's trace id. A "Check connection" button tests a token before connecting and re-tests a connected Page. The token is used exactly as pasted (trimmed, spaces inside refused), sent only in the `Authorization: Bearer` header, and removed from every error message; it is never swapped for another token. The connect help no longer asks for a System User token.

### Fixed (full test, 2026-12-05)

- Home: the shortcut cards for Client board, Appointments, Files, Templates, Lead forms, Social inbox and Social posts showed the word "home" under their name and logged a missing-text error; each now says what the page is for, in English and Arabic, and a new menu item without its line no longer compiles.
- With the EA store switched off (`module.ea_store`), the staff store pages (EAs, Payments, Licences, MT5 accounts, Store settings) are "not found" instead of opening empty screens with errors.
- Security updates: Next.js 16.4.6 (7 advisories fixed in 16.4.5), zod 4.6.6, nodemailer 10.1.4, fflate 0.8.3, sharp 0.35.5, and same-major floors for multer, qs, fast-uri, effect, source-map-js and mysql2. Left for later: cross-spawn 7.1.1 (Windows only, inside Prisma's CLI) is younger than the repo's one-week release-age rule until 2026-12-05 23:09 UTC, and deepmerge-ts 8 is a major version inside Prisma's config loader.

### Changed (chats)

- Respond.io import `--until`: a customer message after the cut-off is imported when FlyDesk did not receive it from WhatsApp itself, and left out only when FlyDesk has the same message (same chat, kind and text, within 10 minutes). Re-runs pair it again instead of adding it twice.

- Every staff role can handle chats. A chat assigned to a staff member is hidden from other staff; Admins and Owners see every chat (migration 0009). Chats held by the Founder show as held by "Management".

### Changed

- Staying signed in: a device in use stays signed in; each refresh moves the session's end to 30 days from now (staff sessions were a fixed 7 days). A new device still signs in (ADR 0008).

- Invite links last 30 days instead of 72 hours, and the invite email is signed by Mignas LLC (ADR 0023).
- The Founder is hidden everywhere: recruitment pages and chat notes show "Management" instead of the Founder's name (ADR 0015 addendum).

- Light-theme success and warning colours are slightly darker so status labels stay readable on grey panels.
- Buttons darken on hover instead of fading, so their text stays readable.

- Every password field has a show/hide eye button.
- Staff can change their password in Settings; an account created with a one-time password must replace it before anything else (migration 0004).
- The Founder is hidden from every other role: user lists, roles screen, audit log, and management actions (ADR 0015).
- The API starts on an unseeded database and reports it as not ready instead of crashing.
- Phase 0 foundations (2026-09-26):
  - Monorepo, shared RBAC/ABAC engine and contracts.
  - Prisma schema with a partitioned, hash-chained audit log and field encryption.
  - API: sign-in with password plus Google Authenticator once per device, users, roles, audit, feature flags, client portal OTP.
  - Web app: staff shell and client portal, EN/AR RTL, four green themes.
  - BullMQ worker: outbox relay, audit partitions, nightly chain check.
  - Tests: unit, integration and Playwright.
  - ADRs 0002–0012.

### Removed

- Passkeys, recovery codes and step-up re-authentication, at the Founder's request (ADR 0008).
- Kick-off planning docs: CLAUDE.md, understanding/risks, architecture, data model, RBAC matrix, Respond.io migration plan, security outline, UI spec and design tokens, brand assets.
