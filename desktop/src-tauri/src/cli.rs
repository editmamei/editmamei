//! Commands the app screens use besides the engine pipe: run the engine launcher once as a CLI,
//! report the launcher path, and toggle the Claude Desktop extension for Editmamei.

use serde::Serialize;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::AppHandle;

use crate::engine;

#[derive(Serialize)]
pub struct CliOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
}
#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

/// Absolute path of the launcher AI apps should run (the installed one when installed).
#[tauri::command]
pub fn launcher_path(app: AppHandle) -> Result<String, String> {
    engine::find_launcher(&app).map(|p| {
        let s = p.display().to_string();
        // Tauri resolves resource paths in verbatim form (a leading backslash-backslash-question-mark);
        // AI app configs want the plain drive path.
        match s.strip_prefix(r"\\?\") {
            Some(rest) => rest.to_string(),
            None => s,
        }
    })
}

/// Runs the launcher once with `args` and returns its output. A fresh process every time, so
/// no engine state is shared with the MCP session the Health screen holds.
#[tauri::command]
pub async fn engine_cli(app: AppHandle, args: Vec<String>) -> Result<CliOutput, String> {
    let launcher = engine::find_launcher(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&launcher);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        no_window(&mut cmd);
        let out = cmd
            .output()
            .map_err(|e| format!("run {}: {e}", launcher.display()))?;
        Ok(CliOutput {
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Process arguments after the executable, for the `--setup` handoff on first launch.
#[tauri::command]
pub fn startup_args() -> Vec<String> {
    std::env::args().skip(1).collect()
}

/// True when an executable path is the Claude Desktop app (MSIX package or per-user install).
/// Claude Code binaries are also called claude.exe, so they are told apart by location.
pub fn is_claude_desktop_path(path: &str) -> bool {
    let p = path.to_ascii_lowercase().replace('/', "\\");
    p.contains(r"\windowsapps\claude_")
        || p.contains(r"\anthropicclaude\")
        || p.contains(r"\programs\claude\")
}

/// True while the Claude Desktop app is running. Claude Code's native binary is also called
/// claude.exe, so processes are told apart by their install path.
#[tauri::command]
pub async fn claude_desktop_running() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| claude_desktop_running_sync())
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn claude_desktop_running_sync() -> Result<bool, String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | ForEach-Object { $_.ExecutablePath }",
    ])
    .stdin(Stdio::null());
    no_window(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .any(is_claude_desktop_path))
}
#[cfg(not(windows))]
fn claude_desktop_running_sync() -> Result<bool, String> {
    Ok(false)
}

const EXTENSION_ID: &str = "local.mcpb.editmamei.editmamei";

fn extension_settings_path() -> Result<PathBuf, String> {
    let appdata = std::env::var_os("APPDATA").ok_or("APPDATA is not set")?;
    Ok(PathBuf::from(appdata)
        .join("Claude")
        .join("Claude Extensions Settings")
        .join(format!("{EXTENSION_ID}.json")))
}

/// Sets `isEnabled` in the Claude Desktop settings file of the Editmamei extension. Refuses
/// with the message `claude_running` while Claude Desktop is open (it rewrites the file on exit).
#[tauri::command]
pub async fn set_extension_enabled(enabled: bool) -> Result<(), String> {
    if claude_desktop_running().await? {
        return Err("claude_running".into());
    }
    let path = extension_settings_path()?;
    set_enabled_in_file(&path, enabled)
}

pub fn set_enabled_in_file(path: &std::path::Path, enabled: bool) -> Result<(), String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let mut value: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("parse {}: {e}", path.display()))?;
    let obj = value
        .as_object_mut()
        .ok_or_else(|| "extension settings are not a JSON object".to_string())?;
    obj.insert("isEnabled".into(), serde_json::Value::Bool(enabled));
    let body = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.editmamei.tmp");
    std::fs::write(&tmp, body + "\n").map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn toggles_is_enabled_and_keeps_other_keys() {
        let dir = std::env::temp_dir().join(format!("editmamei-ext-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("ext.json");
        std::fs::write(&f, r#"{"isEnabled": true, "userConfig": {"a": 1}}"#).unwrap();
        set_enabled_in_file(&f, false).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["isEnabled"], false);
        assert_eq!(v["userConfig"]["a"], 1);
        set_enabled_in_file(&f, true).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["isEnabled"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
