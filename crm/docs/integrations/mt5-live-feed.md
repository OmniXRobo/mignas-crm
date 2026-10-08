# MT5 live feed (client dashboard)

ADR 0031, item 18. Code: `ea-tools/live-feed/OmniXLiveFeed.mq5` (EA) and
`apps/api/src/store/live-feed.service.ts`.

Owners or the Founder add a feed under Store settings > Live trading; the token (`omxf_…`) is
shown once and goes in the EA's input. The EA runs on our own MT5 account and every few seconds
posts `POST /api/v1/live-feed/push` with `Authorization: Bearer <token>`:

```json
{
  "account": {
    "login": "9001",
    "server": "Broker-Live",
    "company": "Broker Ltd",
    "currency": "USD",
    "leverage": 500,
    "balance": 10000,
    "equity": 10250.5,
    "margin": 120,
    "freeMargin": 10130.5,
    "profit": 250.5
  },
  "positions": [
    {
      "ticket": "1",
      "symbol": "XAUUSD",
      "type": "buy",
      "volume": 0.1,
      "openPrice": 2400.1,
      "currentPrice": 2425.6,
      "sl": 2390,
      "tp": 2450,
      "profit": 250.5,
      "openTime": "2026-10-08T08:00:00Z"
    }
  ],
  "deals": [
    {
      "ticket": "77",
      "symbol": "XAUUSD",
      "type": "sell",
      "volume": 0.1,
      "price": 2410,
      "profit": 35.2,
      "time": "2026-10-08T07:30:00Z"
    }
  ]
}
```

Up to 500 positions and the last 100 closed deals. The CRM keeps the latest snapshot and one
equity point every 5 minutes for a week. A feed that has not posted for 2 minutes shows as offline.
