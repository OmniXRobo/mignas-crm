# What a new company needs before install

Claude does the technical install from `crm/docs/DEPLOYMENT.md` (sizing, DNS, hardening, Docker Compose, backups, monitoring) and `crm/docs/RUNBOOK.md` (day-to-day). This page is the shopping list the company prepares first, in plain words.

## 1. A server (VPS)

- Ubuntu 24.04, from Contabo or any provider.
- Size: **8 vCPU / 32 GB RAM / 400 GB NVMe** for a busy team (about 20 to 50 staff). A smaller team can start on **6 vCPU / 16 GB** with the monitoring stack switched off; DEPLOYMENT.md section 1 explains the trade-off.
- Its own server. Don't install a second company's CRM on the same server as another company's live CRM.
- The root password or an SSH key, given to whoever runs the install (never pasted into a chat).

## 2. A domain and its DNS

The company's domain, with these sub-domains pointed at the server's IP (A records): `crm` (staff), `my` (clients), `api` (Meta webhooks), `files` (stored files), `careers` (job page), `status` (uptime page). Whoever manages the domain adds them; DEPLOYMENT.md section 2 lists them.

## 3. Email sending

An account with a transactional email service (Amazon SES, Postmark, Brevo or similar) for sign-in and invite emails, plus its SPF/DKIM records added to DNS.

## 4. WhatsApp (Meta)

- A Meta Business account (business.facebook.com) owned by the company, with its WhatsApp number in it.
- After install, follow `connect-whatsapp-number.md` (about 15 minutes).

## 5. Offsite backup storage

An S3-compatible bucket (Contabo Object Storage, Backblaze B2 or AWS S3) and its keys, for encrypted nightly backups away from the server.

## 6. Phone app (optional)

- A Firebase project (free) for push notifications, and a new Android signing key made for this company only. See `phone-app.md`.
- For iPhone: an Apple Developer account (USD 99 a year) and a Mac.

## 7. People

- The Founder's name and email (the hidden top account).
- Owners, Admins and staff: names, emails or staff IDs, and roles. Added after go-live from Users > Add staff.
- If the company is moving from Respond.io, its Data export (CSV) for the importer (RUNBOOK, "Import the Respond.io export").
