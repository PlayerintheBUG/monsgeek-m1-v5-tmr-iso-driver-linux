#!/usr/bin/env bash
# monsgeek-driver — avvia webapp ufficiale offline + driver gRPC-Web, nell'ordine giusto.
# Uso:
#   scripts/avvia-web.sh [--no-browser]   avvia m1c-web + serve.py [+ browser]
#   scripts/avvia-web.sh stop             ferma tutto
#   scripts/avvia-web.sh status           mostra porte e processi
set -u

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$PROJ/target/release/m1c-web"
# webapp dumpata (non inclusa): env WEBAPP_DIR, altrimenti cartella sorella
# della repo, altrimenti il default storico dell'installazione dell'autore
if [ -z "${WEBAPP_DIR:-}" ]; then
  if [ -d "$PROJ/../monsgeek-webapp-portable" ]; then
    WEBAPP_DIR="$PROJ/../monsgeek-webapp-portable"
  else
    WEBAPP_DIR="$HOME/monsgeek-tool/monsgeek-webapp-portable"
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

wait_port() { # $1 porta, $2 timeout s
  local i=0
  until port_up "$1"; do
    i=$((i+1)); [ "$i" -ge "$2" ] && return 1
    sleep 0.5
  done
  return 0
}

# ferma i processi di QUESTO progetto (non serve.py di altri)
stop_all() {
  pkill -x m1c-web 2>/dev/null
  for pid in $(pgrep -f "serve\.py"); do
    # solo la webapp MonsGeek: il suo cwd contiene la directory configurata
    if readlink "/proc/$pid/cwd" 2>/dev/null | grep -q "monsgeek-webapp-portable"; then
      kill "$pid" 2>/dev/null
    fi
  done
  echo "Fermato: m1c-web + webapp (log in $LOG_DIR)"
}

# attende l'uscita effettiva di m1c-web (rilascio porte) prima di ripartire
wait_exit() {
  local i=0
  while pgrep -x m1c-web >/dev/null; do
    i=$((i+1)); [ "$i" -ge 20 ] && return 1
    sleep 0.25
  done
  return 0
}

status_all() {
  echo "— m1c-web (3814/6015/3838): $(port_up 3814 && echo attivo || echo fermo)"
  echo "— webapp   (8088):           $(port_up 8088 && echo attiva || echo ferma)"
  pgrep -ax m1c-web || true
}

if [ "${1:-}" = "stop" ]; then stop_all; exit 0; fi
if [ "${1:-}" = "status" ]; then status_all; exit 0; fi

# 0) conflitto hidraw: la GUI only-dich apre lo stesso hidraw vendor
if pgrep -x m1c-gui >/dev/null; then
  echo "⚠  m1c-gui è in esecuzione: entrambi aprono l'hidraw vendor (nota Q3 del piano)." >&2
  echo "   Chiudi la GUI per risultati affidabili (o accetta il conflitto per questo test)." >&2
fi

# 1) binario presente? altrimenti build
if [ ! -x "$BIN" ]; then
  echo "▸ m1c-web non compilato: cargo build --release -p m1c-web…"
  (cd "$PROJ" && cargo build --release -p m1c-web) || { echo "✗ build fallita" >&2; exit 1; }
fi

# 2) riparti pulito: attendi l'uscita reale, non solo 0,3 s
pkill -x m1c-web 2>/dev/null
for pid in $(pgrep -f "serve\.py"); do
  if readlink "/proc/$pid/cwd" 2>/dev/null | grep -q "monsgeek-webapp-portable"; then
    kill "$pid" 2>/dev/null
  fi
done
if ! wait_exit; then
  echo "✗ la vecchia istanza m1c-web non esce: force kill" >&2
  pkill -9 -x m1c-web 2>/dev/null
  sleep 0.5
fi

# 3) driver gRPC-Web (3814/6015/3838)
echo "▸ avvio m1c-web (log: $LOG_DRV)"
nohup "$BIN" >>"$LOG_DRV" 2>&1 &
if ! wait_port 3814 20; then echo "✗ m1c-web non ascolta su 3814 — vedi $LOG_DRV" >&2; tail -5 "$LOG_DRV" >&2; exit 1; fi
echo "  ✓ porte 3814/6015/3838 attive"

# 4) webapp offline (8088)
if [ ! -f "$WEBAPP_DIR/serve.py" ]; then
  echo "✗ webapp non trovata in $WEBAPP_DIR (imposta WEBAPP_DIR)" >&2; stop_all; exit 1
fi
echo "▸ avvio webapp: serve.py (log: $LOG_WEB)"
(cd "$WEBAPP_DIR" && nohup python3 serve.py >>"$LOG_WEB" 2>&1 &)
if ! wait_port 8088 20; then echo "✗ webapp non ascolta su 8088 — vedi $LOG_WEB" >&2; tail -5 "$LOG_WEB" >&2; stop_all; exit 1; fi
echo "  ✓ $URL attiva"

# 5) browser
if [ "$NO_BROWSER" = 1 ]; then
  echo "▸ browser saltato (--no-browser)"
else
  echo "▸ apro il browser…"
  xdg-open "$URL" >/dev/null 2>&1 || echo "  (apri manualmente $URL)"
fi

echo "✓ TUTTO ATTIVO — 'scripts/avvia-web.sh status' per lo stato, 'stop' per fermare"
