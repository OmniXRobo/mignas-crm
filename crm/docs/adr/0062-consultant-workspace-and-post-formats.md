# ADR 0062: Consultant workspace, self-service WhatsApp and post formats

Date: 2026-12-16 · Status: accepted

## Context

One production upgrade asked for three things without rebuilding the CRM:

1. **Easy WhatsApp for consultants.** A consultant should connect their own WhatsApp Business
   app number from a "My WhatsApp" menu (Meta sign-in, QR code in the app, allow contact and
   history sync) with no tokens or ids to type, then work their chats inside the CRM. Admins see
   every consultant's number and performance; managers their team's; consultants their own.
   Connected, Synchronizing, Disconnected and Connection error states with Check Connection and
   Reconnect. Only Meta's official platform.
2. **Post formats.** Every format each platform offers (photo, several photos, carousel, video,
   Reel, Story, Short, document, pin), only those the connected accounts support, with
   recommended sizes per platform and format, previews, custom AI picture sizes and the format in
   Publishing History.
3. **A simpler consultant screen.** Consultants see Dashboard, My Leads, My Customers, My
   WhatsApp, Follow-ups, Tasks and My Profile; lead automation, rules, users, roles and other
   admin screens stay with Admins and managers, enforced by the API too. "Assign to Colleague"
   for chats and leads with a note, history and a notice to the colleague.

Embedded Signup with the WhatsApp Business app ("coexistence") already existed (ADR 0034, 0053)
but only the Founder could link a number, from Settings › WhatsApp.

## Decision

1. **My WhatsApp** (`/my-whatsapp`, `GET/POST /whatsapp/mine…`). Any staff member who answers
   chats (`conversation.reply`) runs the same Embedded Signup (`featureType:
whatsapp_business_app_onboarding`) and the API links the number **to the person who
   connected it** (`integration.business_app_self_linked` in the audit log). The Meta app id,
   secret and Embedded Signup configuration stay in Settings › WhatsApp (Founder); until they are
   saved My WhatsApp says "not set up yet" (503 from the API). A number another colleague holds
   is refused (409); an administrator moves it. Status in plain words, from the account:
   Connection error (last check failed or Meta reported an error), Disconnected (Meta's
   `PARTNER_REMOVED`/offboarding, or switched off), Synchronizing (history not at 100 % within
   three days of connecting), else Connected. Check Connection stores `last_check_at`,
   `last_check_ok`, `last_check_error` on `channel_accounts` (migration 0041); Reconnect runs the
   signup again for the same number; "Copy contacts and history again" asks Meta within its
   24-hour window. A line above the chat list shows the number and its state. Admins and
   managers (`conversation.assign`) get every consultant's number with chats waiting for a reply,
   unread, sent and received in seven days (`GET /whatsapp/team`).
2. **Unread on phone-app numbers.** Customer messages on a consultant's number now count as
   unread like any other chat, and a reply sent from the phone clears it, so the chat list,
   badges and My WhatsApp show real counters. Read receipts are still never sent from the CRM for
   these numbers (the phone owns them).
3. **Assign to Colleague** (`conversation.transfer`: own for staff, all for team leaders,
   managers, Admins). A consultant hands a chat they hold, or a lead given to them, to an active
   colleague (never the hidden Founder, ADR 0015) with an optional note. The chat's assignment
   history records method `transfer` ("Handed to X by Y"), the note is kept as an internal note,
   the contact's owner follows (except on phone-app numbers), the colleague gets a notice on the
   bell and on their phone, and the audit log has `conversation.transferred` /
   `lead.transferred`. A chat on a consultant's own number stays with its owner (ADR 0034): the
   colleague gets the same customer on the main business number. Managers keep Assign.
4. **Consultant menu.** A consultant is level 3 without `conversation.assign`. Their menu:
   Dashboard, My Leads (`/my-leads`, their own leads with answered/not answered, follow-ups and
   history), My Customers, My WhatsApp, Follow-ups, Tasks, Appointments, Attendance, Files, the
   social inbox if they hold it, and My Profile. Admin addresses show "no access" even when typed;
   the API refuses them by permission as before (tested).
5. **Follow-ups and tasks** (`staff_tasks`, `task.read`/`task.manage`: own for staff, department
   for team leaders and department managers, all for sales managers and above). Due dates in the
   person's time zone, priority, notes, linked to a chat or lead; reminder notice 15 minutes
   before (worker `tasks.remind`, every minute, each reminder claimed once); managers can give
   one to a colleague. The bell (`staff_notices`) lists handed-over chats and leads, given tasks
   and reminders; the worker pushes them to the phone app (`notices.push`).
6. **Post formats** (`social_contents.post_type`, default `auto` = the files decide, as before;
   `social_post_targets.post_type` and `extra_image_keys`). `PLATFORM_FORMATS` in
   `@flydesk/shared` lists what each platform offers, published automatically or prepared for a
   person, with the recommended size, most photos and longest video; Create Post shows only
   formats a connected account offers, the platforms for each, sizes per platform and format,
   previews cut at that size, and leaves accounts that lack the format unticked. Automatic:
   Facebook text, photo, several photos (unpublished `/photos` joined with `attached_media`),
   video, Reel (`/video_reels` start, upload, finish) and Story (`/photo_stories`,
   `/video_stories`); Instagram photo, carousel (2–10 items), Reel and Story; LinkedIn text, photo
   and several photos (MultiImage, 2–20); X text, photo and up to four photos. Prepared for a
   person: LinkedIn video and documents, X video, YouTube, TikTok, Pinterest, Snapchat (no
   approval or no public API, ADR 0054, 0061).
7. **Fitting photos.** A photo whose shape is within 6 % of the format is filled (losing at most
   a thin edge); otherwise the whole photo is placed inside the frame on a blurred copy of
   itself, so text, logos and contact details are never cut or stretched. Originals are kept. AI
   pictures are drawn at the format's size or a size typed by hand (256–4096 px a side).
8. **Patches change only what is sent.** Zod 4's `.partial()` keeps field defaults, so approving
   a post (a PATCH with only `status`) reset its caption, hashtags and settings to their
   defaults; lead team and escalation patches had the same flaw. Patch schemas are now built with
   `patchShape()`, which drops defaults.

## Consequences

- Existing data is untouched: migration 0041 only adds columns with defaults, two tables and
  role grants (`ON CONFLICT DO NOTHING`); `post_type` `auto` keeps how existing posts publish.
- Meta must approve the app for the WhatsApp Business app onboarding (Tech Provider) before
  consultants outside the business's own portfolio can connect; until the administrator saves
  the configuration My WhatsApp explains this instead of offering a broken button.
- Facebook Reels and Stories count against Meta's 30 API posts per 24 hours per Page; Instagram
  against 100 per 24 hours.
- A consultant who loses a chat by handing it over no longer sees it (the inbox scope rule).
