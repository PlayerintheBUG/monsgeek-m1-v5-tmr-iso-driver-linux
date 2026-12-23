//! Controller virtuale "Xbox 360" per la MonsGeek M1: la corsa dei tasti
//! magnetici diventa uno stick analogico.
//!
//! - `profile`: profili e configurazione su file; `import`: profili di onlydich,
//!   l'app da cui questo codice proviene;
//! - `mapper`: corsa dei tasti → stato del pad; `mouse`: velocità del mouse →
//!   stick destro (sola matematica);
//! - `engine`: il motore che li unisce, senza conoscere i dispositivi;
//! - `vpad` (uinput) e `grab` (cattura del mouse): gli unici che li toccano.
//!
//! La tastiera non si apre qui: gli eventi li porta `m1c-web`, che ne è l'unico
//! proprietario.

#![warn(clippy::all)]

pub mod engine;
pub mod grab;
pub mod import;
pub mod mapper;
pub mod mouse;
pub mod profile;
pub mod vpad;
