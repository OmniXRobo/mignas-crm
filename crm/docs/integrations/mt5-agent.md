# MT5 server agent

ADR 0031. Runs on our Windows MT5 server (Contabo). Code: `ea-tools/agent/` (program) and
`apps/api/src/store/agent.service.ts` (API).

The Founder creates an agent under Store settings > MT5 server; the token (`omxa_…`) is shown
once and goes in the agent's config file on the server. Every call sends
`Authorization: Bearer <token>`.

| Call                                     | What                                                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/agent/jobs`                 | Work for this agent: `install` (server, login, password, EA slug, EA file id, preset file id, licence key) or `stop` (server, login). Queued accounts are claimed by the agent that asks first. |
| `GET /api/v1/agent/files/:id`            | Downloads the EA (`.ex5`/`.zip`) or preset (`.set`).                                                                                                                                            |
| `POST /api/v1/agent/accounts/:id/status` | `{status: installing \| running \| stopped \| error, note?}`                                                                                                                                    |
| `POST /api/v1/agent/heartbeat`           | `{running: [accountId, …]}` every minute; a running account missing for 5 minutes is set up again.                                                                                              |

Per install the agent keeps one portable terminal folder per account
(`C:\OmniX\terminals\<login>`), copies the EA into `MQL5\Experts` and the preset into
`MQL5\Presets`, writes a start-up `.ini` (`[Common] Login/Password/Server`, `[StartUp]
Expert/ExpertParameters/Symbol/Period`) and starts `terminal64.exe /portable /config:<ini>`.
Stop closes that terminal. Passwords are never written to logs.
