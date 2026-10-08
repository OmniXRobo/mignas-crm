# OmniX MT5 tools

Programs that run inside MetaTrader 5 or on our Windows MT5 server. They talk to the CRM over
HTTPS; none of them holds a password or token in its source.

| Folder           | What                                                                                                                                                        | Doc                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `agent/`         | `OmniXAgent.ps1`: installs and runs clients' EAs on our server (item 5). `Install-OmniXAgent.ps1` sets it up as a scheduled task.                           | `docs/integrations/mt5-agent.md`     |
| `live-feed/`     | `OmniXLiveFeed.mq5`: read-only EA on our own accounts that feeds the live trading panel on the client dashboard (item 18).                                  | `docs/integrations/mt5-live-feed.md` |
| `licence-check/` | `OmniXLicence.mqh`: include for our EAs; checks the client's licence key with the CRM and stops the EA when it is expired, cancelled or on another account. | `docs/integrations/licence-check.md` |

Compile `.mq5` files in MetaEditor (F7). The agent needs only Windows PowerShell 5.1, which ships
with Windows Server.
