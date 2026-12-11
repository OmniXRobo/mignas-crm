# ADR 0049: Attendance office range, lateness, leave and monthly counts

Date: 2026-12-11 · Status: accepted

## Context

After attendance with location (ADR 0048) the business owner asked for:

1. Sign-in and sign-out only inside a range around the office that the admin sets; outside it the
   sign-in or sign-out must not happen.
2. Each consultant sees only their own sign-ins; admins see everyone's, filter them and report.
3. Late arrivals and leave or days off counted per month, per consultant.
4. A notification to the consultant when they are late, absent or on leave.

Project rules: generic and configured per business, sensitive fields encrypted, activity logged,
permission checks kept. Location stays consent-based and visible: the person signs in themselves
and the page says where sign-in is allowed. Nothing here collects location in the background.

## Decision

- **Office range (settings, `attendance.manage`):** `geofenceEnabled`, `officeName`, the office
  centre (`office_loc_enc`, AES-256-GCM field-encrypted with context `attendance.office`) and
  `geofenceRadiusM` (20–5000 m, default 100 m). The admin types the coordinates, uses their own
  device's location, or clicks the map. With the range on, a location is always required.
- **The check (shared `geofenceCheck`, run by the API; the page runs it too only to explain in the
  person's language):** inside when the haversine distance is at most the radius plus the device's
  stated uncertainty, capped at 50 m (a phone indoors is rarely surer). A fix unsure by more than
  three times the radius and at least 300 m is refused as "not precise enough". A refused sign-in
  or sign-out is audit-logged (`attendance.sign_in_refused` / `sign_out_refused`, outcome
  `denied`) with the distance and radius, never coordinates. Successful ones log the distance.
  Browser locations can be faked by a determined person; the range is a workplace rule, not
  anti-fraud.
- **Working hours:** `workStart`, `workEnd` (HH:MM), `graceMinutes` (0–240), `workDays` (0 = Sunday)
  in the organisation's time zone. The day's first sign-in on a working day after start + grace
  stores `late_minutes` on the shift, counted from the start time.
- **Leave (`leave_days`, one row per person and day):** admins (`attendance.manage`, within their
  scope) give annual, sick, unpaid, off or other leave for up to two months at a time, and remove
  single days. Both are audit-logged. Staff see their own leave on their page.
- **Monthly report (`GET /attendance/monthly`, `attendance.read` scope):** per person who records
  attendance: working days counted, present, late (count and minutes), leave, absent, hours worked,
  and each day's status. Absences are worked out from shifts and leave, not stored. Days count from
  `countFrom` (or the business's first sign-in when empty) and from the day the person joined;
  today counts as absent only after `workEnd`. Staff get only their own row.
- **Notices (`attendance_notices`):** the API records a `late` notice at sign-in and a `leave`
  notice when leave is given; the worker records an `absent` notice every ten minutes once a
  working day is over, for people with no sign-in and no leave (Founder accounts excluded). Late
  and absent are unique per person and day (partial unique index). The person sees them on their
  Attendance page and marks them read; the push queue sends each once to their phones through
  Firebase (ADR 0029) when configured. `notifyStaff` turns all of this off.
- **Migration 0034** adds the settings columns, `attendance_shifts.late_minutes`, `leave_days` and
  `attendance_notices`. No permission changes.

## Consequences

- Admins must set the office before switching the range on; the API refuses the range without it.
- Public holidays are not modelled; give everyone leave of kind "off" for those days.
- No CSV export: exports need maker–checker (CLAUDE.md) and are left for a later change.
