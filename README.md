# monsgeek-driver

**Linux driver for the MonsGeek M1 V5 TMR keyboard** (Hall-effect magnetic switches, USB `38ee:0040`, firmware V501).
Two parts: a Rust HID library, and a local gRPC-Web server that lets the
**official MonsGeek web configurator run offline on Linux**, with no Windows
helper and no vendor driver.

> 🇮🇹 Driver Linux per la tastiera MonsGeek M1 V5 TMR: una libreria HID in Rust e
> un server locale che fa funzionare la webapp di configurazione ufficiale
> **offline**, senza driver vendor né Windows. Documentazione in italiano sotto.

Progetto indipendente e sperimentale, **non affiliato né approvato da MonsGeek/Akko**.
Usalo a tuo rischio (vedi [Sicurezza](#sicurezza-della-tastiera)).

## Cosa fa

- **Webapp ufficiale offline** su `http://127.0.0.1:8088`: `m1c-web` risponde
  alle porte che la webapp si aspetta (`3814` driver, `6015` handshake IoT,
  `3838` HID) e traduce le sue richieste in feature report HID reali.
- Funziona anche con la **webapp ufficiale online** `https://app.monsgeek.com`
  (non con `web.monsgeek.com`): il browser la carica da HTTPS e parla con il
  driver locale su `127.0.0.1`. Avvia solo il driver (`m1c-web`), senza la
  copia offline. Per ammettere altre origini: `M1C_WEB_EXTRA_ORIGINS`.
- Funzionano end-to-end sul V501: **profili, remap dei tasti, profondità di
  attuazione per-tasto, luci** (effetti ed editor custom per-tasto).
- **Libreria `m1c-transport`**: discovery hidapi, transport (USB cablato,
  dongle 2.4 GHz, BLE), costruttori/parser del protocollo vendor, stream di
  profondità in tempo reale. È usata anche da
  [onlydich](https://github.com/PlayerintheBUG/onlydich) (tastiera → controller
  virtuale).
- **Riconnessione automatica** se stacchi/riattacchi la tastiera.

Non ancora coperti: macro e DKS (nessun comando mappato), rilettura della
keymap, aggiornamenti firmware (volutamente vietati).

## Requisiti

- Linux con hidraw e permessi sul device (regola udev per `38ee:0040`, o gruppo `input`)
- Rust stabile, `protoc` e le librerie di sviluppo `libudev`/`hidapi` per compilare
- La webapp ufficiale MonsGeek **salvata da te in locale** (non è inclusa né
  ridistribuita); il percorso si passa con `WEBAPP_DIR`, e deve contenere un
  `serve.py` che la serve su `127.0.0.1:8088`

## Compilazione e avvio

```bash
cargo build --release
cargo test --workspace            # 76 test, non toccano la tastiera

export WEBAPP_DIR=~/monsgeek-tool/monsgeek-webapp-portable   # la tua copia locale
scripts/avvia-web.sh              # driver + webapp + browser
scripts/avvia-web.sh status       # stato porte
scripts/avvia-web.sh stop
```

Permanente (systemd utente, parte al login). **Adatta i percorsi in
`ExecStart`/`WorkingDirectory`** dei file in `packaging/systemd/`:

```bash
mkdir -p ~/.config/systemd/user
cp packaging/systemd/monsgeek-driver-*.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now monsgeek-driver-webapp.service
journalctl --user -u monsgeek-driver-web -f
```

`packaging/applications/` contiene il lanciatore per il menu applicazioni.

## Come funziona

```
webapp ufficiale (8088) ──gRPC-Web──► m1c-web (3814 / 6015 / 3838)
                                         │  whitelist + validazione + log
                                         ▼
                                   m1c-transport ──► hidraw ──► tastiera
```

| Crate | Ruolo |
|---|---|
| `crates/m1c-transport` | Libreria HID: discovery, transport, protocollo vendor, stream di profondità |
| `crates/m1c-web` | Server gRPC-Web: traduce le richieste della webapp in feature report |

Dettagli: [`ARCHITETTURA.md`](ARCHITETTURA.md). Cronologia del progetto,
whitelist e incidenti: [`WEBDRIVER-PLAN.md`](WEBDRIVER-PLAN.md). Il protocollo
e il firmware sono documentati nel repo
[monsgeek-m1v5-recovery](https://github.com/PlayerintheBUG/monsgeek-m1v5-recovery).

## Sicurezza della tastiera

Il driver scrive nella configurazione della tastiera, e **alcune scritture
finiscono in flash** (i SET con byte *commit* ≠ 0 vengono salvati in
differita). Per questo:

- **Whitelist di opcode**: passano solo i comandi verificati sul V501; tutto
  il resto viene rifiutato e registrato come `blocked`. La denylist blocca
  sempre reset/boot (`0x7F`), cancellazione flash (`0xAC`), scrittura della
  calibrazione Hall (`0x1C`/`0x1E`) e simili.
- **Validazione di `0x65`** (profondità per-tasto): sub-comando noto, tasto
  < 126, pagina < 10, niente pagine PRESS/LIFT 0–3 a zero (è il caso che nel
  dicembre 2026 azzerò la corsa di 14 tasti durante un test).
- **Rete**: solo loopback. Le richieste con `Origin` fuori allowlist
  (`127.0.0.1:8088`, `localhost:8088`, `https://app.monsgeek.com`) ricevono 403,
  come quelle con `Host` non di loopback (difesa dal DNS rebinding). Il
  preflight CORS include il permesso Private Network Access per Chrome.
- **Log**: ogni scrittura è registrata in `~/.cache/only-dich/web-traffic.jsonl`
  (nessuna rotazione: contiene dati di configurazione, non condividerlo).
- **L'eco-verify non è una conferma del firmware**: l'eco è il buffer di
  staging USB e prova solo che il frame è arrivato. Per verificare davvero
  rileggi la tabella (`0xE5`).
- Mai flashare bootloader/IAP, mai scrivere la calibrazione, mai usare
  "recalibrate" del driver vendor. Tieni un dump della flash prima di
  sperimentare: procedure e strumenti nel repo di documentazione.

Variabili d'ambiente (solo per test controllati): `M1C_WEB_UNSAFE=1` disattiva
i blocchi, `M1C_WEB_ALLOW_EXTRA="0x03,…"` ammette opcode extra,
`M1C_WEB_EXTRA_ORIGINS="https://…"` ammette altre origini web,
`M1C_WEB_TRAFFIC_LOG` cambia il percorso del log.

## Limiti noti

- **Un solo programma alla volta sull'hidraw vendor**: `m1c-web` e le GUI
  basate su `m1c-transport` (onlydich) si contendono lo stesso device.
- Il server mantiene due handle sullo stesso hidraw (porte 3814 e 3838), senza lock condiviso.
- Tabella degli opcode di configurazione solo parziale; BLE non rifinito.
- Testato solo su M1 V5 TMR ISO con firmware V501.

## Licenza e provenienza

**GPL-3.0** — vedi [`LICENSE`](LICENSE) e [`NOTICE`](NOTICE).

`crates/m1c-transport` è una copia adattata di
[monsgeek-akko-linux](https://github.com/echtzeit-solutions/monsgeek-akko-linux)
(GPL-3.0), e le modifiche restano GPL-3.0. La webapp ufficiale, i firmware e i
dump di flash **non sono inclusi** in questo repository. I file `.proto`
descrivono solo il formato sul filo che la webapp si aspetta, per
interoperabilità.
