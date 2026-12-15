//! Compilazione dei .proto con tonic-build.
//!
//! I tre file in `proto/` descrivono il formato sul filo atteso dalla webapp
//! (nomi e numeri di campo): cambiarli romperebbe la compatibilità con la
//! webapp. Contengono solo i metodi che `m1c-web` implementa.
//!
//! Richiede `protoc` nel PATH (presente sul sistema di sviluppo). Non viene
//! usata la crate protox perché protoc è già installato; se in futuro si
//! volesse la build senza dipendenze di sistema, si può passare a
//! `protox::compile` + `tonic_build::configure().compile_fds(...)`.

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=proto/driver.proto");
    println!("cargo:rerun-if-changed=proto/iot_manager.proto");
    println!("cargo:rerun-if-changed=proto/hid.proto");

    tonic_build::configure()
        .compile_protos(
            &[
                "proto/driver.proto",
                "proto/iot_manager.proto",
                "proto/hid.proto",
            ],
            &["proto"],
        )?;

    Ok(())
}
