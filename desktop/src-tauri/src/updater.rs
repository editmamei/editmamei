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
    install(&update).await.map_err(|_| {
        telemetry.update_failed(crate::util::now_secs());
        AppError::from(
            "The update could not be installed. Try again, or download the newest installer.",
        )
    })?;
    app.request_restart();
    Ok(())
}

/// Every platform and package installs through the plugin, except an app installed from the .rpm (see `rpm`).
async fn install(update: &Update) -> Result<(), ()> {
    #[cfg(target_os = "linux")]
    if rpm::wanted().await {
        return rpm::install(update).await;
    }
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| ())
}

/// The .rpm path. The plugin installs with `rpm -U`, which rpm 6 (Fedora 43 and later) refuses for a package that
/// carries no rpm signature. `dnf install` of a local file does not check one, so the update goes through dnf: the
/// plugin's `download` has already verified the update's own signature against the pinned key.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod rpm {
    use super::Update;
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};

    /// A private folder (0700) for the package, removed when this is dropped, whatever happened.
    pub struct TempDir(PathBuf);

    impl TempDir {
        pub fn new() -> Result<Self, ()> {
            let mut id = [0u8; 8];
            getrandom::fill(&mut id).map_err(|_| ())?;
            let name: String = id.iter().map(|b| format!("{b:02x}")).collect();
            let path = std::env::temp_dir().join(format!("editmamei-update-{name}"));
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut dir = std::fs::DirBuilder::new();
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
            dir.create(&path).map_err(|_| ())?;
            Ok(Self(path))
        }

        pub fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Writes `bytes` to a new file (0600) in `dir`; an existing file is never reused.
    pub fn write_package(dir: &Path, bytes: &[u8]) -> Result<PathBuf, ()> {
        use std::io::Write;
        let path = dir.join("editmamei-desktop.rpm");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&path).map_err(|_| ())?;
        file.write_all(bytes).map_err(|_| ())?;
        Ok(path)
    }

    /// What `pkexec` runs. No option turns the package checks off.
    pub fn pkexec_args(package: &Path) -> Vec<OsString> {
        vec![
            "/usr/bin/dnf".into(),
            "install".into(),
            "-y".into(),
            "--".into(),
            package.as_os_str().to_owned(),
        ]
    }

    fn on_path(program: &str) -> bool {
        std::env::var_os("PATH")
            .is_some_and(|paths| std::env::split_paths(&paths).any(|d| d.join(program).is_file()))
    }

    /// Whether the running app came from the .rpm: the bundle type Tauri recorded, else the package database.
    fn from_rpm() -> bool {
        use tauri::utils::{config::BundleType, platform::bundle_type};
        match bundle_type() {
            Some(BundleType::Rpm) => true,
            Some(_) => false,
            None => std::env::current_exe().is_ok_and(|exe| {
                std::process::Command::new("/usr/bin/rpm")
                    .arg("-qf")
                    .arg(exe)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            }),
        }
    }

    /// An app installed from the .rpm, on a machine that has dnf.
    pub async fn wanted() -> bool {
        tauri::async_runtime::spawn_blocking(|| on_path("dnf") && from_rpm())
            .await
            .unwrap_or(false)
    }

    pub async fn install(update: &Update) -> Result<(), ()> {
        let bytes = update.download(|_, _| {}, || {}).await.map_err(|_| ())?;
        tauri::async_runtime::spawn_blocking(move || {
            let dir = TempDir::new()?;
            let package = write_package(dir.path(), &bytes)?;
            let status = std::process::Command::new("/usr/bin/pkexec")
                .args(pkexec_args(&package))
                .status()
                .map_err(|_| ())?;
            if status.success() { Ok(()) } else { Err(()) }
        })
        .await
        .map_err(|_| ())?
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_package_goes_to_a_private_folder_that_is_removed_after() {
            let path;
            {
                let dir = TempDir::new().unwrap();
                path = dir.path().to_path_buf();
                let file = write_package(dir.path(), b"rpm bytes").unwrap();
                assert_eq!(std::fs::read(&file).unwrap(), b"rpm bytes");
                // A second package never lands on the first.
                assert!(write_package(dir.path(), b"other").is_err());
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode =
                        |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
                    assert_eq!(mode(dir.path()), 0o700);
                    assert_eq!(mode(&file), 0o600);
                }
            }
            assert!(!path.exists());
        }

        #[test]
        fn dnf_installs_the_local_file_with_no_check_turned_off() {
            let args = pkexec_args(Path::new("/tmp/x/editmamei-desktop.rpm"));
            assert_eq!(
                args,
                [
                    "/usr/bin/dnf",
                    "install",
                    "-y",
                    "--",
                    "/tmp/x/editmamei-desktop.rpm"
                ]
                .map(OsString::from)
            );
            assert!(
                !args
                    .iter()
                    .any(|a| a.to_string_lossy().contains("nogpgcheck"))
            );
        }
    }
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
