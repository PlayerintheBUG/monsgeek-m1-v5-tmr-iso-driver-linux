#!/usr/bin/env bash
# monsgeek-driver — open the configurator (http://127.0.0.1:8090) in its own
# window. The driver (monsgeek-driver-web.service) serves both the UI and the
# WebSocket: start it (idempotent) if it is not running.
set -u
URL="http://127.0.0.1:${M1C_UI_PORT:-8090}"
systemctl --user start monsgeek-driver-web.service 2>/dev/null
# wait for the port to answer (max ~3 s)
for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "$URL/" 2>/dev/null && break
  sleep 0.1
done
# Chromeless "app" window if a Chromium-based browser exists, otherwise the default browser.
for b in brave brave-browser chromium chromium-browser google-chrome-stable google-chrome; do
  if command -v "$b" >/dev/null 2>&1; then
    exec "$b" --app="$URL" --class=m1-configurator >/dev/null 2>&1
  fi
done
if command -v flatpak >/dev/null 2>&1 && flatpak info com.brave.Browser >/dev/null 2>&1; then
  exec flatpak run com.brave.Browser --app="$URL" --class=m1-configurator >/dev/null 2>&1
fi
exec xdg-open "$URL"
