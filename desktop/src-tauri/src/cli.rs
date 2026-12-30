//! Commands the app screens use besides the engine pipe: run the engine launcher once as a CLI
//! (only fixed, typed operations), report the launcher path, and toggle the Claude Desktop extension.

use serde::Serialize;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

use crate::engine;
use crate::error::AppError;
use crate::util::no_window;

#[derive(Serialize)]
pub struct CliOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// The launcher path as an AI app config wants it. Tauri resolves resource paths in verbatim form
/// (a leading backslash-backslash-question-mark); configs want the plain drive path. A Nix install gives the profile's
/// link instead of the store path, which a later version's clean-up deletes.
fn plain_launcher(app: &AppHandle) -> Result<String, String> {
    engine::find_launcher(app).map(|p| {
        let p = crate::nix::stable_launcher_here(&p).unwrap_or(p);
        let s = p.display().to_string();
        match s.strip_prefix(r"\\?\") {
            Some(rest) => rest.to_string(),
            None => s,
        }
    })
}

/// What the AI apps run, and whether each app's entry names the app (`--client <id>`): on macOS and Linux the shim,
/// written first (see shim.rs); on Windows, or when the shim can't be written, the launcher itself.
fn entry_program(app: &AppHandle) -> Result<(String, bool), String> {
    let launcher = plain_launcher(app)?;
    #[cfg(unix)]
    if let Some(shim) = refresh_shim(app, &launcher) {
        return Ok((shim, true));
    }
    Ok((launcher, false))
}

/// What the app says, and why "use Desktop" is refused, while this copy runs from a place that goes away (macOS).
pub const MOVE_NOTE: &str = "Move Editmamei Desktop to Applications so your AI apps can use it.";

/// Why no AI app may be pointed at a copy whose launcher is `launcher`: on macOS (`mac`), one running from a disk
/// image or a translocated folder, a path that goes away (`util::transient_mac_launcher`). None when it may.
pub fn use_desktop_refusal(launcher: &str, mac: bool) -> Option<AppError> {
    (mac && crate::util::transient_mac_launcher(launcher))
        .then(|| AppError::new("app_location", MOVE_NOTE))
}

/// Whether this copy runs from a place that goes away (only ever on macOS).
fn runs_from_transient_place(launcher: &str) -> bool {
    use_desktop_refusal(launcher, cfg!(target_os = "macos")).is_some()
}

/// The note to show on Home and Setup, or None when this copy is where it should be.
#[tauri::command]
pub fn app_location_note(app: AppHandle) -> Option<String> {
    let launcher = plain_launcher(&app).ok()?;
    runs_from_transient_place(&launcher).then(|| MOVE_NOTE.to_string())
}

/// Rewrites the shim for `launcher` and returns its path, or None (logged) when it can't be written. A copy running
/// from a place that goes away (macOS) leaves the shim as it is, with its last good launcher.
#[cfg(unix)]
fn refresh_shim(app: &AppHandle, launcher: &str) -> Option<String> {
    let home = app.path().home_dir().ok()?;
    match crate::shim::refresh(&home, launcher, cfg!(target_os = "macos")) {
        Ok(path) => path.map(|p| p.display().to_string()),
        Err(e) => {
            eprintln!("the AI apps' shim was not written: {e}");
            None
        }
    }
}

/// `repoint` arguments: move the AI apps whose entry runs exactly `launcher` onto `shim`.
#[cfg_attr(not(unix), allow(dead_code))]
pub fn repoint_args(launcher: &str, shim: &str) -> Vec<String> {
    vec![
        "repoint".into(),
        "--from".into(),
        launcher.to_string(),
        "--to".into(),
        shim.to_string(),
    ]
}

/// The apps `repoint` moved, from its JSON line (`{"lines":[{"client","outcome"}]}`).
#[cfg_attr(not(unix), allow(dead_code))]
pub fn repointed_clients(stdout: &str) -> Vec<String> {
    let Some(v) = stdout
        .lines()
        .find_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
    else {
        return vec![];
    };
    v["lines"]
        .as_array()
        .map(|lines| {
            lines
                .iter()
                .filter(|l| l["outcome"] == "repointed")
                .filter_map(|l| l["client"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// At start, on macOS and Linux: rewrite the shim, then move the entries an earlier version pointed straight at the
/// launcher onto it. Only entries that run exactly this app's launcher are moved; each move is logged here and listed
/// in the diagnostics (the engine keeps the record).
#[cfg(unix)]
pub async fn shim_on_start(app: AppHandle) {
    let Ok(launcher) = plain_launcher(&app) else {
        return;
    };
    if runs_from_transient_place(&launcher) {
        eprintln!(
            "running from {launcher}, which goes away: the shim keeps its launcher and no entry is moved"
        );
        return;
    }
    let Some(shim) = refresh_shim(&app, &launcher) else {
        return;
    };
    match run_launcher(&app, repoint_args(&launcher, &shim)).await {
        Ok(out) => {
            for client in repointed_clients(&out.stdout) {
                eprintln!("moved {client}'s Editmamei entry from the launcher to the shim");
            }
            if out.code != 0 {
                eprintln!(
                    "repoint ended with code {}: {}",
                    out.code,
                    out.stderr.trim()
                );
            }
        }
        Err(e) => eprintln!("repoint did not run: {e}"),
    }
}

/// Absolute path of the program the AI apps should run: the shim on macOS and Linux, the launcher on Windows.
#[tauri::command]
pub fn launcher_path(app: AppHandle) -> Result<String, AppError> {
    Ok(entry_program(&app)?.0)
}

/// Runs the launcher once with fixed `args` and returns its output. A fresh process every time, so
/// no engine state is shared with the MCP session the Health screen holds. Private on purpose: the
/// webview can only reach the typed commands below, never an arbitrary argument list.
pub(crate) async fn run_launcher(app: &AppHandle, args: Vec<String>) -> Result<CliOutput, String> {
    run_launcher_env(app, args, vec![]).await
}

/// `run_launcher` with extra environment variables for the child, for values that must stay off the command line.
async fn run_launcher_env(
    app: &AppHandle,
    args: Vec<String>,
    envs: Vec<(&'static str, String)>,
) -> Result<CliOutput, String> {
    let launcher = engine::find_launcher(app)?;
    let engine_env = engine::engine_env_for(app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&launcher);
        cmd.args(&args)
            .envs(engine_env)
            .envs(envs)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        no_window(&mut cmd);
        let out = cmd.output().map_err(|_| {
            "The editing engine could not be run. Reinstall Editmamei Desktop.".to_string()
        })?;
        Ok(CliOutput {
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    })
    .await
    .map_err(|_| "The editing engine did not finish. Try again.".to_string())?
}

fn strs(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

#[tauri::command]
pub async fn status_json(app: AppHandle) -> Result<CliOutput, AppError> {
    run_launcher(&app, strs(&["status", "--json"]))
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn license_json(app: AppHandle) -> Result<CliOutput, AppError> {
    run_launcher(&app, strs(&["license", "--json"]))
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn config_list(app: AppHandle) -> Result<CliOutput, AppError> {
    run_launcher(&app, strs(&["config", "list"]))
        .await
        .map_err(AppError::from)
}

/// The engine's cleaned-up diagnostic bundle as JSON (`report --json`), for "Report a problem".
#[tauri::command]
pub async fn report_json(app: AppHandle) -> Result<CliOutput, AppError> {
    run_launcher(&app, strs(&["report", "--json"]))
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn repair(app: AppHandle) -> Result<CliOutput, AppError> {
    run_launcher(&app, strs(&["repair"]))
        .await
        .map_err(AppError::from)
}

/// A license key is letters, digits, dashes and underscores. Anything that could read as an option
/// or carry whitespace is refused before it reaches the CLI.
pub fn license_key_ok(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 200
        && !key.starts_with('-')
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Runs `activate` with a key. It travels in the environment, not on the command line, where other processes could read it.
pub(crate) async fn activate_key(app: &AppHandle, key: &str) -> Result<CliOutput, String> {
    run_launcher_env(
        app,
        vec!["activate".into()],
        vec![(LICENSE_KEY_ENV, key.to_string())],
    )
    .await
}

/// `activate_key` for a key the person pasted, with a second form for an older engine.
pub(crate) async fn activate_pasted(app: &AppHandle, key: &str) -> Result<CliOutput, String> {
    let out = activate_key(app, key).await?;
    if out.code == 0 || !out.stderr.contains(ACTIVATE_USAGE_MARKER) {
        return Ok(out);
    }
    // An engine that predates the environment variable answers with its usage line: use the argument form.
    run_launcher(app, vec!["activate".into(), key.to_string()]).await
}

const LICENSE_KEY_ENV: &str = "EDITMAMEI_LICENSE_KEY";
/// What an engine without environment-variable support prints when `activate` gets no key argument.
const ACTIVATE_USAGE_MARKER: &str = "Usage: editmamei activate";

const CLIENT_IDS: [&str; 4] = ["claude_desktop", "claude_code", "cursor", "codex"];

/// `install` arguments that point the allowlisted clients at `program`; with `client_arg`, each app's entry also names
/// the app (`--client <id>`), as the shim needs.
pub fn use_desktop_args(
    program: &str,
    ids: &[String],
    client_arg: bool,
) -> Result<Vec<String>, String> {
    if ids.is_empty() {
        return Err("no AI app was chosen".into());
    }
    let mut cli_ids: Vec<String> = vec![];
    for id in ids {
        if !CLIENT_IDS.contains(&id.as_str()) {
            return Err(format!("unknown AI app: {id}"));
        }
        let cli = id.replace('_', "-");
        if !cli_ids.contains(&cli) {
            cli_ids.push(cli);
        }
    }
    let mut args: Vec<String> = vec![
        "install".into(),
        "--entry-command".into(),
        program.to_string(),
    ];
    if client_arg {
        args.push("--entry-client-arg".into());
    }
    args.extend(["--clients".into(), cli_ids.join(","), "--skip-skill".into()]);
    Ok(args)
}

/// Points the chosen AI apps at this app (the shim on macOS and Linux, the launcher on Windows). The path is computed
/// here, not by the webview.
#[tauri::command]
pub async fn use_desktop(app: AppHandle, client_ids: Vec<String>) -> Result<CliOutput, AppError> {
    if let Some(refused) = use_desktop_refusal(&plain_launcher(&app)?, cfg!(target_os = "macos")) {
        return Err(refused);
    }
    let (program, client_arg) = entry_program(&app)?;
    let args = use_desktop_args(&program, &client_ids, client_arg)?;
    let out = run_launcher(&app, args).await?;
    // The shim replays what install has just saved for each app.
    #[cfg(unix)]
    if client_arg && let Ok(launcher) = plain_launcher(&app) {
        refresh_shim(&app, &launcher);
    }
    Ok(out)
}

/// `restore` arguments: give every AI app that runs one of `programs` back the setup it had before.
pub fn restore_args(programs: &[String]) -> Vec<String> {
    let mut args = vec!["restore".to_string()];
    for p in programs {
        args.push("--entry-command".into());
        args.push(p.clone());
    }
    args
}

/// Every program of this app the AI apps may run: the shim first on macOS and Linux, then the launcher (entries an
/// earlier version made, or made while the shim could not be written).
fn desktop_programs(app: &AppHandle, launcher: &str) -> Vec<String> {
    #[cfg(unix)]
    if let Ok(home) = app.path().home_dir() {
        let shim = crate::shim::shim_path(&home).display().to_string();
        return vec![shim, launcher.to_string()];
    }
    #[cfg(not(unix))]
    let _ = app;
    vec![launcher.to_string()]
}

/// Stops using this app in every AI app (the uninstaller runs the same `restore`). Refused while Claude Desktop is
/// open, like the extension switch, because Claude Desktop rewrites its files when it closes.
#[tauri::command]
pub async fn stop_using_desktop(app: AppHandle) -> Result<CliOutput, AppError> {
    if claude_desktop_running().await? {
        return Err(AppError::claude_running());
    }
    let launcher = plain_launcher(&app)?;
    let out = run_launcher(&app, restore_args(&desktop_programs(&app, &launcher))).await?;
    #[cfg(unix)]
    refresh_shim(&app, &launcher);
    Ok(out)
}

const TOGGLE_KEYS: [&str; 8] = [
    "offline",
    "telemetry.usage",
    "telemetry.diagnostics",
    "telemetry.features",
    "update_check",
    "privacy.send_previews_to_llm",
    "desktop_offer",
    "install.desktop_launched",
];
const EDITORS: [&str; 4] = ["auto", "photoshop", "gimp", "photocraft"];
const DEFAULT_EDITORS: [&str; 4] = ["auto", "photoshop", "gimp", "photocraft"];

/// The team's settings that take one of a few words, besides `auto`, which unsets one. The engine has the same list
/// (`src/core/team-settings.ts`; a test compares them).
const TEAM_CHOICES: [(&str, &[&str]); 10] = [
    ("removal", &["never", "distractions", "anything"]),
    ("strength", &["light", "strong"]),
    ("photo_critic", &["relaxed", "strict"]),
    ("design_critic", &["relaxed", "strict"]),
    ("set_match", &["loose"]),
    ("design_editor", &["photoshop", "gimp", "photocraft"]),
    ("video_shape", &["reel", "portrait", "square", "wide"]),
    ("video_length", &["short", "medium", "long"]),
    (
        "music_style",
        &[
            "cinematic",
            "piano",
            "orchestral",
            "warm",
            "pop",
            "lofi",
            "ambient",
            "tech",
            "synthwave",
        ],
    ),
    ("sound_level", &["quiet", "loud"]),
];
const TEAM_WORDS_MAX: usize = 80;

/// Whether a setting of the team may hold `v`. The first character of free text is never a dash, so none is read as an option.
fn is_team_value(key: &str, v: &str) -> bool {
    if v == "auto" {
        return key == "mindset"
            || key == "fonts"
            || key == "colors"
            || TEAM_CHOICES.iter().any(|(k, _)| *k == key);
    }
    match key {
        "mindset" => {
            v.len() <= 45
                && v.starts_with(|c: char| c.is_ascii_lowercase())
                && v.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
        }
        "fonts" | "colors" => {
            v.encode_utf16().count() <= TEAM_WORDS_MAX
                && v.starts_with(|c: char| c.is_alphanumeric() || c == '#')
                && v.trim() == v
                // The marks of some scripts are no letters to Rust; the engine has the exact rule.
                && v.chars().all(|c| {
                    c.is_alphanumeric()
                        || " ,.#-".contains(c)
                        || (!c.is_ascii() && !c.is_control() && !c.is_whitespace())
                })
        }
        _ => TEAM_CHOICES
            .iter()
            .any(|(k, values)| *k == key && values.contains(&v)),
    }
}

/// `config set` arguments for an allowlisted key: booleans for the toggles, one of a few words for the editors and the
/// team's settings.
pub fn config_set_args(key: &str, value: &serde_json::Value) -> Result<Vec<String>, String> {
    let text = if TOGGLE_KEYS.contains(&key) {
        match value.as_bool() {
            Some(b) => b.to_string(),
            None => return Err(format!("{key} takes true or false")),
        }
    } else if key == "editor" {
        match value.as_str() {
            Some(v) if EDITORS.contains(&v) => v.to_string(),
            _ => return Err("editor must be auto, photoshop, gimp or photocraft".into()),
        }
    } else if key == "default_editor" {
        match value.as_str() {
            Some(v) if DEFAULT_EDITORS.contains(&v) => v.to_string(),
            _ => return Err("default_editor must be auto, photoshop, gimp or photocraft".into()),
        }
    } else if let Some(team) = key.strip_prefix("team.") {
        match value.as_str() {
            Some(v) if is_team_value(team, v) => v.to_string(),
            _ => return Err(format!("{key} can't be set to that")),
        }
    } else {
        return Err(format!("{key} is not a setting the app changes"));
    };
    Ok(vec!["config".into(), "set".into(), key.to_string(), text])
}

#[tauri::command]
pub async fn config_set(
    app: AppHandle,
    key: String,
    value: serde_json::Value,
) -> Result<CliOutput, AppError> {
    run_launcher(&app, config_set_args(&key, &value)?)
        .await
        .map_err(AppError::from)
}

fn settings_file(home: &std::path::Path) -> PathBuf {
    home.join(".editmamei").join("settings.json")
}

/// Whether `~/.editmamei/settings.json` is there but the engine cannot read it, which is when it runs with every
/// optional setting off. A missing file is fine (the engine writes one), and so is a blank one (with or without a
/// byte-order mark): the engine reads that as `{}`.
fn settings_unreadable_in(home: &std::path::Path) -> bool {
    let Ok(bytes) = std::fs::read(settings_file(home)) else {
        return settings_file(home).exists();
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    if body.iter().all(u8::is_ascii_whitespace) {
        return false;
    }
    !serde_json::from_slice::<serde_json::Value>(body).is_ok_and(|v| v.is_object())
}

/// Whether the engine's settings file cannot be read (the window then offers a reset).
#[tauri::command]
pub fn settings_unreadable(app: AppHandle) -> bool {
    app.path()
        .home_dir()
        .is_ok_and(|home| settings_unreadable_in(&home))
}

/// Has the engine put the usual settings back over an unreadable file (`config reset`): the old file is kept beside
/// it, usage statistics and feature details are off, and the file is replaced in one write. A file that reads fine
/// is left alone.
#[tauri::command]
pub async fn reset_settings(app: AppHandle) -> Result<(), AppError> {
    let home = app
        .path()
        .home_dir()
        .map_err(|_| AppError::from("Your home folder could not be found.".to_string()))?;
    if !settings_unreadable_in(&home) {
        return Err(AppError::from(
            "The settings file can be read, so it was left as it is.".to_string(),
        ));
    }
    let out = run_launcher(&app, vec!["config".into(), "reset".into()]).await?;
    if out.code != 0 {
        return Err(AppError::from(
            "The settings could not be reset. Check that the folder can be written, then try again.".to_string(),
        ));
    }
    Ok(())
}

/// Process arguments after the executable, for the `--setup` handoff on first launch.
#[tauri::command]
pub fn startup_args() -> Vec<String> {
    std::env::args().skip(1).collect()
}

/// True when an executable path is the Claude Desktop app (MSIX package or per-user install).
/// Claude Code binaries are also called claude.exe, so they are told apart by location.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn is_claude_desktop_path(path: &str) -> bool {
    let p = path.to_ascii_lowercase().replace('/', "\\");
    p.contains(r"\windowsapps\claude_")
        || p.contains(r"\anthropicclaude\")
        || p.contains(r"\programs\claude\")
}

/// True while the Claude Desktop app is running. Claude Code's native binary is also called
/// claude.exe, so processes are told apart by their install path.
#[tauri::command]
pub async fn claude_desktop_running() -> Result<bool, AppError> {
    Ok(
        tauri::async_runtime::spawn_blocking(claude_desktop_running_sync)
            .await
            .map_err(|_| {
                "Could not check whether Claude Desktop is open. Try again.".to_string()
            })??,
    )
}

/// Reads the process listing. A failed listing is an error, never "not running": the caller edits
/// a file Claude Desktop rewrites on exit, so an unknown state must not pass as a closed app.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn claude_running_from_output(listing_ok: bool, stdout: &str) -> Result<bool, String> {
    if !listing_ok {
        return Err("could not check whether Claude Desktop is running".into());
    }
    Ok(stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .any(is_claude_desktop_path))
}

#[cfg(windows)]
fn claude_desktop_running_sync() -> Result<bool, String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" -ErrorAction Stop | ForEach-Object { $_.ExecutablePath }",
    ])
    .stdin(Stdio::null());
    no_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|_| "Could not check whether Claude Desktop is open. Try again.".to_string())?;
    claude_running_from_output(out.status.success(), &String::from_utf8_lossy(&out.stdout))
}
#[cfg(target_os = "macos")]
fn claude_desktop_running_sync() -> Result<bool, String> {
    // `-x` matches the whole process name, so the app ("Claude") is found and its helper processes
    // ("Claude Helper ...") and Claude Code's lowercase `claude` are not.
    let out = Command::new("pgrep")
        .args(["-x", "Claude"])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "Could not check whether Claude Desktop is open. Try again.".to_string())?;
    claude_running_from_pgrep(out.status.code())
}
#[cfg(not(any(windows, target_os = "macos")))]
fn claude_desktop_running_sync() -> Result<bool, String> {
    // Unknown is not "closed": the caller edits a file Claude Desktop rewrites on exit.
    Err("This app cannot yet tell whether Claude Desktop is open on this system.".into())
}

/// `pgrep` answers 0 when a process matched, 1 when none did, and 2 or more (or no code at all) when it
/// could not look. Only 0 and 1 are answers; anything else is an error, never "not running".
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub fn claude_running_from_pgrep(code: Option<i32>) -> Result<bool, String> {
    match code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err("could not check whether Claude Desktop is running".into()),
    }
}

const EXTENSION_ID: &str = "local.mcpb.editmamei.editmamei";

/// The folder Claude Desktop keeps its files in (the same folder the engine writes
/// `claude_desktop_config.json` into; see `src/cli/paths.ts`).
fn claude_config_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let appdata = std::env::var_os("APPDATA").ok_or("APPDATA is not set")?;
        Ok(PathBuf::from(appdata).join("Claude"))
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("Claude"))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Err("Claude Desktop is not supported on this system.".to_string())
    }
}

fn extension_settings_path() -> Result<PathBuf, String> {
    Ok(claude_config_dir()?
        .join("Claude Extensions Settings")
        .join(format!("{EXTENSION_ID}.json")))
}

/// Sets `isEnabled` in the Claude Desktop settings file of the Editmamei extension. Refuses
/// with the code `claude_running` while Claude Desktop is open (it rewrites the file on exit).
#[tauri::command]
pub async fn set_extension_enabled(app: AppHandle, enabled: bool) -> Result<(), AppError> {
    if claude_desktop_running().await? {
        return Err(AppError::claude_running());
    }
    let path = extension_settings_path()?;
    let was_enabled = enabled_in_file(&path);
    set_enabled_in_file(&path, enabled)?;
    // The marker tells `restore` (run by the uninstaller) that this app turned the extension off, so it turns it back on.
    // It is left only when this call actually turned an enabled extension off; one the person had off stays off.
    if let Some(off) = marker_change(was_enabled, enabled)
        && let Ok(home) = app.path().home_dir()
        && let Err(e) = set_extension_marker(&home.join(".editmamei"), off)
    {
        eprintln!("could not update the extension marker: {e}");
    }
    Ok(())
}

/// The `isEnabled` value in the extension settings file; None when it can't be read.
fn enabled_in_file(path: &std::path::Path) -> Option<bool> {
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value.get("isEnabled")?.as_bool()
}

/// What to do with the marker after a switch: Some(true) leave it, Some(false) drop it, None leave it as it is.
pub fn marker_change(was_enabled: Option<bool>, enabled: bool) -> Option<bool> {
    if enabled {
        Some(false)
    } else if was_enabled == Some(true) {
        Some(true)
    } else {
        None
    }
}

/// The engine's `desktop-extension-off` marker (see `src/cli/desktop-restore.ts`).
const EXTENSION_OFF_MARKER: &str = "desktop-extension-off";

pub fn set_extension_marker(editmamei_dir: &std::path::Path, off: bool) -> std::io::Result<()> {
    let marker = editmamei_dir.join(EXTENSION_OFF_MARKER);
    if off {
        std::fs::create_dir_all(editmamei_dir)?;
        std::fs::write(marker, b"")
    } else {
        match std::fs::remove_file(marker) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

pub fn set_enabled_in_file(path: &std::path::Path, enabled: bool) -> Result<(), String> {
    let text =
        std::fs::read_to_string(path).map_err(|_| "The Claude Desktop extension settings could not be read. Open Claude Desktop once, then try again.".to_string())?;
    let mut value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "The Claude Desktop extension settings are not readable. Reinstall the extension, then try again.".to_string())?;
    let obj = value
        .as_object_mut()
        .ok_or_else(|| "The Claude Desktop extension settings are not readable. Reinstall the extension, then try again.".to_string())?;
    obj.insert("isEnabled".into(), serde_json::Value::Bool(enabled));
    let body = serde_json::to_string_pretty(&value)
        .map_err(|_| "The extension settings could not be encoded.".to_string())?;
    // The .bak is the file as Claude Desktop last wrote it: made once, and never overwritten by a later change.
    let backup = path.with_extension("json.bak");
    if !backup.exists() {
        std::fs::copy(path, &backup).map_err(|_| {
            "The extension settings could not be backed up, so nothing was changed.".to_string()
        })?;
    }
    const NOT_SAVED: &str =
        "The extension settings could not be saved. Close Claude Desktop, then try again.";
    // Write a new file that only this call can have created (create_new), so it is the only file removed on failure.
    let tmp = path.with_extension(format!("json.editmamei.{}.tmp", std::process::id()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|_| NOT_SAVED.to_string())?;
    if file
        .write_all(body.as_bytes())
        .and_then(|_| {
            file.write_all(
                b"
",
            )
        })
        .is_err()
    {
        drop(file);
        let _ = std::fs::remove_file(&tmp);
        return Err(NOT_SAVED.into());
    }
    drop(file);
    std::fs::rename(&tmp, path).map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        NOT_SAVED.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn use_desktop_is_refused_from_a_mac_copy_that_goes_away() {
        for gone in [
            "/Volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/private/var/folders/xy/abc/T/AppTranslocation/0F1E-4B5A/d/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/private/var/folders/xy/abc/T/apptranslocation/0F1E-4B5A/d/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        ] {
            let refused = use_desktop_refusal(gone, true).expect(gone);
            assert_eq!(refused.code, "app_location");
            assert_eq!(refused.message, MOVE_NOTE);
            // Off a Mac no place goes away like that.
            assert!(use_desktop_refusal(gone, false).is_none(), "{gone}");
        }
        let applications = "/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine";
        assert!(use_desktop_refusal(applications, true).is_none());
    }

    #[test]
    fn tells_claude_code_from_the_desktop_app() {
        assert!(!is_claude_desktop_path(
            r"c:\Users\a\.vscode\extensions\anthropic.claude-code-2.1\resources\native-binary\claude.exe"
        ));
        assert!(!is_claude_desktop_path(r"C:\Users\a\.local\bin\claude.exe"));
        assert!(!is_claude_desktop_path(
            r"C:\Users\a\AppData\Roaming\Claude\claude-code\2.1.330\claude.exe"
        ));
        assert!(is_claude_desktop_path(
            r"C:\Users\a\AppData\Local\AnthropicClaude\app-1.0\claude.exe"
        ));
        assert!(is_claude_desktop_path(
            r"C:\Program Files\WindowsApps\Claude_6.2_x64__pzs8sxrjxfjjc\app\Claude.exe"
        ));
    }

    #[test]
    fn a_failed_process_listing_is_an_error() {
        assert!(claude_running_from_output(false, "").is_err());
        assert!(!claude_running_from_output(true, "").unwrap());
        assert!(
            claude_running_from_output(
                true,
                "C:\\Users\\a\\AppData\\Local\\AnthropicClaude\\app-1\\claude.exe\r\n"
            )
            .unwrap()
        );
    }

    #[test]
    fn pgrep_codes_are_answers_only_for_match_and_no_match() {
        assert!(claude_running_from_pgrep(Some(0)).unwrap());
        assert!(!claude_running_from_pgrep(Some(1)).unwrap());
        assert!(claude_running_from_pgrep(Some(2)).is_err());
        assert!(claude_running_from_pgrep(Some(3)).is_err());
        assert!(claude_running_from_pgrep(None).is_err());
    }

    #[test]
    fn restore_names_only_desktops_programs() {
        assert_eq!(
            restore_args(&["C:/L/e.exe".to_string()]),
            vec!["restore", "--entry-command", "C:/L/e.exe"]
        );
        assert_eq!(
            restore_args(&["/h/.editmamei/bin/s".to_string(), "/a/l".to_string()]),
            vec![
                "restore",
                "--entry-command",
                "/h/.editmamei/bin/s",
                "--entry-command",
                "/a/l"
            ]
        );
    }

    #[test]
    fn repoint_moves_from_the_launcher_to_the_shim_and_reports_only_moved_apps() {
        assert_eq!(
            repoint_args("/a/l", "/h/s"),
            vec!["repoint", "--from", "/a/l", "--to", "/h/s"]
        );
        let out = r#"{"lines":[{"client":"cursor","outcome":"repointed"},{"client":"claude-desktop","outcome":"waiting"},{"client":"codex","outcome":"failed"}]}"#;
        assert_eq!(repointed_clients(&format!("{out}\n")), vec!["cursor"]);
        assert!(repointed_clients("").is_empty());
        assert!(repointed_clients("not json").is_empty());
    }

    #[test]
    fn the_extension_marker_follows_the_switch() {
        let dir = std::env::temp_dir().join(format!("editmamei-marker-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let marker = dir.join("desktop-extension-off");
        set_extension_marker(&dir, true).unwrap();
        assert!(marker.is_file());
        set_extension_marker(&dir, false).unwrap();
        assert!(!marker.exists());
        // Turning on with no marker is fine.
        set_extension_marker(&dir, false).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_marker_is_left_only_when_this_app_turned_an_enabled_extension_off() {
        assert_eq!(marker_change(Some(true), false), Some(true));
        assert_eq!(marker_change(Some(false), false), None);
        assert_eq!(marker_change(None, false), None);
        assert_eq!(marker_change(Some(false), true), Some(false));
        assert_eq!(marker_change(None, true), Some(false));
    }

    #[test]
    fn use_desktop_allows_only_known_clients() {
        let args = use_desktop_args(
            "C:/L/e.exe",
            &ids(&["claude_desktop", "claude_code", "claude_code"]),
            false,
        )
        .unwrap();
        // Windows: the launcher itself, with no client args.
        assert_eq!(
            args,
            vec![
                "install",
                "--entry-command",
                "C:/L/e.exe",
                "--clients",
                "claude-desktop,claude-code",
                "--skip-skill"
            ]
        );
        assert!(use_desktop_args("x", &ids(&[]), false).is_err());
        assert!(use_desktop_args("x", &ids(&["cursor", "--all"]), true).is_err());
        assert!(use_desktop_args("x", &ids(&["vscode"]), false).is_err());
    }

    #[test]
    fn the_shim_gets_client_args() {
        let args = use_desktop_args("/h/.editmamei/bin/s", &ids(&["cursor"]), true).unwrap();
        assert_eq!(
            args,
            vec![
                "install",
                "--entry-command",
                "/h/.editmamei/bin/s",
                "--entry-client-arg",
                "--clients",
                "cursor",
                "--skip-skill"
            ]
        );
    }

    #[test]
    fn config_set_allows_only_known_keys_with_typed_values() {
        assert_eq!(
            config_set_args("telemetry.usage", &json!(false)).unwrap(),
            vec!["config", "set", "telemetry.usage", "false"]
        );
        assert!(config_set_args("telemetry.usage", &json!("false")).is_err());
        for on in [true, false] {
            assert_eq!(
                config_set_args("offline", &json!(on)).unwrap(),
                vec!["config", "set", "offline", &on.to_string()]
            );
        }
        assert!(config_set_args("offline", &json!("true")).is_err());
        // Feature names: offline mode turns it off, so the app must be able to turn it back on.
        assert_eq!(
            config_set_args("telemetry.features", &json!(true)).unwrap(),
            vec!["config", "set", "telemetry.features", "true"]
        );
        assert!(config_set_args("editor", &json!("gimp")).is_ok());
        assert!(config_set_args("editor", &json!("photocraft")).is_ok());
        assert!(config_set_args("editor", &json!("emacs")).is_err());
        assert!(config_set_args("editor", &json!(true)).is_err());
        assert_eq!(
            config_set_args("default_editor", &json!("photocraft")).unwrap(),
            vec!["config", "set", "default_editor", "photocraft"]
        );
        assert!(config_set_args("default_editor", &json!("auto")).is_ok());
        assert!(config_set_args("default_editor", &json!("lightroom")).is_err());
        assert!(config_set_args("default_editor", &json!(true)).is_err());
        assert!(config_set_args("install_choice", &json!("engine")).is_err());
        assert_eq!(
            config_set_args("team.strength", &json!("light")).unwrap(),
            vec!["config", "set", "team.strength", "light"]
        );
        for (key, value) in [
            ("team.strength", "auto"),
            ("team.mindset", "mine-golden-hour"),
            ("team.mindset", "family_photographer"),
            ("team.fonts", "Futura, Garamond"),
            ("team.colors", "#1A2B3C, Grün"),
            ("team.fonts", "ภาษาที่, देवनागरी"),
        ] {
            assert!(config_set_args(key, &json!(value)).is_ok(), "{key} {value}");
        }
        for (key, value) in [
            ("team.strength", "huge"),
            ("team.other", "auto"),
            ("team.", "auto"),
            ("team.mindset", "--help"),
            ("team.mindset", "../mine"),
            ("team.fonts", "--help"),
            ("team.fonts", ""),
            ("team.colors", "red\" & calc"),
            ("team.colors", "red\nblue"),
            ("team.colors", "red "),
        ] {
            assert!(
                config_set_args(key, &json!(value)).is_err(),
                "{key} {value}"
            );
        }
        assert!(config_set_args("team.fonts", &json!("a".repeat(80))).is_ok());
        assert!(config_set_args("team.fonts", &json!("a".repeat(81))).is_err());
        assert!(config_set_args("team.strength", &json!(true)).is_err());
        assert!(config_set_args("--help", &json!(true)).is_err());
    }

    #[test]
    fn only_a_file_the_engine_cannot_read_counts_as_unreadable() {
        let home = std::env::temp_dir().join(format!("em-reset-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".editmamei")).unwrap();
        let file = settings_file(&home);
        assert!(!settings_unreadable_in(&home));
        for (body, bad) in [
            (&b"{not json"[..], true),
            (b"[1]", true),
            (br#"{"update_check":true}"#, false),
            (b"", false),
            (b"  \r\n\t", false),
            (b"\xEF\xBB\xBF", false),
            (b"\xEF\xBB\xBF \n", false),
            (b"\xEF\xBB\xBF{\"a\":1}", false),
        ] {
            std::fs::write(&file, body).unwrap();
            assert_eq!(settings_unreadable_in(&home), bad, "{body:?}");
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn license_keys_cannot_carry_options_or_spaces() {
        assert!(license_key_ok("EDITMAMEI-ABCD-1234_x"));
        assert!(!license_key_ok(""));
        assert!(!license_key_ok("--json"));
        assert!(!license_key_ok("a b"));
        assert!(!license_key_ok(&"a".repeat(201)));
    }

    #[test]
    fn bad_json_is_refused_and_left_alone() {
        let dir = std::env::temp_dir().join(format!("editmamei-ext-bad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("ext.json");
        std::fs::write(&f, "{ not json").unwrap();
        assert!(set_enabled_in_file(&f, false).is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{ not json");
        std::fs::write(&f, "[1,2]").unwrap();
        assert!(set_enabled_in_file(&f, false).is_err());
        assert!(set_enabled_in_file(&dir.join("missing.json"), true).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn toggles_is_enabled_and_keeps_other_keys() {
        let dir = std::env::temp_dir().join(format!("editmamei-ext-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("ext.json");
        std::fs::write(&f, r#"{"isEnabled": true, "userConfig": {"a": 1}}"#).unwrap();
        set_enabled_in_file(&f, false).unwrap();
        let v: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["isEnabled"], false);
        assert_eq!(v["userConfig"]["a"], 1);
        let bak: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(f.with_extension("json.bak")).unwrap())
                .unwrap();
        assert_eq!(bak["isEnabled"], true);
        set_enabled_in_file(&f, true).unwrap();
        let v: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["isEnabled"], true);
        // the .bak stays the original, not the state before the latest change
        let bak: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(f.with_extension("json.bak")).unwrap())
                .unwrap();
        assert_eq!(bak["isEnabled"], true);
        assert!(
            !std::fs::read_dir(&dir).unwrap().any(|e| e
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
