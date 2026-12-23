//! Remote control: the person's AI app edits photos on this computer through Editmamei Connect.
//!
//! - It is off at every launch, and on only while the person has it on in this window. Nothing listens: this side opens
//!   one connection out, to the relay (`link`).
//! - Every call carries a grant Connect signed for this computer, once (`jws::check_grant`); the relay cannot make one.
//!   Then this computer's own list decides (`policy::decide`): which verbs, and only the folders the person shared.
//! - Calls run one at a time in an engine of their own, held to PhotoCraft (`engine`).
//! - The computer's private key is made here and kept in the system keychain.

mod activity;
mod documents;
mod engine;
mod jws;
mod link;
mod policy;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Url};
use tokio::sync::{mpsc, watch};

use crate::connect::{ConnectState, Endpoints, KeyringStore, open_sign_in};
use crate::error::AppError;
use crate::files::{check_folder_at, local_path, windows_system_roots};
use crate::util::now_secs;
use activity::{Activity, Entry, Outcome};
use documents::Open;
use engine::{CallEnd, Engine, ROOTS_SEPARATOR};
use jws::{DeviceKey, Grant, Jwk, Used};
use link::{End, Event};
use policy::{Allow, Decision, Shared};

/// The Connect this build signs in to. Only a build with the feature has one.
#[cfg(feature = "remote")]
const CONNECT: Option<&str> = Some(env!("EDITMAMEI_REMOTE_CONNECT"));
#[cfg(not(feature = "remote"))]
const CONNECT: Option<&str> = None;

const DEVICES_PATH: &str = "/desktop/devices";
const LEAVE_PATH: &str = "/desktop/devices/leave";
const CONFIG_FILE: &str = "remote.json";
const ACTIVITY_FILE: &str = "remote-activity.json";
const STATUS_EVENT: &str = "remote://status";
/// Calls that may wait while one runs.
const MAX_WAITING: usize = 5;
const MAX_FOLDERS: usize = 20;
/// How long asking the engine what is open may take.
const ASK: Duration = Duration::from_secs(10);
/// How long the calls have to end once remote control does.
const ENDING: Duration = Duration::from_secs(22);
/// How long keeping the open photos may take, for all of them.
const KEEPING: Duration = Duration::from_secs(60);
/// How often in a row the relay may say it does not know this computer before that is believed: a clock is often wrong
/// for a moment after a sleep.
const UNKNOWN_TRIES: u32 = 6;

// ---------------------------------------------------------------------------------------------
// What is kept
// ---------------------------------------------------------------------------------------------

/// The person's choices. Not secret: a file in the app's settings folder.
#[derive(Serialize, Deserialize, Default, Clone)]
struct Choices {
    #[serde(default)]
    folders: Vec<PathBuf>,
    #[serde(default)]
    output: Option<PathBuf>,
    #[serde(default)]
    allow: Allow,
}

/// This computer's place in the person's account, in the system keychain. No `Debug`: it holds the private key.
#[derive(Serialize, Deserialize, Clone)]
struct Identity {
    device_id: String,
    user: String,
    issuer: String,
    relay: String,
    grant_keys: Vec<Jwk>,
    key: String,
}

fn account(origin: &str) -> String {
    format!("editmamei-remote@{origin}")
}

/// What Connect answered when this computer was added, held to what this build may talk to.
fn identity_from(v: &Value, origin: &str, key: &DeviceKey) -> Option<Identity> {
    let text = |k: &str| {
        v[k].as_str()
            .filter(|s| !s.is_empty() && s.len() <= 300)
            .map(str::to_string)
    };
    let id = Identity {
        device_id: text("device_id")?,
        user: text("user")?,
        issuer: text("issuer")?,
        relay: text("relay")?,
        grant_keys: serde_json::from_value(v["grant_keys"].clone()).ok()?,
        key: key.to_text(),
    };
    let relay: Url = id.relay.parse().ok()?;
    let ok = id.issuer == origin
        && relay.scheme() == "wss"
        && relay.username().is_empty()
        && relay.password().is_none()
        && !id.grant_keys.is_empty()
        && id.grant_keys.iter().all(|k| k.kid.is_some());
    ok.then_some(id)
}

/// The relay's own name, as a proof to it is addressed.
fn relay_name(relay: &Url) -> String {
    let host = relay.host_str().unwrap_or("");
    match relay.port() {
        Some(p) => format!("https://{host}:{p}"),
        None => format!("https://{host}"),
    }
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "My computer".into())
        .chars()
        .take(60)
        .collect()
}

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "snake_case")]
enum Phase {
    #[default]
    Off,
    /// Waiting for the person to finish in their browser.
    SignIn,
    Starting,
    On,
    /// No connection now; it tries again by itself.
    Waiting,
    /// Nothing more comes in. The open photos are being kept.
    Stopping,
}

#[derive(Serialize, Clone)]
struct Current {
    app: String,
    verb: String,
    about: String,
    since: u64,
}

#[derive(Default)]
struct Now {
    phase: Phase,
    message: Option<String>,
    /// What became of the photos that were open when it was last turned off.
    kept: Option<String>,
    current: Option<Current>,
    activity: Activity,
    /// Turns it off.
    quit: Option<watch::Sender<bool>>,
    /// Stops the call that is running.
    stop: Option<Arc<watch::Sender<bool>>>,
    engine: Option<Arc<Engine>>,
}

pub struct RemoteState {
    /// None in a build without the feature: then nothing here does anything.
    connect: Option<ConnectState>,
    now: Mutex<Now>,
    /// Grants already taken, for as long as the app runs: turning it off and on does not make one good again.
    used: Mutex<Used>,
    /// One of turn on, turn off and forget at a time.
    turn: tokio::sync::Mutex<()>,
}

impl Default for RemoteState {
    fn default() -> Self {
        let connect = CONNECT.map(|base| {
            let endpoints = Endpoints::new(base).expect("the remote address is valid");
            let store = Arc::new(KeyringStore::for_endpoints(&endpoints));
            ConnectState::new(endpoints, store)
        });
        Self {
            connect,
            now: Mutex::default(),
            used: Mutex::default(),
            turn: tokio::sync::Mutex::new(()),
        }
    }
}

impl RemoteState {
    fn connect(&self) -> Result<&ConnectState, String> {
        self.connect
            .as_ref()
            .ok_or_else(|| "Remote control is not in this version.".to_string())
    }

    fn identity(&self) -> Result<Option<Identity>, String> {
        let origin = self.connect()?.origin();
        match crate::keystore::store().read(&account(&origin)) {
            Ok(Some(t)) => Ok(serde_json::from_str::<Identity>(&t)
                .ok()
                .filter(|i| i.issuer == origin)),
            Ok(None) => Ok(None),
            Err(_) => Err("The system keychain could not be read.".into()),
        }
    }

    fn forget_identity(&self) -> Result<(), String> {
        crate::keystore::store()
            .delete(&account(&self.connect()?.origin()))
            .map_err(|_| {
                "This computer's key could not be removed from the system keychain.".into()
            })
    }

    fn is_off(&self) -> bool {
        self.now.lock().unwrap().phase == Phase::Off
    }
}

#[derive(Serialize, Clone)]
pub struct Status {
    available: bool,
    phase: Phase,
    message: Option<String>,
    kept: Option<String>,
    computer: String,
    /// This computer has been added to an account.
    linked: bool,
    folders: Vec<PathBuf>,
    output: Option<PathBuf>,
    allow: Allow,
    current: Option<Current>,
    /// Newest first.
    activity: Vec<Entry>,
}

fn status(app: &AppHandle) -> Status {
    let state = app.state::<RemoteState>();
    let choices = if state.connect.is_some() {
        read_choices(app)
    } else {
        Choices::default()
    };
    let linked = matches!(state.identity(), Ok(Some(_)));
    let mut now = state.now.lock().unwrap();
    if state.connect.is_some()
        && let Some(f) = activity_path(app)
    {
        now.activity.read(&f);
    }
    Status {
        available: state.connect.is_some(),
        phase: now.phase,
        message: now.message.clone(),
        kept: now.kept.clone(),
        computer: computer_name(),
        linked,
        folders: choices.folders,
        output: choices.output,
        allow: choices.allow,
        current: now.current.clone(),
        activity: now.activity.list(),
    }
}

/// Changes what is happening now, and tells the window.
fn update(app: &AppHandle, f: impl FnOnce(&mut Now)) {
    f(&mut app.state::<RemoteState>().now.lock().unwrap());
    let _ = app.emit_to("main", STATUS_EVENT, status(app));
}

fn show(app: &AppHandle, phase: Phase, message: Option<&str>) {
    update(app, |n| {
        n.phase = phase;
        n.message = message.map(str::to_string);
    });
}

fn choices_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join(CONFIG_FILE))
        .map_err(|_| "The app's settings folder is unknown.".into())
}

/// Beside what the app keeps for this computer alone, so it does not travel with a roaming profile.
fn activity_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join(ACTIVITY_FILE))
}

/// The edit that was running has ended: it goes on the person's list.
fn ended(app: &AppHandle, n: &mut Now, outcome: Outcome, ms: Option<u64>) {
    n.stop = None;
    let (Some(c), Some(file)) = (n.current.take(), activity_path(app)) else {
        return;
    };
    let entry = Entry {
        at: c.since,
        app: c.app,
        verb: c.verb,
        about: c.about,
        outcome,
        ms: ms.unwrap_or_else(|| now_secs().saturating_sub(c.since) * 1000),
    };
    n.activity.add(&file, entry);
}

fn read_choices(app: &AppHandle) -> Choices {
    choices_path(app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn write_choices(app: &AppHandle, c: &Choices) -> Result<(), String> {
    const NO: &str = "That choice could not be saved.";
    let path = choices_path(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| NO)?;
    }
    let text = serde_json::to_vec_pretty(c).map_err(|_| NO)?;
    let part = path.with_extension("json.part");
    std::fs::write(&part, text).map_err(|_| NO)?;
    std::fs::rename(&part, &path).map_err(|_| NO)?;
    Ok(())
}

/// A folder the person may share: a real one, not a whole drive and not the system's, as its own real path.
fn sharable(raw: &Path) -> Result<PathBuf, String> {
    let raw = raw.to_string_lossy();
    // The engine takes its folders as one list.
    if raw.contains(ROOTS_SEPARATOR) {
        return Err(format!(
            "A folder with \"{ROOTS_SEPARATOR}\" in its path cannot be shared."
        ));
    }
    check_folder_at(&raw, &windows_system_roots())?;
    local_path(&raw)
}

/// The shared folders as they are now: a folder that has since become a link to elsewhere is caught here.
fn shared_now(c: &Choices) -> Result<Shared, String> {
    if c.folders.is_empty() {
        return Err("Choose at least one folder to share.".into());
    }
    let output = c
        .output
        .as_ref()
        .ok_or("Choose the folder where finished photos are saved.")?;
    let same = |p: &PathBuf| -> Result<PathBuf, String> {
        match sharable(p) {
            Ok(real) if real == *p => Ok(real),
            _ => Err(format!(
                "\"{}\" is not there any more, or has changed. Remove it and choose it again.",
                p.file_name().unwrap_or(p.as_os_str()).to_string_lossy()
            )),
        }
    };
    Ok(Shared {
        folders: c.folders.iter().map(same).collect::<Result<_, _>>()?,
        output: same(output)?,
        allow: c.allow,
    })
}

// ---------------------------------------------------------------------------------------------
// Adding this computer to the account
// ---------------------------------------------------------------------------------------------

async fn add_computer(connect: &ConnectState) -> Result<Identity, String> {
    let token = connect.one_time_token(DEVICES_PATH, open_sign_in).await?;
    let key = DeviceKey::generate()?;
    let origin = connect.origin();
    let ath = {
        use base64::Engine as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes()))
    };
    let proof = key.sign(jws::ENROLL, &origin, json!({ "ath": ath }), now_secs())?;
    let body = json!({ "jwk": key.jwk(), "name": computer_name(), "proof": proof });
    let (status, answer) = connect.post_json(DEVICES_PATH, Some(&token), &body).await?;
    match status {
        200 => {}
        403 => return Err(
            "Your Editmamei plan does not include remote control. Your account shows your plan."
                .into(),
        ),
        _ if answer["error"] == "bad_proof" => {
            return Err("Connect did not accept this computer. Check that its clock is right, then try again.".into());
        }
        _ => return Err("Editmamei Connect did not add this computer. Try again.".into()),
    }
    let id = identity_from(&answer, &origin, &key)
        .ok_or("Editmamei Connect did not answer as expected.")?;
    let text = serde_json::to_string(&id).map_err(|_| "Could not save this computer's key.")?;
    crate::keystore::store()
        .write(&account(&origin), &text)
        .map_err(|_| "This computer's key could not be saved to the system keychain.")?;
    Ok(id)
}

// ---------------------------------------------------------------------------------------------
// While it is on
// ---------------------------------------------------------------------------------------------

struct Call {
    id: String,
    grant: Grant,
    /// The connection it came on. Its answer goes on no other.
    on: u64,
    stop: Arc<watch::Sender<bool>>,
}

struct Session {
    app: AppHandle,
    id: Identity,
    shared: Shared,
    /// The photos that are open, as AI apps know them.
    photos: Mutex<Open>,
    /// Those of them that are in a layered file as they are now.
    in_file: Mutex<HashSet<u32>>,
    /// Which connection is open; 0 is none.
    open: AtomicU64,
    out: mpsc::Sender<String>,
    calls: Mutex<HashMap<String, Arc<watch::Sender<bool>>>>,
    /// Turned off. The calls watch it themselves, so that none runs on while the line is still closing.
    quit: watch::Receiver<bool>,
}

fn error_text(id: &str, code: &str, message: &str) -> String {
    json!({ "t": "error", "id": id, "code": code, "message": message.chars().take(900).collect::<String>() })
        .to_string()
}

fn refusal(text: &str) -> Value {
    json!({ "isError": true, "content": [{ "type": "text", "text": text }] })
}

impl Session {
    /// A call has arrived: checked at once, while its grant is fresh, then queued.
    fn take(&self, id: String, grant: &str, queue: &mpsc::Sender<Call>) {
        let on = self.open.load(Ordering::SeqCst);
        let checked = jws::check_grant(
            grant,
            &self.id.grant_keys,
            &self.id.issuer,
            &self.id.device_id,
            &id,
            &mut self.app.state::<RemoteState>().used.lock().unwrap(),
            now_secs(),
        );
        let Some(grant) = checked else {
            self.say(
                on,
                error_text(
                    &id,
                    "bad_grant",
                    "This computer did not accept the request. Check that its clock is right.",
                ),
            );
            return;
        };
        let stop = Arc::new(watch::channel(false).0);
        self.calls.lock().unwrap().insert(id.clone(), stop.clone());
        let call = Call {
            id: id.clone(),
            grant,
            on,
            stop,
        };
        if queue.try_send(call).is_err() {
            self.calls.lock().unwrap().remove(&id);
            self.say(
                on,
                error_text(
                    &id,
                    "busy",
                    "The computer is busy with other edits. Wait for one to finish.",
                ),
            );
        }
    }

    fn cancel(&self, id: &str) {
        if let Some(stop) = self.calls.lock().unwrap().get(id) {
            stop.send_replace(true);
        }
    }

    /// The connection is gone, and with it everyone who asked: what has not started does not start. The edit that is
    /// running finishes.
    fn drop_waiting(&self, running: Option<&str>) {
        for (id, stop) in self.calls.lock().unwrap().iter() {
            if Some(id.as_str()) != running {
                stop.send_replace(true);
            }
        }
    }

    fn say(&self, on: u64, text: String) {
        if on != 0 && self.open.load(Ordering::SeqCst) == on {
            // Full only if the line is stuck, and then it is about to end.
            let _ = self.out.try_send(text);
        }
    }

    async fn engine(&self) -> Result<Arc<Engine>, String> {
        const OFF: &str = "Remote control was turned off.";
        if *self.quit.borrow() {
            return Err(OFF.into());
        }
        let state = self.app.state::<RemoteState>();
        let have = state.now.lock().unwrap().engine.clone();
        if let Some(e) = have.filter(|e| e.alive()) {
            return Ok(e);
        }
        self.photos.lock().unwrap().clear();
        let e = start_engine(&self.app, &self.shared).await?;
        if *self.quit.borrow() {
            e.stop();
            return Err(OFF.into());
        }
        state.now.lock().unwrap().engine = Some(e.clone());
        Ok(e)
    }

    /// Runs one call: what to answer, what it was about, and how it went.
    async fn run(&self, call: &Call) -> (String, Outcome) {
        let (verb, args) = (call.grant.verb.clone(), call.grant.args.clone());
        let shared = self.shared.clone();
        let decided = tokio::task::spawn_blocking(move || policy::decide(&verb, &args, &shared))
            .await
            .unwrap_or_else(|_| Err("That could not be checked.".into()));
        let result = |r: &Value| json!({ "t": "result", "id": call.id, "result": r }).to_string();
        let (verb, args, about) = match decided {
            Err(why) => return (result(&refusal(&why)), Outcome::Refused),
            Ok(Decision::Answer(v)) => return (result(&v), Outcome::Done),
            Ok(Decision::Run { verb, args, about }) => (verb, args, about),
        };
        update(&self.app, |n| {
            if let Some(c) = &mut n.current {
                c.about = about;
            }
        });
        let mut quit = self.quit.clone();
        let engine = tokio::select! {
            e = self.engine() => e,
            _ = link::asked(&mut quit) => Err("Remote control was turned off.".into()),
        };
        let engine = match engine {
            Ok(e) => e,
            Err(why) => return (error_text(&call.id, "engine", &why), Outcome::Failed),
        };
        let mut args = args;
        let mut place = None;
        if policy::names_a_photo(&verb) {
            match self.photos.lock().unwrap().aim(&mut args) {
                Ok(p) => place = p,
                Err(why) => return (result(&refusal(&why)), Outcome::Failed),
            }
        }
        let layered = args
            .get("file_path")
            .and_then(Value::as_str)
            .is_some_and(|f| f.to_ascii_lowercase().ends_with(".psd"));
        let (mut stop, mut quit) = (call.stop.subscribe(), self.quit.clone());
        // Held by the call itself, so it cannot end without being told.
        let stopped = async move {
            let _ = stop.wait_for(|s| *s).await;
        };
        let off = async move { link::asked(&mut quit).await };
        let end = engine.call(&verb, args, call.grant.ms, stopped, off).await;
        let saved = layered
            && verb == "export_photo"
            && matches!(&end, CallEnd::Done(r) if r["isError"] != true);
        let names = self.settle(&engine, &verb, place, saved).await;
        match end {
            CallEnd::Done(mut r) => {
                documents::rename(&mut r, &names);
                if !self.shared.allow.preview {
                    policy::words_only(&mut r);
                }
                let failed = r["isError"] == true;
                let text = result(&r);
                if text.len() > link::MAX_OUT {
                    let why = "The answer is too large to send. Ask for a smaller preview.";
                    return (error_text(&call.id, "failed", why), Outcome::Failed);
                }
                (
                    text,
                    if failed {
                        Outcome::Failed
                    } else {
                        Outcome::Done
                    },
                )
            }
            CallEnd::Failed(why) => (error_text(&call.id, "failed", &why), Outcome::Failed),
            CallEnd::Stopped { kept } => {
                let why = if kept {
                    "The step that was running may have been done; the photo is still open."
                } else {
                    "The photos that were open for it are closed, without saving."
                };
                (error_text(&call.id, "canceled", why), Outcome::Stopped)
            }
        }
    }

    /// Finds out what is open after a call, and gives the numbers to read its result with.
    async fn settle(
        &self,
        engine: &Engine,
        verb: &str,
        place: Option<usize>,
        saved: bool,
    ) -> Vec<u32> {
        let before = self.photos.lock().unwrap().names();
        let this = place.and_then(|p| before.get(p));
        if saved {
            self.in_file.lock().unwrap().extend(this);
        }
        if !policy::edits(verb) && !["open_photo", "close_photo"].contains(&verb) {
            return before;
        }
        if let Some(id) = this {
            self.in_file.lock().unwrap().remove(id);
        }
        if !engine.alive() {
            return before;
        }
        let Some(open) = engine.documents(ASK).await else {
            // Not knowing what is open, nothing more is done with it.
            engine.stop();
            return before;
        };
        let closed = place.filter(|_| verb == "close_photo" && open.len() < before.len());
        let mut photos = self.photos.lock().unwrap();
        photos.settle(open.len(), closed);
        if closed.is_some() {
            before
        } else {
            photos.names()
        }
    }

    /// Remote control is ending: every photo with work on it that is in no file yet is kept with its layers, in the folder
    /// for finished photos. What to tell the person.
    async fn keep_open_photos(&self, engine: &Engine) -> Option<String> {
        let until = Instant::now() + KEEPING;
        let left = || until.saturating_duration_since(Instant::now());
        let ids = self.photos.lock().unwrap().names();
        let (mut kept, mut lost) = (Vec::new(), 0);
        for (place, (document, name)) in engine.documents(ASK).await?.into_iter().enumerate() {
            let in_file = ids
                .get(place)
                .is_some_and(|id| self.in_file.lock().unwrap().contains(id));
            let seen = engine
                .own("inspect", json!({ "document": document }), left().min(ASK))
                .await;
            // Only opened, and nothing done since.
            let as_it_was = seen
                .as_ref()
                .and_then(|s| s["structuredContent"]["history"].as_array())
                .is_some_and(|h| h.len() <= 1);
            if in_file || as_it_was {
                continue;
            }
            let began = Instant::now();
            let file = policy::unfinished_file(&name, &self.shared.output)
                .filter(|_| self.shared.allow.save);
            let done = match &file {
                Some(f) => engine
                    .own(
                        "export_photo",
                        json!({ "file_path": f, "document": document }),
                        left(),
                    )
                    .await
                    .is_some(),
                None => false,
            };
            match file.as_ref().and_then(|f| f.file_name()).filter(|_| done) {
                Some(f) => {
                    let about = f.to_string_lossy().into_owned();
                    let entry = Entry {
                        at: now_secs(),
                        app: "Editmamei Desktop".into(),
                        verb: "export_photo".into(),
                        about: about.clone(),
                        outcome: Outcome::Done,
                        ms: began.elapsed().as_millis() as u64,
                    };
                    update(&self.app, |n| {
                        if let Some(file) = activity_path(&self.app) {
                            n.activity.add(&file, entry);
                        }
                    });
                    kept.push(about);
                }
                None => lost += 1,
            }
        }
        kept_text(&kept, lost, self.shared.allow.save)
    }

    /// The calls, one at a time and in order.
    async fn work(self: Arc<Self>, mut queue: mpsc::Receiver<Call>) {
        while let Some(call) = queue.recv().await {
            if !*call.stop.borrow() && !*self.quit.borrow() {
                let (since, began) = (now_secs(), Instant::now());
                update(&self.app, |n| {
                    n.current = Some(Current {
                        app: call.grant.app.clone(),
                        verb: call.grant.verb.clone(),
                        about: String::new(),
                        since,
                    });
                    n.stop = Some(call.stop.clone());
                });
                let (text, outcome) = tokio::select! {
                    r = self.run(&call) => r,
                    _ = stay_awake() => unreachable!("it has no end"),
                };
                update(&self.app, |n| {
                    ended(
                        &self.app,
                        n,
                        outcome,
                        Some(began.elapsed().as_millis() as u64),
                    );
                });
                self.say(call.on, text);
            } else {
                self.say(
                    call.on,
                    error_text(&call.id, "canceled", "Canceled before it started."),
                );
            }
            self.calls.lock().unwrap().remove(&call.id);
        }
    }
}

/// What became of the photos that were open.
fn kept_text(kept: &[String], lost: usize, may_save: bool) -> Option<String> {
    let mut say = Vec::new();
    match kept {
        [] => {}
        [one] => say.push(format!(
            "The photo that was open is kept with its layers, in your folder for finished photos: \"{one}\"."
        )),
        many => say.push(format!(
            "The {} photos that were open are kept with their layers, in your folder for finished photos. Their names end in \"(unfinished)\".",
            many.len()
        )),
    }
    let why = if may_save {
        "could not be kept"
    } else {
        "closed without being kept, because Save is switched off"
    };
    match lost {
        0 => {}
        1 => say.push(format!(
            "One open photo {}{why}.",
            if may_save { "" } else { "was " }
        )),
        n => say.push(format!(
            "{n} open photos {}{why}.",
            if may_save { "" } else { "were " }
        )),
    }
    (!say.is_empty()).then(|| say.join(" "))
}

/// For as long as an edit runs, the computer does not go to sleep by itself: the person at work is somewhere else, and
/// it would look idle. The screen may still turn off.
async fn stay_awake() {
    loop {
        #[cfg(windows)]
        {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn SetThreadExecutionState(flags: u32) -> u32;
            }
            const ES_SYSTEM_REQUIRED: u32 = 1;
            // SAFETY: it takes a number, and only starts the system's idle time over.
            unsafe { SetThreadExecutionState(ES_SYSTEM_REQUIRED) };
        }
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}

async fn start_engine(app: &AppHandle, shared: &Shared) -> Result<Arc<Engine>, String> {
    let launcher = crate::engine::find_launcher(app)?;
    Engine::start(&launcher, crate::engine::engine_env_for(app), shared).await
}

/// Keeps the line open until the person turns it off or the account no longer wants this computer. What to tell them.
async fn hold(
    session: Arc<Session>,
    key: DeviceKey,
    engine: String,
    mut out: mpsc::Receiver<String>,
    queue: mpsc::Sender<Call>,
    mut quit: watch::Receiver<bool>,
) -> Option<&'static str> {
    let app = session.app.clone();
    let Ok(relay) = session.id.relay.parse::<Url>() else {
        return Some(
            "The relay's address is not valid. Forget this computer, then turn it on again.",
        );
    };
    let name = relay_name(&relay);
    let hello = json!({ "t": "hello", "app": env!("CARGO_PKG_VERSION"), "engine": engine, "editors": ["photocraft"] });
    let (mut tries, mut line, mut unknown) = (0u32, 0u64, 0u32);
    loop {
        line += 1;
        let up_at: Mutex<Option<Instant>> = Mutex::new(None);
        let proof = || {
            key.sign(
                jws::CONNECT,
                &name,
                json!({ "iss": session.id.device_id }),
                now_secs(),
            )
        };
        let end = link::run(
            &relay,
            proof,
            hello.clone(),
            &mut out,
            &mut quit,
            |e| match e {
                Event::Up => {
                    *up_at.lock().unwrap() = Some(Instant::now());
                    session.open.store(line, Ordering::SeqCst);
                    show(&app, Phase::On, None);
                }
                Event::Execute { id, grant } => session.take(id, &grant, &queue),
                Event::Cancel { id } => session.cancel(&id),
            },
        )
        .await;
        session.open.store(0, Ordering::SeqCst);
        let state = app.state::<RemoteState>();
        let running = state.now.lock().unwrap().stop.clone();
        let running = session
            .calls
            .lock()
            .unwrap()
            .iter()
            .find(|(_, s)| running.as_ref().is_some_and(|r| Arc::ptr_eq(r, s)))
            .map(|(id, _)| id.clone());
        session.drop_waiting(running.as_deref());
        if up_at.lock().unwrap().is_some() {
            unknown = 0;
        }
        let say = match end {
            End::Asked => return None,
            End::Removed => {
                let _ = state.forget_identity();
                return Some("This computer was removed from your account.");
            }
            End::Replaced => {
                return Some("Remote control was turned on by another copy of this app.");
            }
            End::Unknown if unknown + 1 < UNKNOWN_TRIES => {
                unknown += 1;
                "The connection was not accepted. Trying again."
            }
            End::Unknown => {
                return Some(
                    "Your account does not know this computer. Check that its clock is right. If it is, forget this computer below, then turn it on again.",
                );
            }
            End::TooOld => {
                return Some(
                    "Remote control needs a newer Editmamei Desktop. Update the app, then turn it on again.",
                );
            }
            End::NoPlan => {
                return Some(
                    "Your Editmamei plan does not include remote control now. Your account shows your plan. Once it includes it, turn this on again.",
                );
            }
            End::Blocked => {
                tries = tries.max(6);
                "The relay is not letting this computer in for a while. It connects by itself later. If this goes on, update Editmamei Desktop."
            }
            End::Off => {
                tries = tries.max(6);
                "Remote control is switched off for everyone at the moment. It connects by itself when it is back."
            }
            End::Lost => {
                if up_at
                    .lock()
                    .unwrap()
                    .is_some_and(|t| t.elapsed() > Duration::from_secs(60))
                {
                    tries = 0;
                }
                "The connection was lost. Trying again."
            }
        };
        show(&app, Phase::Waiting, Some(say));
        tokio::select! {
            _ = tokio::time::sleep(link::wait_before(tries)) => {}
            _ = link::asked(&mut quit) => return None,
        }
        tries += 1;
    }
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

async fn off_thread<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| AppError::from("That could not be done. Try again."))
}

#[tauri::command]
pub async fn remote_status(app: AppHandle) -> Result<Status, AppError> {
    off_thread(move || status(&app)).await
}

/// Folders change only while it is off, so what is on screen is what is in force.
fn change(
    app: &AppHandle,
    f: impl FnOnce(&mut Choices) -> Result<(), String>,
) -> Result<Status, AppError> {
    let state = app.state::<RemoteState>();
    state.connect()?;
    if !state.is_off() {
        return Err("Turn off Remote control first.".into());
    }
    let mut c = read_choices(app);
    f(&mut c)?;
    write_choices(app, &c)?;
    Ok(status(app))
}

/// The system's folder picker. The window cannot name a folder itself: only the person can add one.
async fn pick_folder(
    window: tauri::WebviewWindow,
    title: &'static str,
) -> Result<Option<PathBuf>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    off_thread(move || {
        window
            .dialog()
            .file()
            .set_title(title)
            .set_parent(&window)
            .blocking_pick_folder()
            .and_then(|p| p.into_path().ok())
    })
    .await
}

#[tauri::command]
pub async fn remote_add_folder(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Status, AppError> {
    app.state::<RemoteState>().connect()?;
    let Some(p) = pick_folder(window, "Share a folder of photos").await? else {
        return remote_status(app).await;
    };
    off_thread(move || {
        change(&app, |c| {
            let real = sharable(&p)?;
            if c.folders.len() >= MAX_FOLDERS {
                return Err("That is as many folders as can be shared.".into());
            }
            if !c.folders.contains(&real) {
                c.folders.push(real);
            }
            Ok(())
        })
    })
    .await?
}

#[tauri::command]
pub async fn remote_choose_output(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Status, AppError> {
    app.state::<RemoteState>().connect()?;
    let Some(p) = pick_folder(window, "Where finished photos are saved").await? else {
        return remote_status(app).await;
    };
    off_thread(move || {
        change(&app, |c| {
            c.output = Some(sharable(&p)?);
            Ok(())
        })
    })
    .await?
}

#[tauri::command]
pub async fn remote_remove_folder(app: AppHandle, path: PathBuf) -> Result<Status, AppError> {
    off_thread(move || {
        change(&app, |c| {
            c.folders.retain(|f| *f != path);
            Ok(())
        })
    })
    .await?
}

/// What an AI app may do here: see previews, edit, save.
#[tauri::command]
pub async fn remote_set_allow(app: AppHandle, allow: Allow) -> Result<Status, AppError> {
    off_thread(move || {
        change(&app, |c| {
            c.allow = allow;
            Ok(())
        })
    })
    .await?
}

/// Signs in when this computer has not been added yet, starts the engine, then connects.
#[tauri::command]
pub async fn remote_turn_on(app: AppHandle) -> Result<Status, AppError> {
    let state = app.state::<RemoteState>();
    let connect = state.connect()?;
    let Ok(_turn) = state.turn.try_lock() else {
        return Err("Remote control is already starting or stopping.".into());
    };
    if !state.is_off() {
        return remote_status(app.clone()).await;
    }
    let choices = read_choices(&app);
    let shared = {
        let c = choices.clone();
        off_thread(move || shared_now(&c)).await??
    };
    let (quit_tx, quit) = watch::channel(false);
    update(&app, |n| {
        n.phase = Phase::Starting;
        n.message = None;
        n.kept = None;
        n.quit = Some(quit_tx);
    });
    let prepare = async {
        let id = match state.identity()? {
            Some(id) => id,
            None => {
                show(&app, Phase::SignIn, None);
                let id = add_computer(connect).await?;
                show(&app, Phase::Starting, None);
                id
            }
        };
        let key = DeviceKey::from_text(&id.key)?;
        let engine = start_engine(&app, &shared).await?;
        Ok::<_, String>((id, key, engine))
    };
    let mut stopped = quit.clone();
    let ready = tokio::select! {
        r = prepare => r.map_err(AppError::from),
        _ = link::asked(&mut stopped) => Err(AppError::cancelled()),
    };
    let (id, key, engine) = match ready {
        Ok(x) => x,
        Err(e) => {
            update(&app, |n| {
                n.phase = Phase::Off;
                n.message = None;
                n.quit = None;
            });
            return Err(e);
        }
    };
    let version = engine.version().to_string();
    update(&app, |n| n.engine = Some(engine));
    let (out_tx, out_rx) = mpsc::channel(32);
    let (queue_tx, queue_rx) = mpsc::channel(MAX_WAITING);
    let session = Arc::new(Session {
        app: app.clone(),
        id,
        shared,
        photos: Mutex::default(),
        in_file: Mutex::default(),
        open: AtomicU64::new(0),
        out: out_tx,
        calls: Mutex::default(),
        quit: quit.clone(),
    });
    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut worker = tokio::spawn(session.clone().work(queue_rx));
        let message = hold(session.clone(), key, version, out_rx, queue_tx, quit).await;
        show(&a, Phase::Stopping, None);
        // Nothing more comes in. What waits does not start; the step that is running may end by itself, so that the photo
        // can be kept.
        session.drop_waiting(None);
        if tokio::time::timeout(ENDING, &mut worker).await.is_err() {
            worker.abort();
            let _ = worker.await;
        }
        let engine = a.state::<RemoteState>().now.lock().unwrap().engine.clone();
        let kept = match engine.filter(|e| e.alive()) {
            Some(e) => session.keep_open_photos(&e).await,
            None => None,
        };
        update(&a, |n| {
            if let Some(e) = n.engine.take() {
                e.stop();
            }
            // The edit that was running ends with its engine.
            ended(&a, n, Outcome::Stopped, None);
            n.quit = None;
            n.phase = Phase::Off;
            n.message = message.map(str::to_string);
            n.kept = kept;
        });
    });
    remote_status(app.clone()).await
}

/// Turns it off and waits until it is: the edit that is running is stopped, and the open photos are kept.
async fn turn_off(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    if let Some(q) = &state.now.lock().unwrap().quit {
        q.send_replace(true);
    }
    let until = Instant::now() + ENDING + KEEPING;
    while Instant::now() < until {
        if state.is_off() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tauri::command]
pub async fn remote_turn_off(app: AppHandle) -> Result<Status, AppError> {
    turn_off(&app).await;
    remote_status(app).await
}

/// Stops the edit that is running, and leaves remote control on.
#[tauri::command]
pub async fn remote_cancel(app: AppHandle) -> Result<Status, AppError> {
    if let Some(s) = &app.state::<RemoteState>().now.lock().unwrap().stop {
        s.send_replace(true);
    }
    remote_status(app).await
}

/// Empties the list of what AI apps did here, on the disk too.
#[tauri::command]
pub async fn remote_clear_activity(app: AppHandle) -> Result<Status, AppError> {
    off_thread(move || {
        let state = app.state::<RemoteState>();
        state.connect()?;
        let file = activity_path(&app).ok_or("The app's folder is unknown.")?;
        state.now.lock().unwrap().activity.clear(&file)?;
        Ok(status(&app))
    })
    .await?
}

/// Takes this computer out of the account and deletes its key. The key goes even when Connect cannot be reached: without
/// it, nothing can connect as this computer.
#[tauri::command]
pub async fn remote_forget(app: AppHandle) -> Result<Status, AppError> {
    turn_off(&app).await;
    let state = app.state::<RemoteState>();
    let connect = state.connect()?;
    let _turn = state.turn.lock().await;
    if !state.is_off() {
        return Err("Remote control is still stopping. Try again in a moment.".into());
    }
    let mut told = true;
    if let Some(id) = state.identity()? {
        told = false;
        let proof = DeviceKey::from_text(&id.key).and_then(|k| {
            let who = json!({ "iss": id.device_id, "sub": id.user });
            k.sign(jws::LEAVE, &connect.origin(), who, now_secs())
        });
        if let Ok(proof) = proof {
            let body = json!({ "proof": proof });
            told = matches!(
                connect.post_json(LEAVE_PATH, None, &body).await,
                Ok((200, _))
            );
        }
        state.forget_identity()?;
    }
    let message = (!told).then_some("This computer's key is deleted. Editmamei Connect could not be told, so your account may still list it.");
    show(&app, Phase::Off, message);
    remote_status(app.clone()).await
}

/// The app is closing: the open photos are kept if that goes quickly, and nothing may be left editing.
pub fn on_exit(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    // First, so that a waiting call does not start another engine.
    if let Some(q) = &state.now.lock().unwrap().quit {
        q.send_replace(true);
    }
    let until = Instant::now() + Duration::from_secs(10);
    while !state.is_off() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    let engine = {
        let mut now = state.now.lock().unwrap();
        ended(app, &mut now, Outcome::Stopped, None);
        now.engine.take()
    };
    if let Some(e) = engine {
        e.stop_now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "https://connect.invalid";

    fn answer() -> Value {
        json!({
            "device_id": "d1", "user": "u1", "issuer": HOME, "relay": "wss://relay.invalid/v1/connect",
            "grant_keys": [{ "kty": "EC", "crv": "P-256", "x": "x", "y": "y", "kid": "k1" }],
        })
    }

    #[test]
    fn what_connect_answers_is_held_to_its_own_name_and_a_secure_relay() {
        let key = DeviceKey::generate().unwrap();
        let with = |k: &str, v: Value| {
            let mut a = answer();
            a[k] = v;
            identity_from(&a, HOME, &key).is_some()
        };
        assert!(identity_from(&answer(), HOME, &key).is_some());
        assert!(!with("issuer", json!("https://other.invalid")));
        assert!(!with("relay", json!("ws://relay.invalid/v1/connect")));
        assert!(!with("relay", json!("wss://user:pass@relay.invalid/")));
        assert!(!with("grant_keys", json!([])));
        assert!(!with(
            "grant_keys",
            json!([{ "kty": "EC", "crv": "P-256", "x": "x", "y": "y" }])
        ));
        assert!(!with("device_id", json!("")));
    }

    #[test]
    fn a_proof_to_the_relay_names_its_https_origin() {
        let name = |u: &str| relay_name(&u.parse().unwrap());
        assert_eq!(
            name("wss://relay.invalid/v1/connect"),
            "https://relay.invalid"
        );
        assert_eq!(
            name("wss://relay.invalid:8443/v1/connect"),
            "https://relay.invalid:8443"
        );
    }

    #[test]
    fn it_needs_folders_that_are_still_there() {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-choices-{}", std::process::id()));
        std::fs::create_dir_all(root.join("Photos")).unwrap();
        std::fs::create_dir_all(root.join("Out")).unwrap();
        let real = |d: &str| sharable(&root.join(d)).unwrap();
        let mut c = Choices::default();
        assert!(shared_now(&c).is_err());
        c.folders.push(real("Photos"));
        assert!(shared_now(&c).is_err());
        c.output = Some(real("Out"));
        assert_eq!(shared_now(&c).unwrap().folders.len(), 1);
        let two = format!("A{ROOTS_SEPARATOR}B");
        assert!(
            sharable(&root.join(two))
                .unwrap_err()
                .contains("cannot be shared")
        );
        c.folders.push(root.join("Gone"));
        assert!(shared_now(&c).unwrap_err().contains("Gone"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_person_hears_what_became_of_their_open_photos() {
        let one = ["a (unfinished).psd".to_string()];
        let two = [one[0].clone(), "b (unfinished).psd".to_string()];
        assert_eq!(kept_text(&[], 0, true), None);
        assert!(
            kept_text(&one, 0, true)
                .unwrap()
                .contains("\"a (unfinished).psd\"")
        );
        assert!(
            kept_text(&two, 0, true)
                .unwrap()
                .starts_with("The 2 photos")
        );
        let some = kept_text(&one, 1, true).unwrap();
        assert!(
            some.ends_with("One open photo could not be kept."),
            "{some}"
        );
        let none = kept_text(&[], 2, false).unwrap();
        assert_eq!(
            none,
            "2 open photos were closed without being kept, because Save is switched off."
        );
    }

    /// A release has no remote control: every command that would do something refuses.
    #[test]
    #[cfg(not(feature = "remote"))]
    fn it_is_not_in_a_release() {
        let s = RemoteState::default();
        assert!(s.connect().is_err());
        assert!(s.identity().is_err());
    }
}
