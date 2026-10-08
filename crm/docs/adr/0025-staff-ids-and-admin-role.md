# ADR 0025: Staff IDs and a company-wide Admin role

- Status: accepted
- Date: 2026-10-07
- Decider: the build thread, on the Founder's request ("Admin just can able to create Staffs IDs (No need Email ID login) and Password … Owner and Admin Same as Email ID login … Staffs Any of these three Positioned persons can create ID and Password to them.")

## Context

Many staff have no work email, and logins so far needed one. There was also no company-wide Admin: an "Admin" could only be a department manager, and managers could not add staff.

## Decision

- **Staff IDs.** `users.login_id` (migration 0015), unique per organization and lowercase: 3 to 32 letters, digits, dot, dash or underscore, never "@". `users.email` becomes optional, and a check keeps at least one of the two. Staff type their ID in the same "Email or staff ID" box; everything after the password (Google Authenticator once per device, ADR 0008) is unchanged.
- **Creating one.** Users → Add staff defaults to "A staff ID (no email needed)". The creator either types the first password or leaves it empty and one is made (ADR 0023). Either way it is shown once, and the person chooses their own password at first sign-in. A staff ID cannot get an invite link. "New temporary password" covers a forgotten password. The `create-users` script accepts a staff ID in place of an email.
- **Admin role** (`admin`, level 2, Management department, not in the HR domain). It holds the department manager grants widened to every department, and it reads visa cases, bookings, invoices and payments. It can also add staff and manage staff below it (`user.invite`, `user.offboard`). Level rules already stop anyone from granting or managing a level equal to or above their own, so an Admin can add only level-3 staff. It cannot add Owners, other Admins or managers, change roles, or see HR data, pay, integrations, feature flags or secrets.
- Owners and Admins keep email logins. The Founder's login does not change.

## Consequences

- An existing database gets the Admin role when the seed is run again (it only adds missing roles; the Founder step is skipped without `FOUNDER_EMAIL`).
- A person without an email cannot receive mail from the CRM. Their password resets go through someone who can manage them.
