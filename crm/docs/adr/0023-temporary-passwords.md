# ADR 0023: Temporary passwords and 30-day invites

- Status: accepted
- Date: 2026-10-06
- Decider: the build thread, on the Founder's request ("create Owner, Admin, Staffs IDs and Temp Password … don't put short expiry")

## Context

Email (SMTP) is not set up yet, so an invite link has to be copied and sent by hand, and it expired after 72 hours. The Founder wants accounts made with a temporary password instead, with no short expiry, including many at once.

## Decision

- **Users → Add staff** offers two ways to sign in the first time. The default is **a temporary password**: the API makes a random 19-character password (`k7mq-x3pt-9hwe-r4na`, no look-alike characters, about 80 bits), stores only its Argon2id hash, and returns it once to the creator. The account is active at once with `password_must_change` set, so the person must choose their own password (and set up Google Authenticator) at first sign-in; until then the API refuses every other route. The password never expires before first use. It is never emailed. The other way is **an invite link**, now valid for 30 days instead of 72 hours.
- **Users → New temporary password** (the people who may reset an authenticator, over people below them): replaces a lost or forgotten password with a new temporary one shown once, signs the person out everywhere, unlocks the account and voids any unused invite link. The authenticator is left alone. Audited as `user.temporary_password_set`.
- **From a list on the server:** `packages/db/src/create-users.ts` reads `email,full name,role[,department]` lines and prints `email,name,role,temporary_password` for each account made (docs/RUNBOOK.md). Founder roles are refused and existing emails are left untouched. Audited as `user.created_with_password` by the system.
- The users list shows "Temporary password" until the person has chosen their own.

## Consequences

- Whoever hands over a temporary password knows it until first sign-in; the forced change closes that window. Accounts that never sign in keep a valid temporary password, so offboard people who do not start.
- The invite email is signed "OmniX Global Ai LLC", never with the inviter's name (ADR 0015).
