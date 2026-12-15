#!/usr/bin/env bash
# monsgeek-driver — apre la webapp ufficiale MonsGeek offline nel browser.
# Il servizio systemd parte al login; qui lo (ri)avviamo in modo idempotente
# per il caso in cui sia stato fermato a mano, poi apriamo il browser.
set -u
systemctl --user start monsgeek-driver-webapp.service 2>/dev/null
sleep 0.5
exec xdg-open http://127.0.0.1:8088
