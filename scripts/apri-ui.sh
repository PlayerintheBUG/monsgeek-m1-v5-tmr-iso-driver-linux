#!/usr/bin/env bash
# monsgeek-driver — apre la nuova interfaccia (http://127.0.0.1:8090) in una
# finestra dedicata. Il driver (monsgeek-driver-web.service) serve sia la UI
# sia il WebSocket: lo avviamo in modo idempotente se era fermo.
set -u
URL="http://127.0.0.1:${M1C_UI_PORT:-8090}"
systemctl --user start monsgeek-driver-web.service 2>/dev/null
# attende che la porta risponda (max ~3 s)
for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "$URL/" 2>/dev/null && break
  sleep 0.1
done
# Finestra "app" senza barre se c'è un browser Chromium; altrimenti il browser predefinito.
for b in brave-origin-nightly brave brave-browser chromium chromium-browser google-chrome-stable google-chrome; do
  if command -v "$b" >/dev/null 2>&1; then
    exec "$b" --app="$URL" --class=m1-configuratore >/dev/null 2>&1
  fi
done
if command -v flatpak >/dev/null 2>&1 && flatpak info com.brave.Browser >/dev/null 2>&1; then
  exec flatpak run com.brave.Browser --app="$URL" --class=m1-configuratore >/dev/null 2>&1
fi
exec xdg-open "$URL"
