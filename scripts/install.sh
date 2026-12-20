#!/usr/bin/env bash
# monsgeek-driver — install the configurator for the current user (no root):
#   ~/.local/lib/monsgeek-m1/m1c-web        driver (gRPC-Web + UI on 8090)
#   ~/.local/share/monsgeek-m1/ui/          user interface
#   ~/.local/bin/monsgeek-m1                opens http://127.0.0.1:8090 in the browser
#   application menu: "MonsGeek M1 Configurator"
#   systemd user service monsgeek-driver-web (starts at login)
# After updating the repository just run it again.
# Usage: scripts/install.sh [--uninstall]
set -euo pipefail
PROJ="$(cd "$(dirname "$0")/.." && pwd)"
LIB="$HOME/.local/lib/monsgeek-m1"
SHARE="$HOME/.local/share/monsgeek-m1"
BIN="$HOME/.local/bin/monsgeek-m1"
APPS="$HOME/.local/share/applications"
ICON="$HOME/.local/share/icons/hicolor/scalable/apps/monsgeek-m1.svg"
UNIT="$HOME/.config/systemd/user/monsgeek-driver-web.service"
DESKTOP="$APPS/monsgeek-m1-configurator.desktop"
# menu entry written by older versions of this script (Italian name)
LEGACY_DESKTOP="$APPS/monsgeek-m1-configuratore.desktop"

case "${1:-}" in
  --uninstall|--disinstalla)
    systemctl --user disable --now monsgeek-driver-web.service 2>/dev/null || true
    rm -rf "$LIB" "$SHARE"; rm -f "$BIN" "$ICON" "$DESKTOP" "$LEGACY_DESKTOP" "$UNIT"
    systemctl --user daemon-reload
    update-desktop-database "$APPS" 2>/dev/null || true
    echo "Uninstalled."; exit 0 ;;
  "") ;;
  *) echo "Usage: $0 [--uninstall]" >&2; exit 2 ;;
esac

echo "» building the driver (release)"
cargo build --release -p m1c-web --manifest-path "$PROJ/Cargo.toml"

echo "» copying driver and user interface"
mkdir -p "$LIB" "$SHARE" "$(dirname "$BIN")" "$APPS" "$(dirname "$ICON")" "$(dirname "$UNIT")"
install -m 755 "$PROJ/target/release/m1c-web" "$LIB/m1c-web.new"
mv -f "$LIB/m1c-web.new" "$LIB/m1c-web"   # atomic replace, even with the service running
rm -rf "$SHARE/ui.new"
cp -r "$PROJ/ui" "$SHARE/ui.new"
rm -rf "$SHARE/ui.new/tests"
rm -rf "$SHARE/ui"; mv "$SHARE/ui.new" "$SHARE/ui"
install -m 644 "$PROJ/packaging/icons/monsgeek-m1.svg" "$ICON"

echo "» systemd user service"
cat > "$UNIT" <<UNITEOF
# monsgeek-driver — driver installed by scripts/install.sh (do not edit by hand:
# run the script again). Logs: journalctl --user -u monsgeek-driver-web -f
[Unit]
Description=MonsGeek M1 driver and configurator (http://127.0.0.1:8090)
Documentation=file://$PROJ/README.md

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

echo "» launcher and menu entry"
cat > "$BIN" <<'BINEOF'
#!/usr/bin/env bash
# Opens the MonsGeek M1 configurator in the default browser (starts the driver if needed).
URL="http://127.0.0.1:${M1C_UI_PORT:-8090}/"
systemctl --user start monsgeek-driver-web.service 2>/dev/null
for _ in $(seq 1 50); do
  curl -fsS -o /dev/null "$URL" 2>/dev/null && break
  sleep 0.1
done
exec xdg-open "$URL"
BINEOF
chmod 755 "$BIN"
rm -f "$LEGACY_DESKTOP"
cat > "$DESKTOP" <<DESKEOF
[Desktop Entry]
Type=Application
Name=MonsGeek M1 Configurator
GenericName=Keyboard configuration
Comment=3D keyboard with live key depth, travel, Rapid Trigger, remapping, macros, lighting, profiles
Exec=$BIN
Icon=monsgeek-m1
Categories=Settings;HardwareSettings;
Keywords=monsgeek;m1;keyboard;rgb;lighting;profiles;macros;rapid trigger;akko;
Terminal=false
StartupNotify=false
DESKEOF
update-desktop-database "$APPS" 2>/dev/null || true
gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true

for _ in $(seq 1 50); do curl -fsS -o /dev/null http://127.0.0.1:8090/ 2>/dev/null && break; sleep 0.1; done
if curl -fsS -o /dev/null http://127.0.0.1:8090/; then
  echo "✓ installed: look for \"MonsGeek M1\" in the application menu, or run: monsgeek-m1"
else
  echo "⚠ the driver does not answer on 8090: journalctl --user -u monsgeek-driver-web -n 50"; exit 1
fi
