# ADR 0043: Simple sign-in switch and business profiles for the seed

Date: 2026-12-04 · Status: accepted · Amends ADR 0008

## Context

The owner of a new business asked to "remove this authenticator login and keep it simple": an
admin creates each staff account with a role, a name and a password; the email is optional; if an
email is given the sign-in details go there, otherwise the admin copies them and sends them, for
example on WhatsApp. Staff then sign in with that ID and password in the browser or the app.

The same business sells nothing from the EA store and wants a short list of client statuses that
fits a broker of businesses and factories. Neither should be in code: another business on this
kit may want the authenticator and its own statuses.

## Decision

- **Authenticator switch.** A feature flag, `auth.authenticator`, decides whether staff are asked
  for a Google Authenticator code on each new device (ADR 0008). It is seeded **on**, so existing
  businesses keep it. The Founder turns it off on the Features page. When it is off:
  - a correct password (with email or staff ID) opens a full session straight away, audited as
    `auth.login` with method `password`; wrong passwords, lockout and rate limits are unchanged;
  - the Users page hides the authenticator column and its reset action, the help shown with a new
    temporary password no longer mentions the authenticator, and Settings hides trusted devices.
  - Creating users is unchanged (ADR 0025): staff ID or email, a temporary password shown once to
    copy, an emailed invitation when there is an email, and a new password chosen at first login.
    Turning it back on asks every member of staff for the code again at their next sign-in.
- **Business profile.** `BUSINESS_PROFILE` on the first seed run names a JSON file in
  `packages/db/profiles/` (or a path). It sets the starting value of the flags the seed creates
  and the client statuses when the business has none yet. A re-run changes nothing that exists.
  `business-broker` switches off the EA store and the authenticator, and adds New, Interested,
  Meeting scheduled, Proposal sent, Negotiation, Contract, Closed and Lost.

## Consequences

- Without the authenticator, a stolen password is enough to sign in. The remaining guards are the
  12-character password minimum, Argon2id, lockout after failed attempts, rate limits, session
  listing and sign-out everywhere, and the audit log. The Features page says what the switch does
  so the choice is made knowingly; we recommend keeping it on for Founder and Admin accounts where
  the business can.
- Everything else in Security (CSP, CSRF, permission checks, field encryption, audit) is unchanged.
