//! In-app update check and install on top of tauri-plugin-updater.
//!
//! The endpoint comes from `plugins.updater.endpoints` in tauri.conf.json. In debug builds only,
//! setting `EDITMAMEI_DESKTOP_UPDATE_URL` overrides it at runtime (used to test against a local
//! feed); a plain-http override is accepted only for a loopback address. Every update is verified
//! against the pinned public key before it is installed, whatever the transport.

use serde::Serialize;
use std::sync::Mutex;
#[cfg(debug_assertions)]
use tauri::Url;

use crate::error::AppError;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[cfg(debug_assertions)]
fn is_loopback(url: &Url) -> bool {
    crate::util::is_loopback_host(url.host_str())
}

/// The runtime endpoint override, validated. `Ok(None)` when the variable is unset or empty.
#[cfg(debug_assertions)]
pub fn endpoint_override(raw: Option<String>) -> Result<Option<Url>, String> {
    let Some(raw) = raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let url: Url = raw
        .parse()
        .map_err(|e| format!("EDITMAMEI_DESKTOP_UPDATE_URL is not a URL: {e}"))?;
    match url.scheme() {
        "https" => Ok(Some(url)),
        "http" if is_loopback(&url) => Ok(Some(url)),
        _ => Err("EDITMAMEI_DESKTOP_UPDATE_URL must be https (or http to this machine)".into()),
    }
}

/// Said when the app runs from the Nix store: it was installed with Nix, which updates it.
const NIX_UPDATE: &str = "This copy was installed with Nix. Update it with Nix the way you installed it, for example `nix profile upgrade`.";

/// What a failed check tells the person. The server answering without an update file is not a
/// connection problem, so it does not send them to check their internet.
fn check_error(e: &tauri_plugin_updater::Error) -> &'static str {
    use tauri_plugin_updater::Error;
    match e {
        Error::ReleaseNotFound => "No update is published right now. Try again later.",
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            "No update is published for this computer yet. Download the newest installer from editmamei.com."
        }
        Error::Reqwest(_) | Error::Network(_) => {
            "Editmamei could not reach the update server. Check your internet connection, then try again."
        }
        _ => "The update server's answer could not be read. Try again later.",
    }
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, AppError> {
    if std::env::current_exe().is_ok_and(|e| crate::nix::installed_with_nix(&e)) {
        return Err(AppError::from(NIX_UPDATE));
    }
    #[allow(unused_mut)]
    let mut builder = app.updater_builder();
    #[cfg(debug_assertions)]
    if let Some(url) = endpoint_override(std::env::var("EDITMAMEI_DESKTOP_UPDATE_URL").ok())? {
        builder = builder
            .endpoints(vec![url])
            .map_err(|_| AppError::from("The update address is not usable."))?;
    }
    let updater = builder.build().map_err(|_| {
        AppError::from("The updater could not start. Restart the app, then try again.")
    })?;
    let found = updater
        .check()
        .await
        .map_err(|e| AppError::from(check_error(&e)))?;
    let info = found.as_ref().map(|u| UpdateInfo {
        current: u.current_version.clone(),
        version: u.version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *pending.0.lock().unwrap() = found;
    Ok(info)
}

/// Downloads, verifies and installs the update found by `update_check`, then starts the new
/// version. On Windows the installer closes the app and starts it itself; on macOS the new
/// bundle replaces the old one in place, so the app restarts here (through the normal exit,
/// which stops the engine first).
#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    pending: State<'_, PendingUpdate>,
    telemetry: State<'_, crate::telemetry::Telemetry>,
) -> Result<(), AppError> {
    let update = pending
        .0
        .lock()
        .unwrap()
        .take()
        .ok_or("No update has been found. Check for updates first.")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| {
            telemetry.update_failed(crate::util::now_secs());
            AppError::from(
                "The update could not be installed. Try again, or download the newest installer.",
            )
        })?;
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod check_error_tests {
    use super::*;
    use tauri_plugin_updater::Error;

    #[test]
    fn a_missing_update_file_is_not_called_a_connection_problem() {
        assert!(check_error(&Error::ReleaseNotFound).starts_with("No update is published"));
        assert!(
            check_error(&Error::TargetNotFound("linux-x86_64".into())).contains("this computer")
        );
        assert!(check_error(&Error::Network("down".into())).contains("internet connection"));
    }
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;

    #[test]
    fn override_accepts_https_and_loopback_http_only() {
        assert!(endpoint_override(None).unwrap().is_none());
        assert!(endpoint_override(Some("  ".into())).unwrap().is_none());
        assert!(
            endpoint_override(Some("https://example.com/l.json".into()))
                .unwrap()
                .is_some()
        );
        assert!(
            endpoint_override(Some("http://127.0.0.1:8123/latest.json".into()))
                .unwrap()
                .is_some()
        );
        assert!(endpoint_override(Some("http://example.com/l.json".into())).is_err());
        assert!(endpoint_override(Some("ftp://127.0.0.1/l.json".into())).is_err());
        assert!(endpoint_override(Some("not a url".into())).is_err());
    }
}
