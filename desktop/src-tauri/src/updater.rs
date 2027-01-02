//! In-app update check and install on top of tauri-plugin-updater.
//!
//! The endpoint comes from `plugins.updater.endpoints` in tauri.conf.json. In debug builds only,
//! setting `EDITMAMEI_DESKTOP_UPDATE_URL` overrides it at runtime (used to test against a local
//! feed); a plain-http override is accepted only for a loopback address. Every update is verified
//! against the pinned public key before it is installed, whatever the transport.

use serde::Serialize;
use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;
#[cfg(debug_assertions)]
use tauri::Url;

use crate::error::AppError;
use crate::update_prefs::{self, Launch, UpdateSettings};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The update `update_install` installs: the last one found, which is the one the window shows.
pub struct Pending<T> {
    update: Option<T>,
    /// Counts the button's answers, so a check at launch that ends after one does not replace it. A check that failed is
    /// none: what the one at launch found stays then.
    asked: u64,
}

impl<T> Default for Pending<T> {
    fn default() -> Self {
        Self {
            update: None,
            asked: 0,
        }
    }
}

impl<T> Pending<T> {
    /// What the button found, an update or none. It always counts.
    fn answer(&mut self, found: Option<T>) {
        self.asked += 1;
        self.update = found;
    }

    /// What the check at launch found. False, and nothing changes, when the button was used since it began.
    fn offer(&mut self, found: T, asked: u64) -> bool {
        let first = self.asked == asked;
        if first {
            self.update = Some(found);
        }
        first
    }

    /// Keeps an update that did not install, so trying again needs no new check. One found meanwhile stays.
    fn put_back(&mut self, update: T) {
        self.update.get_or_insert(update);
    }
}

#[derive(Default)]
pub struct PendingUpdate(Mutex<Pending<Update>>);

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

impl From<&Update> for UpdateInfo {
    fn from(u: &Update) -> Self {
        Self {
            current: u.current_version.clone(),
            version: u.version.clone(),
            notes: u.body.clone(),
            date: u.date.map(|d| d.to_string()),
        }
    }
}

/// How long the check at launch may take. Not set on the updater itself, whose timeout covers the download too.
const LAUNCH_LIMIT: Duration = Duration::from_secs(10);
/// The same for the button. Someone waits for it, and it can be pressed again.
const BUTTON_LIMIT: Duration = Duration::from_secs(30);

const UNSEEN_TRIES: u32 = 5;
const UNSEEN_AGAIN: Duration = Duration::from_secs(60);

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

const UNREACHED: &str =
    "Editmamei could not reach the update server. Check your internet connection, then try again.";

/// What a failed check tells the person. The server answering without an update file is not a
/// connection problem, so it does not send them to check their internet.
fn check_error(e: &tauri_plugin_updater::Error) -> &'static str {
    use tauri_plugin_updater::Error;
    match e {
        Error::ReleaseNotFound => "No update is published right now. Try again later.",
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            "No update is published for this computer yet. Download the newest installer from editmamei.com."
        }
        Error::Reqwest(_) | Error::Network(_) => UNREACHED,
        _ => "The update server's answer could not be read. Try again later.",
    }
}

async fn find(app: &AppHandle) -> Result<Option<Update>, AppError> {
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
    updater
        .check()
        .await
        .map_err(|e| AppError::from(check_error(&e)))
}

/// What a check the person asked for found. One that gets no answer in time ends like one that did not reach the server.
async fn in_time<T>(
    limit: Duration,
    check: impl Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    let answer = tokio::time::timeout(limit, check).await;
    answer.unwrap_or_else(|_| Err(AppError::from(UNREACHED)))
}

/// The button in Settings. It works whatever the launch setting says, because the person asked.
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, AppError> {
    let found = in_time(BUTTON_LIMIT, find(&app)).await?;
    let info = found.as_ref().map(UpdateInfo::from);
    pending.0.lock().unwrap().answer(found);
    crate::remote::newer_version(&app, info.is_some());
    Ok(info)
}

/// What a check nobody asked for found. Without a yes in `settings` the check is never started, and there is nothing to
/// find. An error: there was no answer, or not in time.
async fn quietly<T, E>(
    settings: UpdateSettings,
    limit: Duration,
    check: impl Future<Output = Result<Option<T>, E>>,
) -> Result<Option<T>, ()> {
    if settings.launch != Launch::Check {
        return Ok(None);
    }
    let answer = tokio::time::timeout(limit, check).await;
    answer.map_err(|_| ())?.map_err(|_| ())
}

/// The check when the app opens. The setting is read here, so nothing is asked of the server unless it says so.
#[tauri::command]
pub async fn update_check_at_launch(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, AppError> {
    let asked = pending.0.lock().unwrap().asked;
    let settings = update_prefs::current(&app);
    let found = quietly(settings, LAUNCH_LIMIT, find(&app)).await;
    if found.as_ref().is_ok_and(Option::is_none) {
        crate::remote::newer_version(&app, false);
    }
    let Ok(Some(found)) = found else {
        return Ok(None);
    };
    let info = UpdateInfo::from(&found);
    let offered = pending.0.lock().unwrap().offer(found, asked);
    if offered {
        crate::remote::newer_version(&app, true);
    }
    Ok(offered.then_some(info))
}

/// The same check for a start without a window. What it finds is told beside the clock, and the window looks again when
/// it opens. Right after the person signed in to the computer there is often no network yet.
pub fn check_unseen(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let unseen = || app.get_webview_window("main").is_none();
        let ask = || quietly(update_prefs::current(&app), LAUNCH_LIMIT, find(&app));
        if until_answered(UNSEEN_TRIES, UNSEEN_AGAIN, unseen, ask)
            .await
            .is_some()
        {
            crate::remote::newer_version(&app, true);
        }
    });
}

/// Asks again as long as there is no answer and it is still `needed`. "Nothing found" is an answer.
async fn until_answered<T, F: Future<Output = Result<Option<T>, ()>>>(
    tries: u32,
    again: Duration,
    needed: impl Fn() -> bool,
    ask: impl Fn() -> F,
) -> Option<T> {
    for n in 0..tries {
        if n > 0 {
            tokio::time::sleep(again).await;
        }
        if !needed() {
            return None;
        }
        if let Ok(found) = ask().await {
            return found;
        }
    }
    None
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
        .update
        .take()
        .ok_or("No update has been found. Check for updates first.")?;
    if install(&app, &update).await.is_err() {
        pending.0.lock().unwrap().put_back(update);
        telemetry.update_failed(crate::util::now_secs());
        return Err(AppError::from(
            "The update could not be installed. Try again, or download the newest installer.",
        ));
    }
    crate::remote::update_installed(&app);
    app.request_restart();
    Ok(())
}

/// Every platform and package installs through the plugin, except an app installed from the .rpm (see `rpm`).
async fn install(app: &AppHandle, update: &Update) -> Result<(), ()> {
    let as_rpm = cfg!(target_os = "linux") && rpm::wanted().await;
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|_| ())?;
    crate::remote::before_update(app).await;
    let done = if as_rpm {
        rpm::install(bytes).await
    } else {
        update.install(bytes).map_err(|_| ())
    };
    if done.is_err() {
        crate::remote::resume(app);
    }
    done
}

/// The .rpm path. The plugin installs with `rpm -U`, which rpm 6 (Fedora 43 and later) refuses for a package that
/// carries no rpm signature. `dnf install` of a local file does not check one, so the update goes through dnf: the
/// plugin's `download` has already verified the update's own signature against the pinned key.
mod rpm {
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

    /// `bytes`: what `download` gave, so its signature is right.
    pub async fn install(bytes: Vec<u8>) -> Result<(), ()> {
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

#[cfg(test)]
mod launch_tests {
    use super::*;
    use crate::update_prefs::{Blocked, decide};
    use std::cell::Cell;

    const LIMIT: Duration = Duration::from_secs(5);

    #[tokio::test]
    async fn the_check_is_never_started_without_a_yes() {
        for (answer, blocked, starts) in [
            (Some(true), None, true),
            (None, None, false),
            (Some(false), None, false),
            (Some(true), Some(Blocked::Offline), false),
            (Some(true), Some(Blocked::Unreadable), false),
            (Some(true), Some(Blocked::Nix), false),
        ] {
            let started = Cell::new(false);
            let found = quietly(decide(answer, blocked), LIMIT, async {
                started.set(true);
                Ok::<_, ()>(Some(1))
            })
            .await;
            assert_eq!(started.get(), starts, "{answer:?} {blocked:?}");
            assert_eq!(found, Ok(starts.then_some(1)));
        }
    }

    #[tokio::test]
    async fn no_update_is_an_answer_and_a_failure_or_a_slow_one_is_none() {
        let yes = decide(Some(true), None);
        assert_eq!(
            quietly(yes, LIMIT, async { Ok::<Option<i32>, ()>(None) }).await,
            Ok(None)
        );
        assert_eq!(
            quietly(yes, LIMIT, async { Err::<Option<i32>, _>("down") }).await,
            Err(())
        );
        let never = std::future::pending::<Result<Option<i32>, ()>>();
        assert_eq!(
            quietly(yes, Duration::from_millis(20), never).await,
            Err(())
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_button_does_not_wait_for_a_server_that_never_answers() {
        let began = tokio::time::Instant::now();
        let never = std::future::pending::<Result<Option<i32>, AppError>>();
        let e = in_time(BUTTON_LIMIT, never).await.unwrap_err();
        assert!(e.message.contains("could not reach the update server"));
        assert_eq!(began.elapsed().as_secs(), BUTTON_LIMIT.as_secs());
        // An answer, and a failure of its own, come through as they are.
        assert_eq!(
            in_time(BUTTON_LIMIT, async { Ok(Some(1)) }).await,
            Ok(Some(1))
        );
        let own = AppError::from(NIX_UPDATE);
        let failed = in_time(BUTTON_LIMIT, async { Err::<(), _>(own.clone()) }).await;
        assert_eq!(failed, Err(own));
    }

    #[tokio::test]
    async fn a_start_without_a_window_asks_until_there_is_an_answer() {
        const NOW: Duration = Duration::from_millis(1);
        let asked = Cell::new(0);
        let on_the = |answers: u32, with: Option<i32>| {
            asked.set(0);
            let asked = &asked;
            move || {
                asked.set(asked.get() + 1);
                let n = asked.get();
                async move { if n < answers { Err(()) } else { Ok(with) } }
            }
        };
        assert_eq!(
            until_answered(5, NOW, || true, on_the(3, Some(7))).await,
            Some(7)
        );
        assert_eq!(asked.get(), 3);
        // No update is an answer too.
        assert_eq!(until_answered(5, NOW, || true, on_the(1, None)).await, None);
        assert_eq!(asked.get(), 1);
        assert_eq!(
            until_answered(5, NOW, || true, on_the(9, Some(7))).await,
            None
        );
        assert_eq!(asked.get(), 5);
        // A window has opened: that one asks.
        assert_eq!(
            until_answered(5, NOW, || asked.get() < 2, on_the(9, Some(7))).await,
            None
        );
        assert_eq!(asked.get(), 2);
    }

    #[test]
    fn a_failed_install_can_be_tried_again_without_a_new_check() {
        let mut p = Pending::default();
        p.answer(Some("0.2.0"));
        let update = p.update.take().unwrap();
        p.put_back(update);
        assert_eq!(p.update, Some("0.2.0"));
        // One found during the download is not replaced by the failed one.
        let failed = p.update.take().unwrap();
        p.answer(Some("0.3.0"));
        p.put_back(failed);
        assert_eq!(p.update, Some("0.3.0"));
    }

    #[test]
    fn a_launch_check_never_replaces_what_the_button_answered() {
        let mut p = Pending::default();
        let asked = p.asked;
        assert!(p.offer("0.2.0", asked));
        assert_eq!(p.update, Some("0.2.0"));

        for button in [Some("0.3.0"), None] {
            let mut p = Pending::default();
            let asked = p.asked;
            p.answer(button);
            assert!(!p.offer("0.2.0", asked));
            assert_eq!(p.update, button);
        }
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
