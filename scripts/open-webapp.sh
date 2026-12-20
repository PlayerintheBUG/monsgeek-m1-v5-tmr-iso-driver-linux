#!/usr/bin/env bash
# monsgeek-driver — open the official MonsGeek web app (offline copy) in the browser.
# The systemd service starts at login; start it here too (idempotent) in case
# it was stopped by hand, then open the browser.
set -u
systemctl --user start monsgeek-driver-webapp.service 2>/dev/null
sleep 0.5
exec xdg-open http://127.0.0.1:8088
