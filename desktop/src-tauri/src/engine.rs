//! Dumb pipe to the engine child process. No ports, no service: the app spawns its own
//! engine via the launcher and relays newline-delimited lines in both directions.
//!
//! One engine child per window (keyed by the window's label), so a second window (the Mark up
//! window) runs its own MCP session and receives only its own engine's lines.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct EngineState(Mutex<HashMap<String, Running>>);

pub struct Running {
    child: Child,
    stdin: ChildStdin,
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
}
#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

fn launcher_name() -> &'static str {
    if cfg!(windows) {
        "editmamei-engine.exe"
    } else {
        "editmamei-engine"
    }
}

pub(crate) fn find_launcher(app: &AppHandle) -> Result<PathBuf, String> {
    let name = launcher_name();
    let mut tried = vec![];
    if let Ok(res) = app.path().resource_dir() {
        tried.push(res.join(name));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            tried.push(dir.join(name));
            tried.push(dir.join("resources").join(name));
        }
    }
    tried.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join(name));
    tried
        .iter()
        .find(|p| p.is_file())
        .cloned()
        .ok_or_else(|| format!("engine launcher not found; tried {tried:?}"))
}

/// Kills the child and its descendants (launcher -> node -> engine core).
fn kill_running(mut r: Running) {
    let pid = r.child.id();
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
        no_window(&mut cmd);
        let _ = cmd.status();
    }
    let _ = r.child.kill();
    let _ = r.child.wait();
    let _ = pid;
}

/// Kills every engine child (the app is exiting).
pub fn kill(state: &EngineState) {
    let all: Vec<Running> = state.0.lock().unwrap().drain().map(|(_, r)| r).collect();
    for r in all {
        kill_running(r);
    }
}

/// Kills the engine that belongs to one window.
pub fn kill_label(state: &EngineState, label: &str) {
    let taken = state.0.lock().unwrap().remove(label);
    if let Some(r) = taken {
        kill_running(r);
    }
}

#[tauri::command]
pub fn engine_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<EngineState>,
) -> Result<String, String> {
    let label = window.label().to_string();
    let mut guard = state.0.lock().unwrap();
    if let Some(r) = guard.get_mut(&label) {
        if r.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            return Ok("already running".into());
        }
        guard.remove(&label);
    }
    let launcher = find_launcher(&app)?;
    let mut cmd = Command::new(&launcher);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("spawn {}: {e}", launcher.display()))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;

    let a = app.clone();
    let to = label.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(l) => {
                    let _ = a.emit_to(to.as_str(), "engine://line", l);
                }
                Err(_) => break,
            }
        }
        let _ = a.emit_to(to.as_str(), "engine://exit", ());
    });
    let a = app.clone();
    let to = label.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let _ = a.emit_to(to.as_str(), "engine://log", line);
        }
    });

    guard.insert(label, Running { child, stdin });
    Ok(launcher.display().to_string())
}

#[tauri::command]
pub fn engine_send(
    window: tauri::WebviewWindow,
    state: State<EngineState>,
    line: String,
) -> Result<(), String> {
    let mut guard = state.0.lock().unwrap();
    let r = guard.get_mut(window.label()).ok_or("engine not running")?;
    r.stdin
        .write_all(line.as_bytes())
        .and_then(|_| r.stdin.write_all(b"\n"))
        .and_then(|_| r.stdin.flush())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn engine_stop(window: tauri::WebviewWindow, state: State<EngineState>) {
    kill_label(&state, window.label());
}
