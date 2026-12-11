# ADR 0048: Attendance with location, and live location of field staff

Date: 2026-12-11 · Status: accepted

## Context

The business owner asked for attendance in the CRM: when staff sign in to work the CRM should save
their current location, and the same when they sign out; and, if possible, tracking of salesmen
while they use the web CRM or the installed app. Project rules: keep it generic and behind
configuration, encrypt sensitive fields, log activity, keep permission checks (managers see their
team, staff see their own).

## Decision

- **A module, `attendance`** (flag `module.attendance`, on by default, ADR 0036). Off: its
  permissions leave every session and its routes answer 404.
- **Permissions:** `attendance.record` (sign in and out, own consent and points), `attendance.read`
  (own for staff, department for team leaders, all for admins, owners and the Founder),
  `attendance.manage` (settings, close someone's forgotten shift; admins, owners, Founder).
  Migration 0033 adds them to the seeded roles only.
- **Data (migration 0033):** `attendance_settings` (one row per organisation; defaults until saved),
  `attendance_shifts` (sign-in to sign-out; `open_key` is unique while open, so one person has one
  open shift; optimistic `version`), `location_points` (live points, unique per shift and time so
  resends are harmless) and `tracking_consents`.
- **Encryption:** every coordinate pair is AES-256-GCM field-encrypted with its own context
  (`attendance.sign_in`, `attendance.sign_out`, `attendance.point`). Accuracy and times are plain.
  The audit log records sign-in, sign-out, consent given and withdrawn, settings changes, a manager
  closing a shift, the automatic close, and every look at someone else's route, never coordinates.
- **Location comes from the browser** (`navigator.geolocation`), the same in the phone app, which
  loads the CRM in a WebView: Android declares `ACCESS_FINE_LOCATION` and iOS
  `NSLocationWhenInUseUsageDescription`. The business decides whether sign-in needs a location
  (`requireLocation`, default on).
- **Live tracking is opt-in twice:** the business switches it on (`trackingEnabled`, default off)
  and chooses the interval (1 to 60 minutes, default 5); then each person agrees on their own
  Attendance page and can withdraw at any time. Points are accepted only while they are signed in
  and after they agreed. A "Sharing location" sign stays in the header while it runs.
- **Limits, stated to the employee:** a web page, an installed PWA and the current app only get a
  location while they are open and on screen. When the browser or app is closed or the phone locks,
  sharing pauses; points taken while offline wait on the device (up to 300) and are sent later.
  Background tracking with the app closed needs a native foreground service and the "all the time"
  location permission, with its store review; it is not built.
- **Housekeeping (worker, hourly):** a shift open longer than `autoSignOutHours` (default 14) is
  closed at that limit without a location (`end_kind = auto`); live points older than
  `retentionDays` (default 90) are deleted. Sign-in and sign-out places stay with the shift.
- **Map without a map library:** a small tile map draws pins and the route over tiles from the
  business's tile server (`mapTileUrl`, https with `{z}/{x}/{y}`; default OpenStreetMap with its
  credit). Every place is also listed in text with a link that opens it in OpenStreetMap.

## Consequences

- Managers get three views: Team today (who is in now and where they were last seen), Report
  (days, hours, sign-in and sign-out places, totals per person, close a forgotten shift) and each
  day's route with its distance.
- OpenStreetMap's public tiles suit light use; a busy business should set its own tile service.
- Location data is personal data (UAE PDPL, GDPR): consent is recorded per person, retention is
  set per business, and the business should tell staff in their contracts or policy.
