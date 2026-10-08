# ADR 0027: Chats for daily work (alerts, filters, sharing new chats)

- Status: accepted
- Date: 2026-10-07
- Decider: the build thread, on the Founder's goal: every staff member works in the CRM day to day, and it must be easier for staff and Admins than Respond.io.

## Context

Respond.io gives staff a sound and a browser notification for new messages, an unread filter, a list that scrolls through every chat, and automatic assignment of new contacts. FlyDesk's Chats had none of these, and the list stopped at 50 chats. That is too few once a Respond.io history is imported (ADR 0026).

## Decision

- **The chat list scrolls through every chat.** It loads 50 at a time, and the next page starts after the last row (its last-message time, then its id), so ties and chats without messages are neither skipped nor repeated. Assign chats uses the same paging.
- **Quick filters** next to All / Mine / Waiting:
  - **Unread** shows chats with unread messages.
  - **Waiting for reply** shows chats where the customer wrote last, longest-waiting first.
  - The status menu gains **All chats** (open and closed).
- **Alerts** cover the chats a person answers: their own and the waiting queue they can see.
  - Chats in the menu shows the number of those chats with unread messages, and the browser tab shows it as "(3) …".
  - When a newer customer message arrives in those chats, the app plays a short sound, made in the browser. If the person allowed it and the tab is in the background, it also shows a desktop notification. The notification says how many chats are waiting and never shows the message text.
  - Settings → Chat alerts switches the sound and desktop notifications per device (browser storage). Sound is on by default; desktop notifications ask the browser for permission.
  - `GET /inbox/counts` adds `alertUnread` and `latestInboundAt`.
- **Sharing new chats automatically** (migration 0016, `channel_accounts.auto_assign_user_ids`).
  - The setting is per WhatsApp number, on the Assign chats screen. It can be changed by people who assign chats company-wide (Founder, Owners, Admins) and by managers whose department owns the number.
  - Choosing people switches it on. When a customer writes in a chat with nobody holding it, the chat goes to whichever chosen person has the fewest open chats; ties follow the chosen order.
  - A chat keeps its person, even after it is closed, so a returning customer reaches whoever helped them before. If that person has left (not active), the chat is handed out again, or goes back to the queue when nobody is chosen.
  - The Founder is never chosen or given chats this way (ADR 0015).
  - Each hand-out and each change of the setting is audited.

- **Clients page** (`/clients`, for anyone who reads chats). It is a table of every chat the viewer may see, open or closed, so people copied from Respond.io who have not written since can still be found. It shows name, phone, kind, who holds the chat, last message and state, and can be searched by name or phone and filtered by kind (`contactType` on the chat list) and by open or closed. A name opens the chat. It reuses the chat list's permissions, so nobody sees a client they could not see in Chats.

## Consequences

- No presence ("online") is tracked, so a chat can go to someone who is away. Managers move chats with Assign chats, and alerts reach the person.
- Several open tabs each play the sound.
