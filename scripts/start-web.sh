#!/usr/bin/env bash
# monsgeek-driver — start the official web app offline + the gRPC-Web driver, in the right order.
# Usage:
#   scripts/start-web.sh [--no-browser]   start m1c-web + serve.py [+ browser]
#   scripts/start-web.sh stop             stop everything
#   scripts/start-web.sh status           show ports and processes
set -u

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$PROJ/target/release/m1c-web"
# Your saved copy of the web app (not included): env WEBAPP_DIR, otherwise a
# folder next to the repository, otherwise ~/monsgeek-webapp-portable
if [ -z "${WEBAPP_DIR:-}" ]; then
  if [ -d "$PROJ/../monsgeek-webapp-portable" ]; then
    WEBAPP_DIR="$PROJ/../monsgeek-webapp-portable"
  else
    WEBAPP_DIR="$HOME/monsgeek-webapp-portable"
  fi
fi
LOG_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/only-dich"
LOG_DRV="$LOG_DIR/m1c-web.log"
LOG_WEB="$LOG_DIR/webapp.log"
URL="http://127.0.0.1:8088"
NO_BROWSER=0
[ "${1:-}" = "--no-browser" ] && NO_BROWSER=1

mkdir -p "$LOG_DIR"

port_up() { ss -tln 2>/dev/null | grep -qE "127\.0\.0\.1:$1\b"; }

wait_port() { # $1 port, $2 timeout in half-seconds
  local i=0
  until port_up "$1"; do
    i=$((i+1)); [ "$i" -ge "$2" ] && return 1
    sleep 0.5
  done
  return 0
}

# stop the processes of THIS project (not other people's serve.py)
stop_all() {
  pkill -x m1c-web 2>/dev/null
  for pid in $(pgrep -f "serve\.py"); do
    # only the MonsGeek web app: its working directory is the configured one
    if readlink "/proc/$pid/cwd" 2>/dev/null | grep -q "monsgeek-webapp-portable"; then
      kill "$pid" 2>/dev/null
    fi
  done
  echo "Stopped: m1c-web + web app (logs in $LOG_DIR)"
}

# wait until m1c-web has really exited (ports released) before restarting
wait_exit() {
  local i=0
  while pgrep -x m1c-web >/dev/null; do
    i=$((i+1)); [ "$i" -ge 20 ] && return 1
    sleep 0.25
  done
  return 0
}

status_all() {
  echo "— m1c-web (3814/6015/3838): $(port_up 3814 && echo running || echo stopped)"
  echo "— web app  (8088):           $(port_up 8088 && echo running || echo stopped)"
  pgrep -ax m1c-web || true
}

if [ "${1:-}" = "stop" ]; then stop_all; exit 0; fi
if [ "${1:-}" = "status" ]; then status_all; exit 0; fi

# 0) hidraw conflict: other tools may open the same vendor hidraw
if pgrep -x m1c-gui >/dev/null; then
  echo "⚠  m1c-gui is running: both open the vendor hidraw interface." >&2
  echo "   Close it for reliable results." >&2
fi

# 1) binary present? otherwise build it
if [ ! -x "$BIN" ]; then
  echo "▸ m1c-web not built yet: cargo build --release -p m1c-web…"
  (cd "$PROJ" && cargo build --release -p m1c-web) || { echo "✗ build failed" >&2; exit 1; }
fi

# 2) clean restart: wait for the old instance to really exit
pkill -x m1c-web 2>/dev/null
for pid in $(pgrep -f "serve\.py"); do
  if readlink "/proc/$pid/cwd" 2>/dev/null | grep -q "monsgeek-webapp-portable"; then
    kill "$pid" 2>/dev/null
  fi
done
if ! wait_exit; then
  echo "✗ the old m1c-web instance does not exit: force kill" >&2
  pkill -9 -x m1c-web 2>/dev/null
  sleep 0.5
fi

# 3) gRPC-Web driver (3814/6015/3838)
echo "▸ starting m1c-web (log: $LOG_DRV)"
nohup "$BIN" >>"$LOG_DRV" 2>&1 &
if ! wait_port 3814 20; then echo "✗ m1c-web is not listening on 3814 — see $LOG_DRV" >&2; tail -5 "$LOG_DRV" >&2; exit 1; fi
echo "  ✓ ports 3814/6015/3838 up"

# 4) offline web app (8088)
if [ ! -f "$WEBAPP_DIR/serve.py" ]; then
  echo "✗ web app not found in $WEBAPP_DIR (set WEBAPP_DIR)" >&2; stop_all; exit 1
fi
echo "▸ starting the web app: serve.py (log: $LOG_WEB)"
(cd "$WEBAPP_DIR" && nohup python3 serve.py >>"$LOG_WEB" 2>&1 &)
if ! wait_port 8088 20; then echo "✗ web app is not listening on 8088 — see $LOG_WEB" >&2; tail -5 "$LOG_WEB" >&2; stop_all; exit 1; fi
echo "  ✓ $URL up"

# 5) browser
if [ "$NO_BROWSER" = 1 ]; then
  echo "▸ browser skipped (--no-browser)"
else
  echo "▸ opening the browser…"
  xdg-open "$URL" >/dev/null 2>&1 || echo "  (open $URL manually)"
fi

echo "✓ ALL UP — 'scripts/start-web.sh status' for status, 'stop' to stop"
