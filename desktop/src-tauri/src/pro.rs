//! Editmamei Pro from the person's own account: once they are signed in (connect.rs), the app asks the account for their
//! license key and activates it the way a pasted one is activated (cli.rs).
//!
//! - The key goes from the account's answer to the engine's environment and nowhere else: not to the window, a log, a file
//!   of the app or the command line. The window gets one word (`Found`).
//! - A license that works is left alone, and the account is then not asked at all.
//! - Which activation came from the account is kept in a file of the app's own, by the activation's id. Signing out turns off
//!   that one and no other: a pasted key stays, and so does anything activated since.
//! - Asking, pasting a key, deactivating and signing out take turns. Two at once could take both places of a license, or turn
//!   Pro on after a sign-out. The person's own step ends a question to the account that is still open.
//! - The app also asks at each start (`turn_on_at_start`), but takes no place by itself where the person gave one up, or where
//!   the last activation did not work (`held`).

use serde::Serialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tokio::sync::{Mutex, MutexGuard, watch};

use crate::chats::write_atomic;
use crate::cli::{self, CliOutput};
use crate::connect::{ConnectState, SignIn, Status};
use crate::error::AppError;
use crate::providers::collect_capped;

const PATH: &str = "/desktop/pro";
/// The app asks because it started. The account then asks the payment service only about people it has as customers.
const PATH_AT_START: &str = "/desktop/pro?at=start";
/// Longer than the account waits for the payment service.
const ASK: Duration = Duration::from_secs(60);
const MAX_ANSWER: usize = 64 * 1024;
/// The engine's own code for a license whose places are all taken (`PolarLicenseError` in src/license/polar-client.ts).
const FULL_CODE: &str = "seat_limit_reached";
const MARK_FILE: &str = "pro-from-account.json";
/// Beside it while Pro waits for the person to turn it on (`held`).
const HOLD_FILE: &str = "pro-waits-for-the-person";
/// The last activation the app saw on this computer, whoever made it.
const SEEN_FILE: &str = "pro-activation-seen.json";

/// A license key on its way from the account to the engine. Never printed: no `Debug`.
pub struct Key(String);

/// How asking the account for Pro ended. All that the window hears.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Found {
    /// Pro is on now.
    On,
    /// A license that works was here already; the account was not asked.
    Already,
    /// The account answered that there is no Pro under its email.
    None,
    /// There is one, and it is in use on as many computers as it may be.
    Full,
    /// There is one, and activating it did not work.
    Failed,
    /// The account, or the license on this computer, could not be checked. Never a "no".
    Unchecked,
    /// The sign-in the question belongs to is over. Someone else may be signed in.
    SignedOut,
    /// The person signed out, pasted a key or deactivated in the meantime.
    Stopped,
    /// Pro waits for the person to turn it on (`held`), so a start of the app asked nobody.
    Waits,
}

/// What signing out did to Pro that came from the account.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Left {
    /// Off, and this computer's place is free.
    Off,
    /// Off here, but the licensing service did not hear of it.
    OffHereOnly,
    /// It could not be turned off.
    StillOn,
}

#[derive(Serialize)]
pub struct SignedOut {
    #[serde(flatten)]
    status: Status,
    /// None when there was no Pro from the account.
    pro: Option<Left>,
}

/// The license on this computer. A trait so the tests need no engine and touch nobody's license.
pub(crate) trait License {
    /// Whether it works now; None when that could not be found out.
    async fn works(&self) -> Option<bool>;
    async fn activate(&self, key: &Key) -> Result<CliOutput, String>;
    async fn deactivate(&self) -> Result<CliOutput, String>;
    /// The id of the activation stored here, when there is one.
    fn activation(&self) -> Option<String>;
    /// The licensing service said that this computer was taken off the license.
    fn removed(&self) -> bool;
    /// Where the activation that came from the account is noted.
    fn mark_file(&self) -> Option<PathBuf>;
}

struct Engine<'a>(&'a AppHandle);

impl Engine<'_> {
    fn license_file(&self) -> Option<PathBuf> {
        let home = self.0.path().home_dir().ok()?;
        Some(home.join(".editmamei").join("license.json"))
    }
}

impl License for Engine<'_> {
    async fn works(&self) -> Option<bool> {
        let out = cli::run_launcher(self.0, vec!["license".into(), "--json".into()])
            .await
            .ok()?;
        entitled(&out)
    }
    async fn activate(&self, key: &Key) -> Result<CliOutput, String> {
        cli::activate_key(self.0, &key.0).await
    }
    async fn deactivate(&self) -> Result<CliOutput, String> {
        cli::run_launcher(self.0, vec!["deactivate".into()]).await
    }
    fn activation(&self) -> Option<String> {
        id_in(&self.license_file()?)
    }
    fn removed(&self) -> bool {
        self.license_file().is_some_and(|f| removed_in(&f))
    }
    fn mark_file(&self) -> Option<PathBuf> {
        Some(self.0.path().app_config_dir().ok()?.join(MARK_FILE))
    }
}

/// The verdict of `license --json`.
fn entitled(out: &CliOutput) -> Option<bool> {
    if out.code != 0 {
        return None;
    }
    let v: Value = serde_json::from_str(&out.stdout).ok()?;
    v.get("entitled")?.as_bool()
}

/// The `activation_id` in the engine's license file.
fn id_in(path: &std::path::Path) -> Option<String> {
    let v: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let id = v.get("activation_id")?.as_str()?;
    (!id.is_empty()).then(|| id.to_string())
}

/// `activation_removed` in the engine's license file (src/license/entitlement.ts).
fn removed_in(path: &std::path::Path) -> bool {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|v| v["activation_removed"] == true)
}

fn write_note(license: &impl License, what: Value) {
    let Some(path) = license.mark_file() else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    // Without the note Pro counts as pasted, and a sign-out leaves it on.
    if let Err(e) = write_atomic(&path, what.to_string().as_bytes()) {
        eprintln!("could not note that Pro came from the account: {e}");
    }
}

fn note(license: &impl License, activation: &str) {
    write_note(license, json!({ "activation_id": activation }));
}

/// Written before an activation with the account's key. The engine stores the license well before it is done (it downloads
/// the Pro tools next), and the app may be closed in between: any activation but `before` is then the account's.
fn note_begun(license: &impl License, before: Option<&str>, was_accounts: bool) {
    write_note(
        license,
        json!({ "activation_id": before.filter(|_| was_accounts), "replaces": before.unwrap_or("") }),
    );
}

fn forget(license: &impl License) {
    if let Some(path) = license.mark_file() {
        let _ = std::fs::remove_file(path);
    }
}

fn noted(license: &impl License) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(license.mark_file()?).ok()?).ok()
}

/// Whether the license on this computer is the one the account gave.
fn from_account(license: &impl License) -> bool {
    let Some(now) = license.activation() else {
        return false;
    };
    noted(license).is_some_and(|n| {
        n["activation_id"].as_str() == Some(&now)
            || n["replaces"].as_str().is_some_and(|before| before != now)
    })
}

fn hold_file(license: &impl License) -> Option<PathBuf> {
    Some(license.mark_file()?.with_file_name(HOLD_FILE))
}

/// From here on only the person turns Pro on. False when that could not be kept.
fn hold(license: &impl License) -> bool {
    let Some(path) = hold_file(license) else {
        return false;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    write_atomic(&path, b"").is_ok()
}

fn release(license: &impl License) {
    if let Some(path) = hold_file(license) {
        let _ = std::fs::remove_file(path);
    }
}

fn seen_file(license: &impl License) -> Option<PathBuf> {
    Some(license.mark_file()?.with_file_name(SEEN_FILE))
}

fn seen(license: &impl License) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(seen_file(license)?).ok()?).ok()
}

fn write_seen(license: &impl License, activation: &str, overruled: bool) {
    let Some(path) = seen_file(license) else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let what = json!({ "activation_id": activation, "overruled": overruled });
    if let Err(e) = write_atomic(&path, what.to_string().as_bytes()) {
        eprintln!("could not note the activation on this computer: {e}");
    }
}

/// Remembers the activation that is here, so that one that goes without the app (in a terminal) is missed.
fn see(license: &impl License) {
    if let Some(now) = license.activation()
        && seen(license).is_none_or(|s| s["activation_id"] != now.as_str())
    {
        write_seen(license, &now, false);
    }
}

/// Whether the license here is the account's. The window asks at each start, also when Pro is on and nothing else looks, so
/// this is where a license that was pasted or activated in a terminal is seen.
fn look(license: &impl License) -> bool {
    see(license);
    from_account(license)
}

/// Whether Pro waits for the person: they gave up this computer's place (here, in a terminal or in the account portal), or
/// the last activation did not work, and each one can take a place.
fn held(license: &impl License) -> bool {
    let seen = seen(license);
    hold_file(license).is_some_and(|p| p.exists())
        || match license.activation() {
            None => seen.is_some(),
            Some(now) => {
                license.removed()
                    && !seen.is_some_and(|s| {
                        s["activation_id"] == now.as_str() && s["overruled"] == true
                    })
            }
        }
}

/// The person asks for Pro here, which overrules what they or a failure did before.
fn overrule(license: &impl License) {
    release(license);
    match license.activation() {
        Some(now) if license.removed() => write_seen(license, &now, true),
        Some(_) => {}
        None => {
            forget(license);
            if let Some(path) = seen_file(license) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

enum Answer {
    Pro(Key),
    None,
    Ended(Found),
}

/// Only the account's own `{ pro: false }` is a no.
fn read_answer(status: u16, body: &[u8]) -> Answer {
    let said: Option<Value> = (status == 200)
        .then(|| serde_json::from_slice(body).ok())
        .flatten();
    let Some(said) = said else {
        return Answer::Ended(Found::Unchecked);
    };
    match (said["pro"].as_bool(), said["key"].as_str()) {
        (Some(false), _) => Answer::None,
        (Some(true), Some(k)) if cli::license_key_ok(k) => Answer::Pro(Key(k.to_string())),
        _ => Answer::Ended(Found::Unchecked),
    }
}

/// Asks the account. `stop` changes when the person does something else about their license.
async fn ask(account: &SignIn<'_>, stop: &mut watch::Receiver<u64>, path: &str) -> Answer {
    let connect = account.account();
    let ended = || {
        Answer::Ended(if !account.is_over() && connect.status().linked {
            Found::Unchecked
        } else {
            Found::SignedOut
        })
    };
    // Renewing the sign-in is never broken off: the renewed one would be lost.
    let Ok(mut token) = account.access_token().await else {
        return ended();
    };
    for again in [false, true] {
        let request = connect
            .request(reqwest::Method::POST, path)
            .bearer_auth(&token)
            .timeout(ASK)
            .body("");
        let answered = async {
            let res = request.send().await.ok()?;
            let status = res.status().as_u16();
            let body = collect_capped(res.bytes_stream(), MAX_ANSWER).await.ok()?;
            Some((status, body))
        };
        let got = tokio::select! {
            biased;
            _ = stop.changed() => return Answer::Ended(Found::Stopped),
            got = answered => got,
        };
        match got {
            Some((401, _)) if !again => match account.refresh(&token).await {
                Ok(t) => token = t,
                Err(_) => return ended(),
            },
            Some((status, body)) => return read_answer(status, &body),
            None => break,
        }
    }
    Answer::Ended(Found::Unchecked)
}

pub struct ProState {
    turn: Mutex<()>,
    /// Counts the person's own steps: signing out, pasting a key, deactivating.
    steps: watch::Sender<u64>,
}

impl Default for ProState {
    fn default() -> Self {
        Self {
            turn: Mutex::new(()),
            steps: watch::Sender::new(0),
        }
    }
}

impl ProState {
    /// A turn for one of the person's own steps. A question to the account that is still open ends first.
    async fn own_step(&self) -> MutexGuard<'_, ()> {
        self.steps.send_modify(|n| *n += 1);
        self.turn.lock().await
    }

    /// Turns Pro on with the account's license, unless one that works is here already. The person asked for it.
    async fn turn_on(&self, connect: &ConnectState, license: &impl License) -> Found {
        self.find(connect, license, false).await
    }

    /// The same at a start of the app, unless Pro waits for the person (`held`).
    async fn turn_on_at_start(&self, connect: &ConnectState, license: &impl License) -> Found {
        self.find(connect, license, true).await
    }

    async fn find(&self, connect: &ConnectState, license: &impl License, at_start: bool) -> Found {
        // Before the wait for a turn: a sign-out while waiting counts, and so does someone else who signs in.
        let mut stop = self.steps.subscribe();
        let account = connect.sign_in();
        let stopped = |s: &watch::Receiver<u64>| s.has_changed().unwrap_or(true);
        let _turn = self.turn.lock().await;
        if stopped(&stop) {
            return Found::Stopped;
        }
        if account.is_over() || !connect.status().linked {
            return Found::SignedOut;
        }
        // Settles a note that a closed app left open.
        if let Some(now) = license.activation().filter(|_| from_account(license)) {
            note(license, &now);
        }
        see(license);
        if !at_start {
            overrule(license);
        }
        match license.works().await {
            Some(true) => {
                release(license);
                return Found::Already;
            }
            // The check itself may be what found out about a removal in the portal.
            Some(false) if !at_start => overrule(license),
            Some(false) => {}
            None => return Found::Unchecked,
        }
        if stopped(&stop) {
            return Found::Stopped;
        }
        if account.is_over() {
            return Found::SignedOut;
        }
        if at_start && held(license) {
            return Found::Waits;
        }
        let path = if at_start { PATH_AT_START } else { PATH };
        let answer = ask(&account, &mut stop, path).await;
        // `ask` has already seen the step that ended it, so `stop` alone no longer tells.
        if stopped(&stop) || matches!(answer, Answer::Ended(Found::Stopped)) {
            return Found::Stopped;
        }
        // Also a "no" is only for the person who asked. The window asks again for whoever is signed in now.
        if account.is_over() {
            return Found::SignedOut;
        }
        let key = match answer {
            Answer::Pro(key) => key,
            Answer::None => return Found::None,
            Answer::Ended(why) => return why,
        };
        let before = license.activation();
        // The engine cannot tell a key that is gone from a license service it did not reach, and calls both ended after a
        // while. A license that answers by now is not replaced.
        if before.is_some() {
            match license.works().await {
                Some(true) => return Found::Already,
                Some(false) => {}
                None => return Found::Unchecked,
            }
        }
        if stopped(&stop) {
            return Found::Stopped;
        }
        // The key is of the person who asked, and Pro here would be taken for that of whoever is signed in now.
        if account.is_over() {
            return Found::SignedOut;
        }
        let was_accounts = from_account(license);
        // Before the activation, so that it also holds when the app is closed during it.
        if !hold(license) && at_start {
            return Found::Failed;
        }
        note_begun(license, before.as_deref(), was_accounts);
        let out = license.activate(&key).await;
        // Whatever the engine answered: a license it stored is here, and holds a place.
        match license.activation() {
            Some(now) if before.as_ref() != Some(&now) => note(license, &now),
            // The same activation, only checked again: whoever put it here still did.
            Some(now) if was_accounts => note(license, &now),
            _ => forget(license),
        }
        see(license);
        // A refusal took no place, and one may be free at the next start.
        if matches!(&out, Ok(o) if o.code != 0 && o.stderr.contains(FULL_CODE)) {
            release(license);
            return Found::Full;
        }
        match (license.works().await, out) {
            (Some(true), _) => {}
            (None, Ok(o)) if o.code == 0 => {}
            _ => return Found::Failed,
        }
        release(license);
        Found::On
    }

    /// Signs out, and turns off Pro when it came from the account.
    async fn sign_out(
        &self,
        connect: &ConnectState,
        license: &impl License,
    ) -> Result<SignedOut, String> {
        let _turn = self.own_step().await;
        // First: a sign-out that fails changes nothing about Pro.
        let status = connect.unlink().await?;
        if !from_account(license) {
            return Ok(SignedOut { status, pro: None });
        }
        let out = license.deactivate().await;
        let pro = if license.activation().is_some() {
            Left::StillOn
        } else {
            forget(license);
            match out {
                Ok(o) if o.code == 0 => Left::Off,
                _ => Left::OffHereOnly,
            }
        };
        Ok(SignedOut {
            status,
            pro: Some(pro),
        })
    }

    /// Activates a key the person pasted. From here on Pro is theirs, whether or not they sign out.
    async fn paste<F>(&self, license: &impl License, activate: F) -> Result<CliOutput, String>
    where
        F: Future<Output = Result<CliOutput, String>>,
    {
        let _turn = self.own_step().await;
        // Settles a note that was left open, so that it does not claim what is pasted now.
        match license.activation() {
            Some(now) if from_account(license) => note(license, &now),
            _ => forget(license),
        }
        let out = activate.await;
        see(license);
        let out = out?;
        if out.code == 0 {
            forget(license);
            release(license);
        }
        Ok(out)
    }

    async fn deactivate(&self, license: &impl License) -> Result<CliOutput, String> {
        let _turn = self.own_step().await;
        // Before it goes, so that it is missed also when the app does not hear how this ended.
        see(license);
        let out = license.deactivate().await?;
        if license.activation().is_none() {
            forget(license);
            hold(license);
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

/// Asks the person's account for their Pro license and activates it here. `at_start`: the app asks, not the person.
#[tauri::command]
pub async fn pro_turn_on(
    app: AppHandle,
    state: State<'_, ProState>,
    connect: State<'_, ConnectState>,
    at_start: bool,
) -> Result<Found, AppError> {
    let license = Engine(&app);
    Ok(if at_start {
        state.turn_on_at_start(&connect, &license).await
    } else {
        state.turn_on(&connect, &license).await
    })
}

/// Whether Pro on this computer came with the sign-in, so that signing out turns it off.
#[tauri::command]
pub fn pro_from_account(app: AppHandle) -> bool {
    look(&Engine(&app))
}

#[tauri::command]
pub async fn connect_unlink(
    app: AppHandle,
    state: State<'_, ProState>,
    connect: State<'_, ConnectState>,
) -> Result<SignedOut, AppError> {
    // At once: signing out waits for the servers.
    connect.end_work();
    let done = state.sign_out(&connect, &Engine(&app)).await;
    done.map_err(AppError::from)
}

#[tauri::command]
pub async fn activate(
    app: AppHandle,
    state: State<'_, ProState>,
    key: String,
) -> Result<CliOutput, AppError> {
    let key = key.trim().to_string();
    if !cli::license_key_ok(&key) {
        return Err("That does not look like a license key.".into());
    }
    state
        .paste(&Engine(&app), cli::activate_pasted(&app, &key))
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn deactivate(app: AppHandle, state: State<'_, ProState>) -> Result<CliOutput, AppError> {
    state
        .deactivate(&Engine(&app))
        .await
        .map_err(AppError::from)
}

#[cfg(test)]
mod tests;
