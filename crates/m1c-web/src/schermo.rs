//! Blocco dello schermo, da logind (`LockedHint`, lo impostano KDE e GNOME).
//!
//! Serve al controller: con i tasti assegnati zitti non si potrebbe scrivere
//! una password che li contiene. Finché lo schermo è bloccato tornano normali.

use std::time::Duration;

use futures::StreamExt;
use tokio::sync::watch;
use tracing::{debug, info};
use zbus::zvariant::OwnedObjectPath;
use zbus::{Connection, Proxy};

const LOGIND: &str = "org.freedesktop.login1";
/// Attesa prima di riprovare se logind o la sessione grafica non ci sono.
const RIPROVA: Duration = Duration::from_secs(30);

/// `true` mentre lo schermo è bloccato. Se logind non risponde vale l'ultima
/// situazione nota (all'inizio `false`): darlo per sbloccato zittirebbe i tasti
/// proprio mentre si scrive la password.
pub fn sorveglia() -> watch::Receiver<bool> {
    let (tx, rx) = watch::channel(false);
    tokio::spawn(async move {
        while !tx.is_closed() {
            if let Err(e) = segui(&tx).await {
                debug!("blocco dello schermo non sorvegliato: {e}");
            }
            tokio::time::sleep(RIPROVA).await;
        }
    });
    rx
}

/// Segue la sessione grafica dell'utente finché il bus risponde.
async fn segui(tx: &watch::Sender<bool>) -> zbus::Result<()> {
    let bus = Connection::system().await?;
    let utente = Proxy::new(&bus, LOGIND, "/org/freedesktop/login1/user/self", "org.freedesktop.login1.User").await?;
    // I segnali partono dal percorso vero della sessione, non da "session/auto".
    let (nome, percorso): (String, OwnedObjectPath) = utente.get_property("Display").await?;
    let sessione = Proxy::new(&bus, LOGIND, percorso, "org.freedesktop.login1.Session").await?;
    // iscrizione prima della lettura: nessun cambiamento va perso
    let mut cambi = sessione.receive_property_changed::<bool>("LockedHint").await;
    aggiorna(tx, sessione.get_property("LockedHint").await?);
    debug!("sorveglio il blocco dello schermo della sessione {nome}");
    while let Some(c) = cambi.next().await {
        aggiorna(tx, c.get().await?);
    }
    Ok(())
}

fn aggiorna(tx: &watch::Sender<bool>, bloccato: bool) {
    let cambiato = tx.send_if_modified(|b| {
        let cambiato = *b != bloccato;
        *b = bloccato;
        cambiato
    });
    if cambiato {
        info!("schermo {}", if bloccato { "bloccato" } else { "sbloccato" });
    }
}
