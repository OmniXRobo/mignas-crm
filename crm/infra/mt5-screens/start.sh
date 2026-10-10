#!/bin/bash
# One OmniX live MT5 screen: virtual display -> MT5 (portable copy in /data) -> noVNC + JPEG frames.
# Env: MT5_LOGIN, MT5_SERVER, MT5_PASSWORD (never printed), PASSWORD_KIND (master|investor),
#      SYMBOL (default XAUUSD), FPS (default 2), VNC_PASSWORD (optional; the web server already
#      lets only the Founder reach noVNC).
set -u
W=1600; H=900
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb :99 -screen 0 ${W}x${H}x24 -nolisten tcp >/dev/null 2>&1 &
sleep 2
APP="/data/MetaTrader 5"
if [ ! -f "$APP/terminal64.exe" ]; then
  mkdir -p /data && cp -a "/wine/drive_c/Program Files/MetaTrader 5" /data/
  # Start with no demo charts: only the chart for SYMBOL (opened below) is shown.
  rm -f "$APP"/Profiles/Charts/Default/chart*.chr "$APP"/MQL5/Profiles/Charts/Default/chart*.chr 2>/dev/null
  # Broker servers already found on this MT5 server (shared by all screens), so the login works
  # without searching for the company first.
  [ -f /shared/servers.dat ] && mkdir -p "$APP/Config" && cp /shared/servers.dat "$APP/Config/servers.dat"
fi
# EA on the chart: /data/.omnix-attach holds the EA name (as in MQL5/Experts, no .ex5), then
# optionally the chart symbol and a preset file in MQL5/Presets. MT5 does not save its charts
# reliably under Wine, so every start opens just that chart with the EA on it; new charts take
# their look (grid, separators, ask line ...) from MQL5/Profiles/Templates/default.tpl if present.
# EA name "-" means: open just the chart and let default.tpl bring the EA with the owner's own
# inputs (a template saved in MT5 with Templates > Save Template, copied to default.tpl).
ATTACH=""; ASYM=""; ASET=""
if [ -f /data/.omnix-attach ]; then
  ATTACH=$(sed -n 1p /data/.omnix-attach | tr -d '\r\n')
  ASYM=$(sed -n 2p /data/.omnix-attach | tr -d '\r\n')
  ASET=$(sed -n 3p /data/.omnix-attach | tr -d '\r\n')
  rm -f "$APP"/Profiles/Charts/Default/chart*.chr "$APP"/MQL5/Profiles/Charts/Default/chart*.chr
fi
INI="$APP/omnix-start.ini"
{
  printf '[Common]\r\nLogin=%s\r\nServer=%s\r\n' "${MT5_LOGIN:-}" "${MT5_SERVER:-}"
  [ -n "${MT5_PASSWORD:-}" ] && printf 'Password=%s\r\n' "$MT5_PASSWORD"
  printf 'NewsEnable=0\r\n'
  # Owner's rule (2026-10-10): on a REAL account the screen only shows: Algo Trading starts off, so
  # an attached EA draws its dashboard but never sends an order. Only a DEMO account (server name
  # contains "demo") with the master password may let the EA trade. Anything else counts as real.
  algo=0
  if [ "${PASSWORD_KIND:-investor}" = master ] && printf '%s' "${MT5_SERVER:-}" | grep -qi demo; then algo=1; fi
  printf '[Experts]\r\nAllowLiveTrading=%s\r\nEnabled=%s\r\nAllowDllImport=0\r\n' "$algo" "$algo"
  # Open the gold M1 chart on the first start only; MT5 keeps its charts in /data after that.
  if [ "$ATTACH" = - ]; then
    printf '[StartUp]\r\nSymbol=%s\r\nPeriod=M1\r\n' "${ASYM:-${SYMBOL:-XAUUSD}}"
  elif [ -n "$ATTACH" ]; then
    printf '[StartUp]\r\nExpert=%s\r\nSymbol=%s\r\nPeriod=M1\r\n' "$ATTACH" "${ASYM:-${SYMBOL:-XAUUSD}}"
    [ -n "$ASET" ] && printf 'ExpertParameters=%s\r\n' "$ASET"
  elif [ ! -f /data/.omnix-layout ]; then
    printf '[StartUp]\r\nSymbol=%s\r\nPeriod=M1\r\n' "${SYMBOL:-XAUUSD}"
  fi
} > "$INI"
chmod 600 "$INI"
unset MT5_PASSWORD
cd "$APP"
wine terminal64.exe /portable "/config:omnix-start.ini" >/dev/null 2>&1 &
# The password only has to exist until MT5 has read it.
( sleep 90; [ -f "$INI" ] && sed -i '/^Password=/d' "$INI" ) &
# Layout once MT5 is up, first start only (MT5 remembers it in /data): hide the Navigator
# (Ctrl+N); every start, fill the screen with the gold chart (Alt+R). With the master password the
# chart goes full screen (F11) so the EA dashboard fills it (the EA trades only on a demo account,
# see [Experts] above); with the investor password Market Watch and the Toolbox stay visible.
( for i in $(seq 1 120); do wid=$(xdotool search --onlyvisible --class terminal64 2>/dev/null | head -1); [ -n "$wid" ] && break; sleep 2; done
  sleep 40
  # No window manager here: size the terminal to the whole screen ourselves (again a little later,
  # because MT5 moves itself once it has logged in).
  for n in 1 2 3; do xdotool windowmove "$wid" 0 0 windowsize "$wid" $W $H 2>/dev/null; sleep 10; done
  if [ ! -f /data/.omnix-layout ]; then
    xdotool key --window "$wid" ctrl+n 2>/dev/null
    touch /data/.omnix-layout
  fi
  sleep 1
  # Alt+R tiles the chart windows: the single gold chart fills the space.
  xdotool key --window "$wid" alt+r 2>/dev/null; sleep 1; xdotool key --window "$wid" Escape 2>/dev/null
  [ "${PASSWORD_KIND:-investor}" = master ] && xdotool key --window "$wid" F11 2>/dev/null ) &
# Founder access: noVNC on :6080 (reached only through the web server's Founder check).
if [ -n "${VNC_PASSWORD:-}" ]; then
  mkdir -p /root/.vnc && x11vnc -storepasswd "$VNC_PASSWORD" /root/.vnc/pass >/dev/null 2>&1
  x11vnc -display :99 -rfbauth /root/.vnc/pass -forever -shared -quiet -rfbport 5900 >/dev/null 2>&1 &
else
  x11vnc -display :99 -nopw -forever -shared -quiet -localhost -rfbport 5900 >/dev/null 2>&1 &
fi
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &
# Client picture: /streams/frame.jpg, rewritten about twice a second (atomically, so a reader
# never gets half a file), served read-only on :8081 to the CRM on the private network.
mkdir -p /streams
( cd /streams && exec python3 -m http.server 8081 --bind 0.0.0.0 >/dev/null 2>&1 ) &
( while true; do
  ffmpeg -y -loglevel error -f x11grab -framerate "${FPS:-2}" -video_size ${W}x${H} -i :99 \
    -vf scale=1280:-2 -q:v 6 -f image2 -update 1 -atomic_writing 1 /streams/frame.jpg
  sleep 3
done ) &
# MT5 writes its charts (and the EA on them), panels and chart settings only when it is closed
# normally. On "docker stop", ask it to close (no /f) and give it time to save before we exit.
shutdown() {
  wine taskkill /IM terminal64.exe >/dev/null 2>&1
  for i in $(seq 1 25); do pgrep -f terminal64.exe >/dev/null || break; sleep 1; done
  exit 0
}
trap shutdown TERM INT
while true; do wait; done
