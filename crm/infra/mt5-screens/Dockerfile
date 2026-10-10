# OmniX MT5 screen: MetaTrader 5 under Wine on a virtual display, filmed to HLS for the client
# portal and reachable by the Founder through noVNC. One container per MT5 account.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive WINEDEBUG=-all WINEPREFIX=/wine WINEARCH=win64 DISPLAY=:99 WINEDLLOVERRIDES="mscoree,mshtml="
RUN dpkg --add-architecture i386 && apt-get update && apt-get install -y --no-install-recommends \
      wget gnupg2 ca-certificates xvfb x11vnc xdotool novnc websockify ffmpeg cabextract \
      fonts-dejavu-core fonts-liberation procps tini && \
    mkdir -pm755 /etc/apt/keyrings && \
    wget -qO /etc/apt/keyrings/winehq-archive.key https://dl.winehq.org/wine-builds/winehq.key && \
    wget -qNP /etc/apt/sources.list.d/ https://dl.winehq.org/wine-builds/ubuntu/dists/noble/winehq-noble.sources && \
    apt-get update && apt-get install -y --install-recommends winehq-stable && \
    rm -rf /var/lib/apt/lists/*
# Official MetaTrader 5 installer from MetaQuotes, run silently on a throw-away display.
RUN (Xvfb :99 -screen 0 1600x900x24 >/dev/null 2>&1 &) && sleep 2 && \
    wineboot -i && wineserver -w && \
    wget -qO /tmp/mt5setup.exe https://download.mql5.com/cdn/web/metaquotes.ltd/mt5/mt5setup.exe && \
    (wine /tmp/mt5setup.exe /auto &) && \
    for i in $(seq 1 180); do [ -f "/wine/drive_c/Program Files/MetaTrader 5/terminal64.exe" ] && break; sleep 2; done; \
    sleep 20; wineserver -k || true; rm -f /tmp/mt5setup.exe; \
    ls -la "/wine/drive_c/Program Files/MetaTrader 5/" && test -f "/wine/drive_c/Program Files/MetaTrader 5/terminal64.exe"
COPY start.sh /start.sh
RUN chmod +x /start.sh
ENTRYPOINT ["/usr/bin/tini", "--", "/start.sh"]
