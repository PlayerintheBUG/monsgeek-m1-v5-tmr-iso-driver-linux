#!/usr/bin/env bash
# monsgeek-driver — installa il configuratore per l'utente (niente root):
#   ~/.local/lib/monsgeek-m1/m1c-web        driver (gRPC-Web + UI su 8090)
#   ~/.local/share/monsgeek-m1/ui/          interfaccia
#   ~/.local/bin/monsgeek-m1                apre http://127.0.0.1:8090 nel browser
#   menu applicazioni: "MonsGeek M1 — Configuratore"
#   servizio systemd utente monsgeek-driver-web (parte al login)
# Dopo un aggiornamento della repo basta rilanciarlo. Uso: scripts/installa.sh [--disinstalla]
set -euo pipefail
PROJ="$(cd "$(dirname "$0")/.." && pwd)"
LIB="$HOME/.local/lib/monsgeek-m1"
SHARE="$HOME/.local/share/monsgeek-m1"
BIN="$HOME/.local/bin/monsgeek-m1"
APPS="$HOME/.local/share/applications"
ICON="$HOME/.local/share/icons/hicolor/scalable/apps/monsgeek-m1.svg"
UNIT="$HOME/.config/systemd/user/monsgeek-driver-web.service"
DESKTOP="$APPS/monsgeek-m1-configuratore.desktop"

if [ "${1:-}" = "--disinstalla" ]; then
  systemctl --user disable --now monsgeek-driver-web.service 2>/dev/null || true
  rm -rf "$LIB" "$SHARE"; rm -f "$BIN" "$ICON" "$DESKTOP" "$UNIT"
  systemctl --user daemon-reload
  update-desktop-database "$APPS" 2>/dev/null || true
  echo "Disinstallato."; exit 0
fi

echo "» compilo il driver (release)"
cargo build --release -p m1c-web --manifest-path "$PROJ/Cargo.toml"

echo "» copio driver e interfaccia"
mkdir -p "$LIB" "$SHARE" "$(dirname "$BIN")" "$APPS" "$(dirname "$ICON")" "$(dirname "$UNIT")"
install -m 755 "$PROJ/target/release/m1c-web" "$LIB/m1c-web.new"
mv -f "$LIB/m1c-web.new" "$LIB/m1c-web"   # sostituzione atomica anche col servizio in esecuzione
rm -rf "$SHARE/ui.new"
cp -r "$PROJ/ui" "$SHARE/ui.new"
rm -rf "$SHARE/ui.new/tests"
rm -rf "$SHARE/ui"; mv "$SHARE/ui.new" "$SHARE/ui"
install -m 644 "$PROJ/packaging/icons/monsgeek-m1.svg" "$ICON"

echo "» servizio systemd utente"
cat > "$UNIT" <<UNITEOF
# monsgeek-driver — driver installato da scripts/installa.sh (non modificare a mano:
# rilancia lo script). Log: journalctl --user -u monsgeek-driver-web -f
[Unit]
Description=MonsGeek M1 — driver e configuratore (http://127.0.0.1:8090)
Documentation=file://$PROJ/ui/README.md

[Service]
Restart=on-failure
RestartSec=2
Environment=UI_DIR=$SHARE/ui
ExecStart=$LIB/m1c-web

[Install]
WantedBy=default.target
UNITEOF
systemctl --user daemon-reload
systemctl --user enable monsgeek-driver-web.service >/dev/null 2>&1
systemctl --user restart monsgeek-driver-web.service

echo "» lanciatore e voce nel menu"
cat > "$BIN" <<'BINEOF'
#!/usr/bin/env bash
# Apre il configuratore MonsGeek M1 nel browser predefinito (avvia il driver se è fermo).
URL="http://127.0.0.1:${M1C_UI_PORT:-8090}/"
systemctl --user start monsgeek-driver-web.service 2>/dev/null
for _ in $(seq 1 50); do
  curl -fsS -o /dev/null "$URL" 2>/dev/null && break
  sleep 0.1
done
exec xdg-open "$URL"
BINEOF
chmod 755 "$BIN"
cat > "$DESKTOP" <<DESKEOF
[Desktop Entry]
Type=Application
Name=MonsGeek M1 — Configuratore
GenericName=Configurazione tastiera
Comment=Tastiera 3D con profondità live, corse, Rapid Trigger, luci e colori per tasto, profili
Exec=$BIN
Icon=monsgeek-m1
Categories=Settings;HardwareSettings;
Keywords=monsgeek;m1;tastiera;keyboard;rgb;luci;profili;rapid trigger;akko;
Terminal=false
StartupNotify=false
DESKEOF
update-desktop-database "$APPS" 2>/dev/null || true
gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true

for _ in $(seq 1 50); do curl -fsS -o /dev/null http://127.0.0.1:8090/ 2>/dev/null && break; sleep 0.1; done
if curl -fsS -o /dev/null http://127.0.0.1:8090/; then
  echo "✓ installato: cerca \"MonsGeek M1\" nel menu, oppure esegui: monsgeek-m1"
else
  echo "⚠ il driver non risponde su 8090: journalctl --user -u monsgeek-driver-web -n 50"; exit 1
fi
