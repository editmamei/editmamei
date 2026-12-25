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

use serde::Serialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tokio::sync::{Mutex, MutexGuard, watch};

use crate::chats::write_atomic;
use crate::cli::{self, CliOutput};
use crate::connect::{ConnectState, Status};
use crate::error::AppError;
use crate::providers::collect_capped;

const PATH: &str = "/desktop/pro";
/// Longer than the account waits for the payment service.
const ASK: Duration = Duration::from_secs(60);
const MAX_ANSWER: usize = 64 * 1024;
/// The engine's own code for a license whose places are all taken (`PolarLicenseError` in src/license/polar-client.ts).
const FULL_CODE: &str = "seat_limit_reached";
const MARK_FILE: &str = "pro-from-account.json";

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
    /// Nobody is signed in (any more).
    SignedOut,
    /// The person signed out, pasted a key or deactivated in the meantime.
    Stopped,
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
    /// Where the activation that came from the account is noted.
    fn mark_file(&self) -> Option<PathBuf>;
}

struct Engine<'a>(&'a AppHandle);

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
        let home = self.0.path().home_dir().ok()?;
        id_in(&home.join(".editmamei").join("license.json"))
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

/// Whether the license on this computer is the one the account gave.
fn from_account(license: &impl License) -> bool {
    let Some(now) = license.activation() else {
        return false;
    };
    let noted: Option<Value> = license
        .mark_file()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok());
    noted.is_some_and(|n| {
        n["activation_id"].as_str() == Some(&now)
            || n["replaces"].as_str().is_some_and(|before| before != now)
    })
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
async fn ask(connect: &ConnectState, stop: &mut watch::Receiver<u64>) -> Answer {
    let ended = || {
        Answer::Ended(if connect.status().linked {
            Found::Unchecked
        } else {
            Found::SignedOut
        })
    };
    // Renewing the sign-in is never broken off: the renewed one would be lost.
    let Ok(mut token) = connect.access_token().await else {
        return ended();
    };
    for again in [false, true] {
        let request = connect
            .request(reqwest::Method::POST, PATH)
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
            Some((401, _)) if !again => match connect.refresh(Some(&token)).await {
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

    /// Turns Pro on with the account's license, unless one that works is here already.
    async fn turn_on(&self, connect: &ConnectState, license: &impl License) -> Found {
        // Before the wait for a turn: a sign-out while waiting counts.
        let mut stop = self.steps.subscribe();
        let stopped = |s: &watch::Receiver<u64>| s.has_changed().unwrap_or(true);
        let _turn = self.turn.lock().await;
        if stopped(&stop) {
            return Found::Stopped;
        }
        if !connect.status().linked {
            return Found::SignedOut;
        }
        // Settles a note that a closed app left open.
        if let Some(now) = license.activation().filter(|_| from_account(license)) {
            note(license, &now);
        }
        match license.works().await {
            Some(true) => return Found::Already,
            Some(false) => {}
            None => return Found::Unchecked,
        }
        if stopped(&stop) {
            return Found::Stopped;
        }
        let key = match ask(connect, &mut stop).await {
            Answer::Pro(key) => key,
            Answer::None => return Found::None,
            Answer::Ended(why) => return why,
        };
        if stopped(&stop) {
            return Found::Stopped;
        }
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
        let was_accounts = from_account(license);
        note_begun(license, before.as_deref(), was_accounts);
        let out = license.activate(&key).await;
        // Whatever the engine answered: a license it stored is here, and holds a place.
        match license.activation() {
            Some(now) if before.as_ref() != Some(&now) => note(license, &now),
            // The same activation, only checked again: whoever put it here still did.
            Some(now) if was_accounts => note(license, &now),
            _ => forget(license),
        }
        if matches!(&out, Ok(o) if o.code != 0 && o.stderr.contains(FULL_CODE)) {
            return Found::Full;
        }
        match (license.works().await, out) {
            (Some(true), _) => Found::On,
            (None, Ok(o)) if o.code == 0 => Found::On,
            _ => Found::Failed,
        }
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
        let out = activate.await?;
        if out.code == 0 {
            forget(license);
        }
        Ok(out)
    }

    async fn deactivate(&self, license: &impl License) -> Result<CliOutput, String> {
        let _turn = self.own_step().await;
        let out = license.deactivate().await?;
        if license.activation().is_none() {
            forget(license);
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

/// Asks the person's account for their Pro license and activates it here.
#[tauri::command]
pub async fn pro_turn_on(
    app: AppHandle,
    state: State<'_, ProState>,
    connect: State<'_, ConnectState>,
) -> Result<Found, AppError> {
    Ok(state.turn_on(&connect, &Engine(&app)).await)
}

/// Whether Pro on this computer came with the sign-in, so that signing out turns it off.
#[tauri::command]
pub fn pro_from_account(app: AppHandle) -> bool {
    from_account(&Engine(&app))
}

#[tauri::command]
pub async fn connect_unlink(
    app: AppHandle,
    state: State<'_, ProState>,
    connect: State<'_, ConnectState>,
) -> Result<SignedOut, AppError> {
    state
        .sign_out(&connect, &Engine(&app))
        .await
        .map_err(AppError::from)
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
