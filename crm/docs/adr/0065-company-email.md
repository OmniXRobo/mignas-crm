# ADR 0065: Company email for each consultant

Date: 2026-12-16 · Status: accepted

## Context

The business uses Hostinger Email for its company addresses. Each consultant should sign in to
the CRM with their own account and see their own company mailbox there: the inbox and sent mail,
receive and send email, and use their own signature.

## Decision

- **Standard protocols, no provider lock-in.** The CRM reads mail over IMAP and sends over SMTP
  with each person's own address and mailbox password. Hostinger's published settings
  (`imap.hostinger.com:993` SSL, `smtp.hostinger.com:465` SSL) are filled in; any other provider
  can be entered. Libraries: `imapflow` (IMAP) and `mailparser` (reading messages), both from the
  Nodemailer project already used for sending.
- **The mail server is set once per business** (`email.manage`: Founder, Owner, Admin) with an
  optional list of company domains; only addresses at those domains can connect. Consultants only
  type their address and password, so they cannot point the server at anything.
- **Each person connects their own mailbox** (`email.use`, everyone). The address and password
  are checked by signing in to IMAP and SMTP before anything is saved. The password is encrypted
  with the field keyring (AES-256-GCM, context `mail_account.password`) and never returned. One
  mailbox per person, and one person per mailbox.
- **Mail stays on the mail server.** The CRM does not copy messages into its database: folders,
  lists and messages are read live, so what a consultant does in the CRM, Hostinger webmail or a
  phone mail app is the same mailbox. One IMAP connection per person is kept for two idle minutes.
  Sent messages are put in the server's Sent folder, replies keep the thread (In-Reply-To,
  References) and mark the original answered, forwards carry the attachments, and deleted mail
  moves to Trash (from Trash it is deleted for good). Folders are found by their special-use flag
  or well-known name.
- **Privacy.** Nobody, administrators included, can open someone else's mailbox. Administrators
  see who connected which address and its state, and can remove a mailbox (for example when
  someone leaves); the mail itself stays on the server. The Founder's mailbox is hidden from
  everyone else (ADR 0015).
- **Safety.** Received HTML is shown in a sandboxed frame with no scripts, forms or same-origin
  access, remote pictures off until the person asks, and links opening in a new tab; the API also
  removes scripts, `<base>` and refresh tags. Inline (`cid:`) pictures are shown inline.
  Attachments are virus-scanned (ClamAV) on download and upload. The API connects only to public
  addresses: the server name is resolved once, private, loopback and reserved ranges are refused,
  and the connection goes to the checked address with TLS verified against the name (no DNS
  rebinding). TLS is always required (SSL/TLS, or STARTTLS made mandatory). Sending is limited to
  30 messages a minute per person, 50 recipients and 20 MB of attachments a message.
- **Signature** is plain text, put into the message box (above any quoted text) so the person
  can still change it before sending. Messages go out as plain text with a matching HTML part.
- **Signature picture** (migration 0052): each person may add one photo or logo, PNG or JPEG, at
  most 300 KB and 16 to 2000 pixels a side. Its bytes decide what it is (never the file name or
  the type the browser sends); it is virus-scanned and kept in the mailbox row, so disconnecting
  removes it. It goes inside the message as an inline part (`cid:`), not as a link, so readers see
  it without loading remote pictures and nobody learns when mail is opened. The HTML part puts it
  right under the signature text where the body still has it (above any quote), otherwise at the
  end; it is shown at most 240 pixels wide. The person sees it in the message box and can leave it
  out of one message. Only the owner can read it back.
- **Audit:** `mail_server.saved`, `mail_account.connected|updated|disconnected`,
  `mail_account.signature_image_added|replaced|removed` (type, size in pixels and bytes), `mail.sent`
  (message id, number of recipients and attachments; never passwords, addresses of recipients
  or text).
- **Module:** `company_email` (ADR 0036), on by default; switched off, the menu, pages and API
  routes disappear.

## Consequences

- No new server, worker job or storage: mail is not duplicated or backed up by the CRM; the mail
  provider keeps it.
- New mail shows within a minute (the inbox and the menu count refresh every minute or two);
  there is no push from the mail server.
- Rich-text (HTML) composing and HTML signatures are not included (the signature is text plus at
  most one picture); drafts are not saved from the CRM.
- Test-only switches `MAIL_ALLOW_PRIVATE_HOSTS` and `MAIL_TLS_REJECT_UNAUTHORIZED=false` let the
  tests use a local GreenMail server; the API refuses both in production.
