# ADR 0045: Appointments with reminders in the client's time zone

Date: 2026-12-04 · Status: accepted

## Context

Consultants promise clients a call at a time that suits the client ("call me tomorrow at 10"),
often in another country. They asked for: the time shown in the client's zone and ours, a manager
who can join and is notified too, a ring on the consultant's screen and phone shortly before, an
automatic WhatsApp to the client before the meeting saying what kind of meeting it is (phone,
WhatsApp voice or video, Zoom, Google Meet, face to face) and a WhatsApp to the manager's own
number.

## Decision

- **Appointments belong to a chat.** `appointments` stores the chat, the client, the consultant
  (the chat's assignee, else whoever booked it), an optional manager (managers and owners the
  booker may see), the start in UTC, the client's IANA time zone, the length, the kind, a link
  or place, a note and whether the client gets a WhatsApp reminder. Anyone who can reply in the
  chat can book; the consultant, the manager and managers above them can change or cancel it.
  Every change is audited (`appointment.created`, `.updated`, `.cancelled`).
- **Time zones.** The client's zone is guessed from the phone's calling code
  (`timeZoneForPhone`, one zone per code, the most populous for codes with several) and can be
  changed. The consultant types the time in the client's zone or ours; both are shown everywhere.
- **Reminder lead time is configuration** (`appointment_settings.lead_minutes`, 30 by default,
  10 to 120), set per business by managers with `integration.manage`.
- **Client reminder.** Sent by the API every 30 seconds for rows whose time has come, claimed with
  a conditional update so two API instances never send twice. Inside the 24-hour window it is a
  normal message in the client's language (English or Arabic) with the time in their zone, the
  kind and the link or place. Outside it, WhatsApp allows only templates, so the business picks an
  approved template; body variables in order: 1 client name, 2 date and time in the client's
  zone, 3 meeting kind, 4 link, place or consultant. Without a template the reminder is marked
  failed and the consultant sees it.
- **Manager WhatsApp.** Each manager may store their own WhatsApp number, encrypted with
  `FieldCrypto` (context `user.alert_phone`); impersonators cannot change it. The message is a
  template (variables: client, time in Dubai time, kind, consultant) sent from the number the
  business chooses, because a manager has normally not written to that number in the last 24
  hours. It is sent straight through the Graph API and is not stored as a chat.
- **Ringing.** The worker pushes a phone notification to the consultant and the manager at the
  lead time (`appointments.alert`, every 30 seconds, claimed once per appointment). The web app
  polls `/appointments/alarms` every 30 seconds and rings with a short repeating tone and a dialog
  until stopped; a browser notification shows when the tab is in the background.
- **A new time resets the reminders**, so a moved appointment is reminded again.

## Consequences

- WhatsApp voice and video calls are placed from the chat (ADR 0018); Zoom and Google Meet links
  are pasted for now. Generating them needs each business's own Zoom or Google Workspace account
  and is a separate step.
- A Zoom licence runs one meeting at a time (two on Business plans), so consultants sharing one
  Zoom account cannot meet at the same time; Google Meet spaces have no such limit per account.
- Status of each reminder (waiting, sent, failed) shows on every appointment card.
