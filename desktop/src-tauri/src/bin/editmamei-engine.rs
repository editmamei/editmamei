//! Launcher: runs `<engine>/node[.exe] <engine>/dist/index.js <args...>` with inherited stdio.
//! This exe is the stable command AI apps point at. No Tauri code here.
//! On Unix it replaces itself with Node (`exec`), so signals reach Node and there is one process, not two.
//! Every engine started through it, the app's own and any AI app pointed at it, is on the Desktop beta module track
//! and gets the bundled render helper, unless the caller already set those.
//! On Windows it also removes engine folders that earlier versions left and nothing runs any more (see `locate.rs`).

#[path = "../locate.rs"]
// Old-engine cleanup is Windows-only, so part of it goes unused elsewhere.
#[cfg_attr(not(windows), allow(dead_code))]
mod locate;

use std::process::{Command, exit};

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
    let mut cmd = Command::new(locate::node_path(&engine));
    cmd.arg(engine.join("dist").join("index.js"))
        .args(std::env::args_os().skip(1))
        .env("EDITMAMEI_INSTALL_CHANNEL", "desktop");
    if std::env::var_os("EDITMAMEI_MODULE_TRACK").is_none() {
        cmd.env("EDITMAMEI_MODULE_TRACK", "desktop-beta");
    }
    if std::env::var_os("EDITMAMEI_DESKTOP_VERSION").is_none() {
        cmd.env("EDITMAMEI_DESKTOP_VERSION", env!("CARGO_PKG_VERSION"));
    }
    if std::env::var_os("EDITMAMEI_RENDER_HELPER").is_none()
        && let Some(helper) = locate::find_render_helper(&exe)
        && let Ok(abs) = std::path::absolute(&helper)
    {
        cmd.env("EDITMAMEI_RENDER_HELPER", abs);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Only returns when Node could not be started.
        let e = cmd.exec();
        eprintln!("editmamei-engine: failed to start node: {e}");
        exit(1);
    }
    #[cfg(not(unix))]
    {
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                eprintln!("editmamei-engine: failed to start node: {e}");
                exit(1);
            }
        };
        // While the engine starts: remove engine folders an update left that nothing runs any more. Silent, so the
        // AI app's stdio stays the engine's own.
        locate::remove_unused_engines(&exe);
        match child.wait() {
            Ok(s) => exit(s.code().unwrap_or(1)),
            Err(e) => {
                eprintln!("editmamei-engine: lost the engine process: {e}");
                exit(1);
            }
        }
    }
}
