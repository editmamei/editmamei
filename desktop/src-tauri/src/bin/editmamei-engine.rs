//! Launcher: runs `<engine>/node.exe <engine>/dist/index.js <args...>` with inherited stdio.
//! This exe is the stable command AI apps point at. No Tauri code here.

#[path = "../locate.rs"]
mod locate;

use std::process::{exit, Command};

fn main() {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("editmamei-engine: cannot resolve own path: {e}");
            exit(1);
        }
    };
    let engine = match locate::find_engine(&exe) {
        Some(d) => d,
        None => {
            eprintln!(
                "editmamei-engine: engine folder not found near {}",
                exe.display()
            );
            exit(1);
        }
    };
    let status = Command::new(locate::node_path(&engine))
        .arg(engine.join("dist").join("index.js"))
        .args(std::env::args_os().skip(1))
        .env("EDITMAMEI_INSTALL_CHANNEL", "desktop")
        .status();
    match status {
        Ok(s) => exit(s.code().unwrap_or(1)),
        Err(e) => {
            eprintln!("editmamei-engine: failed to start node: {e}");
            exit(1);
        }
    }
}
