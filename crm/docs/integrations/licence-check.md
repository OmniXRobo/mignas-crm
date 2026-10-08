# Licence check for our EAs

ADR 0031. Code: `packages/store/src/check.ts`, route `POST /api/v1/licences/check` (public,
60 requests a minute per address).

Request (JSON):

```json
{ "key": "OMX-ABCDE-FGHJK-MNPQR-STVWX", "account": "5001234", "product": "gold-scalper" }
```

- `account`: the MT5 account number the EA is attached to (`AccountInfoInteger(ACCOUNT_LOGIN)`).
- `product`: the EA's short name (slug) in the CRM; optional, but it stops one EA's key running
  another EA.

Answer (always HTTP 200):

```json
{ "valid": true, "product": "Gold Scalper", "model": "GS v4", "expiresAt": "2026-11-08T10:00:00.000Z" }
{ "valid": false, "reason": "expired", "message": "This licence has expired. Renew it in the client portal." }
```

`reason` is one of `unknown`, `expired`, `revoked`, `other_account`, `wrong_product`. Show
`message` to the trader (e.g. `Alert()` and remove the EA).

Behaviour:

- Keys match without regard to case, spaces or look-alike letters (O/0, I/L/1).
- The first account to use a key keeps it; staff can release it from the Licences screen.
- IB licences are tied to their account from the start.
- Keys migrated from CRM_2 are matched on CRM_2's stored hash.

MQL5 side: add `https://soft.omnixglobalai.com` under Tools > Options > Expert Advisors > "Allow
WebRequest for listed URL", call `WebRequest("POST", url + "/api/v1/licences/check", ...)` in
`OnInit()` and every few hours in `OnTimer()`. If the server cannot be reached, keep running for a
grace period (we suggest 24 hours) rather than stopping trades on a network blip.
