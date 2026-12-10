//! Dumb pipe to the engine child process. No ports, no service: the app spawns its own
//! engine via the launcher and relays newline-delimited lines in both directions.
//!
//! What a window may send is decided in `gate.rs` before a line reaches the pipe.
//!
//! One engine child per window (keyed by the window's label); a window receives only its own engine's lines.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::AppError;
use crate::util::no_window;

const NO_PIPE: &str = "The editing engine could not start. Restart the app.";
const PIPE_BROKEN: &str = "The editing engine stopped answering. Click Restart engine.";

#[derive(Default)]
pub struct EngineState(Mutex<HashMap<String, Running>>);

pub struct Running {
    child: Child,
    /// Shared so a write can happen without holding the map lock.
    stdin: Arc<Mutex<ChildStdin>>,
    /// Which start this is; a reader thread of an older child never reports into a newer session.
    generation: u64,
}

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Reads one line as bytes, so invalid UTF-8 cannot end the stream; the trailing line break (LF or CRLF) is removed.
/// `None` at end of stream or on a read error.
fn read_line_lossy<R: BufRead>(r: &mut R) -> Option<String> {
    let mut buf = Vec::new();
    match r.read_until(10u8, &mut buf) {
        Ok(0) | Err(_) => None,
        Ok(_) => {
            while matches!(buf.last(), Some(10u8) | Some(13u8)) {
                buf.pop();
            }
            Some(String::from_utf8_lossy(&buf).into_owned())
        }
    }
}

/// True while the engine for `label` is still the start numbered `generation`.
fn is_current(app: &AppHandle, label: &str, generation: u64) -> bool {
    app.state::<EngineState>()
        .0
        .lock()
        .map(|g| g.get(label).map(|r| r.generation) == Some(generation))
        .unwrap_or(false)
}

fn launcher_name() -> &'static str {
    if cfg!(windows) {
        "editmamei-engine.exe"
    } else {
        "editmamei-engine"
    }
}

fn render_helper_name() -> &'static str {
    if cfg!(windows) {
        "editmamei-render.exe"
    } else {
        "editmamei-render"
    }
}

/// A program staged beside the engine launcher: in the installed app's resources, next to the executable, or (development
/// builds only) in the source tree's staging folder.
fn find_bundled(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let mut tried = vec![];
    if let Ok(res) = app.path().resource_dir() {
        tried.push(res.join(name));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        tried.push(dir.join(name));
        tried.push(dir.join("resources").join(name));
    }
    // The source tree's staged copy: development builds only, never an installed app.
    #[cfg(debug_assertions)]
    tried.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(name),
    );
    tried.into_iter().find(|p| p.is_file())
}

pub(crate) fn find_launcher(app: &AppHandle) -> Result<PathBuf, String> {
    find_bundled(app, launcher_name())
        .ok_or_else(|| "The editing engine was not found. Reinstall Editmamei Desktop.".to_string())
}

/// The environment for an engine this app starts itself: the beta module track, this app's version (a new version makes
/// the engine look for a newer Pro module at once), and the bundled render helper when it is there. The AI apps'
/// configurations run the engine through the `editmamei-engine` launcher, which sets the same variables.
pub(crate) fn engine_env(helper: Option<&Path>) -> Vec<(&'static str, OsString)> {
    let mut env = vec![
        ("EDITMAMEI_MODULE_TRACK", OsString::from("desktop-beta")),
        (
            "EDITMAMEI_DESKTOP_VERSION",
            OsString::from(env!("CARGO_PKG_VERSION")),
        ),
    ];
    if let Some(h) = helper {
        env.push(("EDITMAMEI_RENDER_HELPER", h.as_os_str().to_owned()));
    }
    env
}

/// The one variable the "Engine 2 preview" switch adds to the engine this app starts: the verb surface. Only the app's
/// own engine gets it; the entries Setup writes for other AI apps and the shared settings file never do.
pub(crate) fn preview_env(preview: bool) -> Vec<(&'static str, OsString)> {
    if preview {
        vec![("EDITMAMEI_SURFACE", OsString::from("verbs"))]
    } else {
        vec![]
    }
}

/// `engine_env` for this install: the helper is looked up where the app keeps its staged programs.
pub(crate) fn engine_env_for(app: &AppHandle) -> Vec<(&'static str, OsString)> {
    let helper = find_bundled(app, render_helper_name()).and_then(|p| std::path::absolute(p).ok());
    engine_env(helper.as_deref())
}

/// Kills the child and its descendants (launcher -> node -> engine core). On Unix the launcher
/// replaces itself with Node and the child leads its own process group, so one group kill reaches all.
fn kill_running(mut r: Running) {
    let pid = r.child.id();
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
        no_window(&mut cmd);
        let _ = cmd.status();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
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

/// Kills the engine that belongs to one window. `taskkill` and the waits run on their own thread: this is
/// called from window events and sync commands, which run on the UI thread.
pub fn kill_label(state: &EngineState, label: &str) -> Option<std::thread::JoinHandle<()>> {
    let taken = state.0.lock().unwrap().remove(label);
    taken.map(|r| std::thread::spawn(move || kill_running(r)))
}

#[tauri::command]
pub fn engine_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<EngineState>,
    preview: Option<bool>,
) -> Result<String, AppError> {
    let label = window.label().to_string();
    let mut guard = state.0.lock().unwrap();
    if let Some(r) = guard.get_mut(&label) {
        if r.child
            .try_wait()
            .map_err(|_| "The editing engine could not be checked. Restart the app.".to_string())?
            .is_none()
        {
            return Ok("already running".into());
        }
        guard.remove(&label);
    }
    let launcher = find_launcher(&app)?;
    // The compose fonts go where the engine looks before it downloads, so a page never waits on the network for one.
    crate::fonts::seed_for(&app);
    let mut cmd = Command::new(&launcher);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd.envs(engine_env_for(&app));
    cmd.envs(preview_env(preview == Some(true)));
    no_window(&mut cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own process group, so stopping the engine can stop everything it started.
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|_| {
        "The editing engine could not start. Restart the app, or reinstall Editmamei Desktop."
            .to_string()
    })?;
    let stdin = child.stdin.take().ok_or(NO_PIPE)?;
    let stdout = child.stdout.take().ok_or(NO_PIPE)?;
    let stderr = child.stderr.take().ok_or(NO_PIPE)?;

    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let a = app.clone();
    let to = label.clone();
    std::thread::spawn(move || {
        let mut out = BufReader::new(stdout);
        while let Some(l) = read_line_lossy(&mut out) {
            if is_current(&a, &to, generation) {
                let _ = a.emit_to(to.as_str(), "engine://line", l);
            }
        }
        if is_current(&a, &to, generation) {
            let _ = a.emit_to(to.as_str(), "engine://exit", ());
        }
    });
    let a = app.clone();
    let to = label.clone();
    std::thread::spawn(move || {
        let mut err = BufReader::new(stderr);
        while let Some(l) = read_line_lossy(&mut err) {
            if is_current(&a, &to, generation) {
                let _ = a.emit_to(to.as_str(), "engine://log", l);
            }
        }
    });

    guard.insert(
        label,
        Running {
            child,
            stdin: Arc::new(Mutex::new(stdin)),
            generation,
        },
    );
    Ok(launcher.display().to_string())
}

#[tauri::command]
pub fn engine_send(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<EngineState>,
    line: String,
) -> Result<(), AppError> {
    // What this window may send is decided here, not by the window: a refusal is answered to the window.
    let checked = crate::gate::filter_line(window.label(), &line);
    for reply in checked.replies {
        let _ = app.emit_to(window.label(), "engine://line", reply);
    }
    let Some(line) = checked.forward else {
        return Ok(());
    };
    // Take the pipe out of the map first: a write can block, and must not hold up other windows.
    let stdin = {
        let guard = state.0.lock().unwrap();
        guard
            .get(window.label())
            .ok_or("engine not running")?
            .stdin
            .clone()
    };
    let mut pipe = stdin.lock().map_err(|_| PIPE_BROKEN.to_string())?;
    pipe.write_all(line.as_bytes())
        .and_then(|_| pipe.write_all(&[10u8]))
        .and_then(|_| pipe.flush())
        .map_err(|_| PIPE_BROKEN.into())
}

#[tauri::command]
pub fn engine_stop(window: tauri::WebviewWindow, state: State<EngineState>) {
    let _ = kill_label(&state, window.label());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn the_engine_env_names_the_track_and_the_helper() {
        let env = engine_env(Some(Path::new("/app/editmamei-render")));
        assert_eq!(
            env,
            vec![
                ("EDITMAMEI_MODULE_TRACK", OsString::from("desktop-beta")),
                (
                    "EDITMAMEI_DESKTOP_VERSION",
                    OsString::from(env!("CARGO_PKG_VERSION"))
                ),
                (
                    "EDITMAMEI_RENDER_HELPER",
                    OsString::from("/app/editmamei-render")
                ),
            ]
        );
    }

    #[test]
    fn without_a_helper_only_the_track_and_version_are_set() {
        let env = engine_env(None);
        assert_eq!(
            env,
            vec![
                ("EDITMAMEI_MODULE_TRACK", OsString::from("desktop-beta")),
                (
                    "EDITMAMEI_DESKTOP_VERSION",
                    OsString::from(env!("CARGO_PKG_VERSION"))
                ),
            ]
        );
    }

    #[test]
    fn the_preview_switch_adds_only_the_verb_surface() {
        assert!(preview_env(false).is_empty());
        assert_eq!(
            preview_env(true),
            vec![("EDITMAMEI_SURFACE", OsString::from("verbs"))]
        );
        // The base environment never carries it: it is added to this app's own engine at start, nowhere else.
        assert!(
            engine_env(None)
                .iter()
                .all(|(k, _)| *k != "EDITMAMEI_SURFACE")
        );
    }

    #[test]
    fn reads_lines_with_invalid_utf8_and_crlf() {
        let mut bytes = b"ok".to_vec();
        bytes.extend_from_slice(&[13, 10]);
        bytes.extend_from_slice(b"bad ");
        bytes.extend_from_slice(&[0xff, 0xfe]);
        bytes.extend_from_slice(b" bytes");
        bytes.push(10);
        bytes.extend_from_slice(b"last");
        let mut r = Cursor::new(bytes);
        assert_eq!(read_line_lossy(&mut r).as_deref(), Some("ok"));
        let second = read_line_lossy(&mut r).unwrap();
        assert!(second.starts_with("bad ") && second.ends_with(" bytes"));
        assert_eq!(read_line_lossy(&mut r).as_deref(), Some("last"));
        assert_eq!(read_line_lossy(&mut r), None);
    }
}
