# Live MT5 screens (MT5 server)

Clients watch our own MT5 accounts live on the portal dashboard. Each account runs in its own
MetaTrader 5 under Wine on the MT5 server, on a virtual display; the screen is captured about
twice a second and the CRM API serves the latest picture to signed-in clients
(`GET /api/v1/portal/store/live/:id/frame`).

The Founder manages the accounts in CRM > EAs > Settings > Live trading feeds (add, change,
delete; investor password = view only, master password = the EA can show its dashboard on the
full-screen chart). Real accounts never trade: every start switches Algo Trading off. Only a demo
account (server name contains "demo") with the master password starts with Algo Trading on, so
its EA may trade (owner's rule, 2026-10-10). Nothing else is configured by hand.

| File                         | Role                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Dockerfile`                 | `omnix-mt5` image: Ubuntu, WineHQ stable, MetaTrader 5 from MetaQuotes, Xvfb, x11vnc, noVNC, ffmpeg                                                                                  |
| `start.sh`                   | One screen: logs MT5 in from env, lays out Market Watch + Toolbox + the M1 chart, serves `frame.jpg` on :8081 and noVNC on :6080                                                     |
| `agent.py`                   | Polls `GET /api/v1/agent/screens` every 15 s, starts/replaces/deletes `omnix-screen-<slot>` containers on the `omnix3_edge` network, reports `POST /api/v1/agent/screens/:id/status` |
| `omnix-screen-agent.service` | systemd unit for the agent (`/opt/omnix-mt5/agent.py`)                                                                                                                               |

Server layout: `/opt/omnix-mt5/` holds these files and `agent.env` (`CRM_URL`, `AGENT_TOKEN`
= an `omxa_` agent token, mode 0600). Build with `docker build -t omnix-mt5:latest .`.
noVNC of slot N is published on `127.0.0.1:461N0`; the web server exposes it at
`/mt5-screen/N/` on the staff host only after `GET /api/v1/store/screens/admin-auth` says the
visitor is the Founder.

**EA and chart look.** MT5 under Wine does not reliably save its charts, so a screen's EA and
chart settings must not depend on it. Put the EA's `.ex5` in the screen's `MQL5/Experts` and
write `/data/.omnix-attach` (line 1 EA name without `.ex5`, line 2 symbol, optional line 3 a preset
in `MQL5/Presets`): every start then opens only that chart with the EA on it. The chart's look
(grid, periodic separators, ask line, trade history ...) comes from
`MQL5/Profiles/Templates/default.tpl` in the screen's volume (a chart file without its symbol
lines). On `docker stop` the screen closes MT5 normally first, so panel changes such as a hidden
Navigator are kept.

To keep an EA with the owner's own inputs, have the owner save a template in MT5 (Templates >
Save Template), copy it to `default.tpl` with its `<object>...</object>` blocks removed (they are
the EA's old drawings and stop it from drawing its panel again), and write `-` as the EA name in
`/data/.omnix-attach`: the chart then opens from that template, EA and inputs included.
