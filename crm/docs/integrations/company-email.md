# Company email (IMAP and SMTP, e.g. Hostinger Email)

ADR 0065. Each person connects their own company mailbox; the business enters the mail server once.

## Hostinger Email settings

From Hostinger's help centre ("Set up Hostinger Email on your applications and devices",
https://www.hostinger.com/support/4305847-set-up-hostinger-email-on-your-applications-and-devices/,
checked 2026-12-16):

| Use             | Server               | Port | Security |
| --------------- | -------------------- | ---- | -------- |
| Incoming (IMAP) | `imap.hostinger.com` | 993  | SSL      |
| Outgoing (SMTP) | `smtp.hostinger.com` | 465  | SSL      |

The user name is the full email address; the password is the mailbox's own password (set in
hPanel, Emails, Email accounts). These are the defaults in Settings, Company mail server.

## Set up

1. An administrator opens Settings, Company mail server, keeps Hostinger's settings, enters the
   company domain (for example `mignasllc.com`) and saves.
2. Each consultant opens Email (or Settings, My company email), enters their company address and
   mailbox password, the name people should see and their signature, and connects. The CRM signs
   in to IMAP and SMTP first and tells them if the password is wrong. Once connected they can add
   a signature picture (their photo or the company logo, PNG or JPEG up to 300 KB); it goes inside
   every email under the signature, and they can leave it out of one email.
3. If a mailbox password is changed in Hostinger, the mailbox shows "Needs attention" and the
   person enters the new password.

## API

`/api/v1/email`: `GET|PUT server`, `DELETE mailboxes/:userId` (`email.manage`); `GET|PUT|DELETE
mailbox`, `GET|POST|DELETE mailbox/signature-image` (multipart `file`), `GET unread`, `GET folders`, `GET messages?folder&q&unread&page`, `GET|PATCH|DELETE
messages/:folder/:uid`, `GET messages/:folder/:uid/attachments/:index`, `POST send` (multipart:
`message` JSON and `files`) (`email.use`, always the caller's own mailbox).

## Tests

`apps/api/test/email.int.test.ts` runs against GreenMail (IMAPS and SMTPS with a self-signed
certificate) in Testcontainers.
