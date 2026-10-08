# 0008. Simple staff sign-in: password plus Google Authenticator once per device

- Status: accepted
- Date: 2026-09-26

## Context

The master prompt asked for mandatory MFA with TOTP and passkeys, recovery codes, and step-up
re-authentication before sensitive actions. On 2026-09-26 the Founder asked for less: "Don't use
over high security. Just use Email ID and Password then just one time Google Authenticator for a
device."

## Decision

- Staff sign in with email and password.
- The first sign-in sets up Google Authenticator (QR code). Each new browser asks for one 6-digit
  code; after that the browser is trusted and only the password is needed.
- Trust is a random token in an HttpOnly cookie (`fd_dev`, path `/api/v1/auth`), stored hashed in
  `trusted_devices`. It lasts 365 days, renews and rotates on every sign-in, and survives logout.
- Removed: passkeys, recovery codes, step-up re-authentication (including the `step_up` grant flag).
- Kept, because they are invisible to staff: Argon2id, lockout after 5 wrong passwords, replay
  protection on codes, rotating refresh tokens, maker-checker approvals, audit log.
- Lost phone: a manager with `user.offboard` over the person uses "Reset authenticator" on Users;
  for the Founder, `pnpm --filter @flydesk/db reset-authenticator <email>` on the server.
- Staff can see and forget trusted devices in Settings; offboarding forgets them all.

## Consequences

- Anyone with a staff member's password and a trusted browser gets in. Mitigations: lockout,
  device list, audit of every sign-in with its method, and instant offboarding.
- Viewing full passport numbers and HR pay relies on role permissions and the audit log alone.
- Can be tightened later (for example a code every 30 days) without schema changes beyond the TTL.

## Update 2026-10-08: sliding sessions

For the phone app, staff and portal sessions now slide: every refresh (at least every 15 minutes
while the app or a tab is open) moves the session's end to 30 days from now, for staff as well
(it was a fixed 7 days). A phone or browser in use is never asked to sign in again; one unused for
30 days, or a new device, signs in again. Revocation, offboarding and refresh-token reuse detection
end a session exactly as before.

## Update 2026-10-08 (OmniX): signed in until Sign out

The owner asked: "If once Founder/Owners/Admins/Staffs can login a device, never ask login again in
that device. Whenever they clicked logged out button, then only log out." Staff and portal
sessions, and the trusted-device cookie, now slide over 400 days (the longest a browser keeps a
cookie) instead of 30 and 365. Every use moves the end out again, so in practice only Sign out,
an Admin's revoke, offboarding or refresh-token theft detection ends a session. Signing out and
signing in as someone else on the same device works as before.
