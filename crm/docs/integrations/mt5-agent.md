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

## Setting it up on the server

1. Copy a clean MetaTrader 5 installation folder to `C:\OmniX\template`. Start it once with
   `terminal64.exe /portable`, then under Tools > Options > Expert Advisors tick "Allow
   algorithmic trading" and add the CRM address under "Allow WebRequest for listed URL". Every
   client terminal is copied from this folder, so it inherits these settings.
2. In the CRM: Store settings > MT5 server agents > Add agent. Copy the token.
3. On the server, in PowerShell as Administrator, run `ea-tools\agent\Install-OmniXAgent.ps1`
   and paste the token when asked. It is saved only in `C:\OmniX\agent\token.txt`.
4. Edit `C:\OmniX\agent\config.json` if an EA needs a chart other than the default
   (`symbols`: EA short code to `{symbol, period}`).
5. Set Windows to sign the agent's user in automatically: MT5 needs a desktop session.

The agent fills the EA input named `LicenceKey` (config `licenceInput`) with the client's key in
the preset it writes (`MQL5\Presets\omnix-<slug>.set`, UTF-16), on top of the preset uploaded to
the EA in the CRM. The start-up `.ini` holding the MT5 password is deleted 45 seconds after the
terminal starts. Log: `C:\OmniX\agent\agent.log` (rotated at 5 MB).
