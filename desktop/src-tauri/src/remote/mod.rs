//! Remote control: the person's AI app edits photos on this computer through Editmamei Connect.
//!
//! - It is off until the person turns it on, and off again at the next launch, unless they chose to have it start
//!   with the computer (`at_login`) or an update was the reason for that launch (`by_itself`). While it is on the app
//!   goes on with its window closed (`background`, `awake`).
//!   Nothing listens: this side opens one connection out, to the relay (`link`).
//! - Every call carries a grant Connect signed for this computer, once (`jws::check_grant`); the relay cannot make one.
//!   Then this computer's own list decides (`policy::decide`): which verbs, and only the folders the person shared.
//! - Calls run one at a time in an engine of their own, held to the editor the person chose (`engine`).
//! - The computer's private key is made here and kept in the system keychain.

mod activity;
mod at_login;
mod awake;
#[cfg(feature = "remote")]
mod background;
mod by_itself;
mod documents;
mod engine;
#[cfg_attr(not(all(windows, feature = "remote")), path = "folder/none.rs")]
mod folder;
mod hash;
mod jws;
pub mod library;
mod link;
mod photos;
mod place;
mod policy;
mod session;
mod stored;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Url};
use tokio::sync::{mpsc, watch};

use crate::connect::{ConnectState, Endpoints, KeyringStore, open_sign_in};
use crate::error::AppError;
use crate::files::{check_folder_at, local_path, private_dir, windows_system_roots};
use crate::util::now_secs;
use activity::{Activity, Entry, Outcome};
use awake::stay_awake;
use by_itself::{ByItself, WasOn};
use documents::Ours;
use engine::{Engine, ROOTS_SEPARATOR};
use jws::{DeviceKey, Grant, Jwk, Used};
use link::{End, Event};
use photos::{Me, Origins};
use place::{Role, Standing};
use policy::{Allow, EditorApp, Shared};
use session::{Call, ENDING, Editor, Host, KEEPING, Photos, Session};

/// Whether this has the extension of a photo that an account may have.
pub(crate) fn is_photo(at: &Path) -> bool {
    let ext = at.extension().map(|e| e.to_string_lossy().to_lowercase());
    ext.is_some_and(|e| policy::is_photo(&e))
}

/// The Connect this build signs in to. Only a build with the feature has one.
#[cfg(feature = "remote")]
const CONNECT: Option<&str> = Some(env!("EDITMAMEI_REMOTE_CONNECT"));
#[cfg(not(feature = "remote"))]
const CONNECT: Option<&str> = None;

const DEVICES_PATH: &str = "/desktop/devices";
const LEAVE_PATH: &str = "/desktop/devices/leave";
const CONFIG_FILE: &str = "remote.json";
const ACTIVITY_FILE: &str = "remote-activity.json";
const USED_FILE: &str = "remote-used.json";
const ORIGINS_FILE: &str = "remote-photos.json";
/// The version of the app that ran last.
const VERSION_FILE: &str = "last-version.txt";
/// Here only from the moment an update is installed until the app is back.
const WAS_ON_FILE: &str = "remote-was-on.json";
const STATUS_EVENT: &str = "remote://status";
/// Who did what the app itself did, on the person's list. The window knows it by this name.
const OWN_NAME: &str = "Editmamei Desktop";
/// Calls that may wait while one runs.
const MAX_WAITING: usize = 5;
const MAX_FOLDERS: usize = 20;
/// Where the engine can tell one run of Photoshop from the next, and with that whose the open photos are.
const HAS_PHOTOSHOP: bool = cfg!(any(windows, target_os = "macos"));
/// How long the app may take to close while photos are being kept.
const EXIT: Duration = Duration::from_secs(20);
/// How often it tries to turn itself on after the system started the app, and how long it waits in between: a folder on
/// another drive may not be there yet.
const START_TRIES: u32 = 5;
const START_AGAIN: Duration = Duration::from_secs(30);
/// How often in a row the relay may say it does not know this computer before that is believed: a clock is often wrong
/// for a moment after a sleep.
const UNKNOWN_TRIES: u32 = 6;
/// How long the page waits before it asks a keychain again that could not be read: a Mac asks the person each time.
const UNREAD_AGAIN: Duration = Duration::from_secs(300);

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
    /// What does the edits.
    #[serde(default)]
    editor: EditorApp,
    /// Photoshop: not only the photos that were opened through remote control. What is not here yet counts as yes.
    #[serde(default)]
    only_own: bool,
    /// The person has been told that the app goes on with its window closed.
    #[serde(default)]
    told_background: bool,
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
    #[serde(default)]
    place: Role,
}

impl Identity {
    /// What it is in an account. None: it has a key, and no account is known to have it.
    fn role(&self) -> Option<Role> {
        (!self.device_id.is_empty()).then_some(self.place)
    }

    /// Whether this computer was someone else's than `user`.
    fn was_another(&self, user: &str) -> bool {
        !self.user.is_empty() && self.user != user
    }

    /// The same with another place. None: it is that already, or `device` is not this one.
    fn moved_to(self, device: &str, place: Role) -> Option<Self> {
        (self.device_id == device && self.place != place).then_some(Self { place, ..self })
    }
}

/// This computer with a key to be added by, and whether that is a new one. A new one is kept before Connect hears of it: the
/// answer can get lost, and Connect knows the computer by its key when it is added again.
fn with_key(kept: Option<Identity>, origin: &str) -> Result<(Identity, DeviceKey, bool), String> {
    if let Some(id) = &kept
        && let Ok(key) = DeviceKey::from_text(&id.key)
    {
        return Ok((id.clone(), key, false));
    }
    let key = DeviceKey::generate()?;
    let empty = Identity {
        device_id: String::new(),
        user: String::new(),
        issuer: origin.into(),
        relay: String::new(),
        grant_keys: Vec::new(),
        key: String::new(),
        place: Role::Out,
    };
    let id = Identity {
        key: key.to_text(),
        place: Role::Out,
        ..kept.unwrap_or(empty)
    };
    Ok((id, key, true))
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
        // A Connect that knows one computer for each person does not say it.
        place: match v["remote"] {
            Value::Bool(false) => Role::Photos,
            _ => Role::Remote,
        },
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

fn name_from(system: &str) -> String {
    let name = system.trim().trim_end_matches(".local");
    match name {
        "" | "localhost" => "My computer".into(),
        n => n.chars().take(60).collect(),
    }
}

fn computer_name() -> String {
    static NAME: OnceLock<String> = OnceLock::new();
    let find = || {
        let name = if cfg!(windows) {
            std::env::var("COMPUTERNAME").ok()
        } else {
            std::process::Command::new("hostname")
                .output()
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        };
        name_from(name.as_deref().unwrap_or(""))
    };
    NAME.get_or_init(find).clone()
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
    /// What became of open photos since the person last turned it on.
    kept: Option<String>,
    /// What else came of adding this computer to the account.
    added: Option<String>,
    current: Option<Current>,
    activity: Activity,
    session: Option<Arc<Session<App>>>,
    /// Turns it off.
    quit: Option<watch::Sender<bool>>,
    /// Stops the call that is running.
    stop: Option<Arc<watch::Sender<bool>>>,
    engine: Option<Arc<Engine>>,
    /// What this computer is in the account. Read from the keychain once, then kept up to date. None in it: the keychain has
    /// nothing of an account.
    place: Option<Option<Role>>,
    /// When the keychain could not be read for that.
    unread: Option<Instant>,
    by_itself: ByItself,
    /// A newer version of the app was found.
    #[cfg(feature = "remote")]
    newer: bool,
}

impl Now {
    /// The phase, as what the app does without its window goes by. Between two tries by itself it is off, and still to come.
    #[cfg(feature = "remote")]
    fn phase_ahead(&self) -> Phase {
        match self.phase {
            Phase::Off if self.by_itself.is_again() => Phase::Starting,
            phase => phase,
        }
    }

    /// `gone`: this computer's key is deleted. Said, not left open: what was read before this cannot take its place. When
    /// the key could not be deleted, it is read again.
    fn forgotten(&mut self, gone: bool) {
        self.read_again();
        self.place = gone.then_some(None);
    }

    /// The keychain has something else now.
    fn read_again(&mut self) {
        self.place = None;
        self.unread = None;
    }

    /// Whether the keychain is to be asked what this computer is in the account.
    fn asks(&self, now: Instant) -> bool {
        let again = |t: Instant| now.duration_since(t) >= UNREAD_AGAIN;
        self.place.is_none() && self.unread.is_none_or(again)
    }

    /// `read`: what the keychain said, a moment ago. Anything that was said since then counts instead. A keychain that could
    /// not be read said nothing, and is asked again later. None: it was not asked.
    fn place_or(
        &mut self,
        read: Option<Result<Option<Role>, String>>,
        now: Instant,
    ) -> Option<Role> {
        match read {
            Some(Ok(role)) => *self.place.get_or_insert(role),
            Some(Err(_)) if self.place.is_none() => {
                self.unread = Some(now);
                None
            }
            _ => self.place.flatten(),
        }
    }

    /// Added to what the person was told before: they may not have read it yet.
    fn tell(&mut self, text: String) {
        self.kept = Some(match self.kept.take() {
            Some(before) => format!("{before} {text}"),
            None => text,
        });
    }
}

pub struct RemoteState {
    /// None in a build without the feature: then nothing here does anything.
    connect: Option<Arc<ConnectState>>,
    now: Mutex<Now>,
    /// Grants already taken: neither turning it off and on nor starting the app again makes one good again.
    used: Mutex<Used>,
    /// Which files here are photos of the account.
    origins: Mutex<Origins>,
    /// The photos that were open in Photoshop when remote control ended. They still are.
    left: Mutex<Photos>,
    /// The photo storage as a folder here.
    #[cfg(all(windows, feature = "remote"))]
    folder: folder::State,
    /// Held while what the keychain has is changed.
    keys: Mutex<()>,
    /// One of turn on, turn off and forget at a time.
    turn: tokio::sync::Mutex<()>,
    /// Ends the sign-in that is open in the browser for the photo folder.
    signing: Mutex<Option<watch::Sender<bool>>>,
    /// The icon as it is now.
    #[cfg(feature = "remote")]
    drawn: Mutex<Option<background::Look>>,
}

impl Default for RemoteState {
    fn default() -> Self {
        let connect = CONNECT.map(|base| {
            let endpoints = Endpoints::new(base).expect("the remote address is valid");
            let store = Arc::new(KeyringStore::for_endpoints(&endpoints));
            Arc::new(ConnectState::new(endpoints, store))
        });
        Self {
            connect,
            now: Mutex::default(),
            used: Mutex::default(),
            origins: Mutex::default(),
            left: Mutex::default(),
            #[cfg(all(windows, feature = "remote"))]
            folder: folder::State::default(),
            keys: Mutex::default(),
            turn: tokio::sync::Mutex::new(()),
            signing: Mutex::default(),
            #[cfg(feature = "remote")]
            drawn: Mutex::default(),
        }
    }
}

impl RemoteState {
    fn connect(&self) -> Result<&Arc<ConnectState>, String> {
        self.connect
            .as_ref()
            .ok_or_else(|| "Remote control is not in this version.".to_string())
    }

    /// This computer as it is in the account. None when it is in none.
    fn identity(&self) -> Result<Option<Identity>, String> {
        Ok(self.kept()?.filter(|i| i.place != Role::Out))
    }

    /// Also a computer that is not in the account any more.
    fn kept(&self) -> Result<Option<Identity>, String> {
        let origin = self.connect()?.origin();
        match crate::keystore::store().read(&account(&origin)) {
            Ok(Some(t)) => Ok(serde_json::from_str::<Identity>(&t)
                .ok()
                .filter(|i| i.issuer == origin)),
            Ok(None) => Ok(None),
            Err(_) => Err("The system keychain could not be read.".into()),
        }
    }

    fn keep(&self, id: &Identity) -> Result<(), String> {
        const NO: &str = "This computer's key could not be saved to the system keychain.";
        let text = serde_json::to_string(id).map_err(|_| NO)?;
        let _keys = self.keys.lock().unwrap();
        crate::keystore::store()
            .write(&account(&self.connect()?.origin()), &text)
            .map_err(|_| NO)?;
        Ok(())
    }

    /// What the account said about this computer, where it is not what was known. `device`: whom it said it of. Another may
    /// have been kept since.
    fn moved(&self, device: &str, place: Role) -> bool {
        let _keys = self.keys.lock().unwrap();
        let Ok(Some(id)) = self.kept() else {
            return false;
        };
        let Some(id) = id.moved_to(device, place) else {
            return false;
        };
        let (Ok(connect), Ok(text)) = (self.connect(), serde_json::to_string(&id)) else {
            return false;
        };
        // Not saved, it is asked again at the next start.
        let _ = crate::keystore::store().write(&account(&connect.origin()), &text);
        true
    }

    fn forget_identity(&self) -> Result<(), String> {
        let _keys = self.keys.lock().unwrap();
        let gone = crate::keystore::store().delete(&account(&self.connect()?.origin()));
        self.now.lock().unwrap().forgotten(gone.is_ok());
        gone.map_err(|_| {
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
    /// It is off, and tries again by itself in a moment.
    trying: bool,
    kept: Option<String>,
    added: Option<String>,
    computer: String,
    /// This computer has been added to an account.
    linked: bool,
    /// The keychain has its key for an account, also for one that it is not in any more.
    has_key: bool,
    /// It is the one that has remote control there.
    remote: bool,
    folders: Vec<PathBuf>,
    output: Option<PathBuf>,
    /// A chosen folder that is the person's whole home folder, or holds it: far more than photos.
    whole_home: Option<PathBuf>,
    allow: Allow,
    editor: EditorApp,
    /// Photoshop: AI apps see and edit the photos that the person has open there too.
    open_too: bool,
    /// Whether there is a Photoshop for this kind of computer.
    has_photoshop: bool,
    /// It turns on when the person signs in to the computer. None where the app cannot do that.
    at_login: Option<bool>,
    current: Option<Current>,
    /// Newest first.
    activity: Vec<Entry>,
    /// The person's photo storage as a folder here. None where the app cannot do that.
    photo_folder: Option<folder::Shown>,
}

fn status(app: &AppHandle) -> Status {
    let state = app.state::<RemoteState>();
    let choices = if state.connect.is_some() {
        read_choices(app)
    } else {
        Choices::default()
    };
    // Before the state is read: a Mac asks another program for it, and the main thread waits for that lock.
    let at_login = state.connect.as_ref().and_then(|_| {
        // One at a time: of two that ask at once, the later answer is the one that counts.
        #[cfg(all(target_os = "macos", feature = "remote"))]
        let _asking = at_login::ASKING.lock().unwrap();
        let on = at_login::is_on(&login_name(app), BACKGROUND);
        #[cfg(all(target_os = "macos", feature = "remote"))]
        at_login::is_the_only_start(app, on == Some(true));
        on
    });
    let asks = state.now.lock().unwrap().asks(Instant::now());
    let read = asks.then(|| state.kept().map(|id| id.and_then(|id| id.role())));
    let photo_folder = state.connect.as_ref().and_then(|_| folder::shown(app));
    let mut now = state.now.lock().unwrap();
    let place = now.place_or(read, Instant::now());
    if state.connect.is_some()
        && let Some(f) = activity_path(app)
    {
        now.activity.read(&f);
    }
    Status {
        available: state.connect.is_some(),
        phase: now.phase,
        message: now.message.clone(),
        trying: now.phase == Phase::Off && now.by_itself.is_again(),
        kept: now.kept.clone(),
        added: now.added.clone(),
        computer: computer_name(),
        linked: matches!(place, Some(Role::Remote | Role::Photos)),
        has_key: place.is_some(),
        remote: place == Some(Role::Remote),
        whole_home: app
            .path()
            .home_dir()
            .ok()
            .and_then(|h| holds_home(&choices, &h)),
        folders: choices.folders,
        output: choices.output,
        allow: choices.allow,
        editor: choices.editor,
        open_too: !choices.only_own,
        has_photoshop: HAS_PHOTOSHOP,
        at_login,
        current: now.current.clone(),
        activity: now.activity.list(),
        photo_folder,
    }
}

/// Changes what is happening now, and tells the window.
fn update(app: &AppHandle, f: impl FnOnce(&mut Now)) {
    f(&mut app.state::<RemoteState>().now.lock().unwrap());
    let _ = app.emit_to("main", STATUS_EVENT, status(app));
    #[cfg(feature = "remote")]
    background::refresh(app);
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
fn own_file(app: &AppHandle, name: &str) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join(name))
}

fn activity_path(app: &AppHandle) -> Option<PathBuf> {
    own_file(app, ACTIVITY_FILE)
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
    sharable_beside(raw, &at_login::startup_folders())
}

/// `startup`: the folders whose files the system runs when the person signs in, as their real paths.
fn sharable_beside(raw: &Path, startup: &[PathBuf]) -> Result<PathBuf, String> {
    let raw = raw.to_string_lossy();
    // The engine takes its folders as one list.
    if raw.contains(ROOTS_SEPARATOR) {
        return Err(format!(
            "A folder with \"{ROOTS_SEPARATOR}\" in its path cannot be shared."
        ));
    }
    check_folder_at(&raw, &windows_system_roots())?;
    let real = local_path(&raw)?;
    if startup.iter().any(|s| is_in(&real, s)) {
        return Err(
            "This computer opens everything in that folder when you sign in. Pick another folder."
                .into(),
        );
    }
    Ok(real)
}

/// Whether `p` is `folder` or inside it. Both are real paths; Windows does not tell capitals apart, and nor do most Macs.
/// Only for what is refused or warned of: a disk that does tell them apart is held to more than it has to be.
fn is_in(p: &Path, folder: &Path) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        let low = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
        low(p).starts_with(low(folder))
    } else {
        p.starts_with(folder)
    }
}

/// The first chosen folder that takes in all of the person's home folder. AI apps read from the output folder too.
fn holds_home(c: &Choices, home: &Path) -> Option<PathBuf> {
    let home = local_path(&home.to_string_lossy()).ok()?;
    c.folders
        .iter()
        .chain(&c.output)
        .find(|f| is_in(&home, f))
        .cloned()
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
        editor: c.editor,
        open_too: !c.only_own,
    })
}

// ---------------------------------------------------------------------------------------------
// Adding this computer to the account
// ---------------------------------------------------------------------------------------------

/// What a computer is added for.
#[derive(Clone, Copy, PartialEq)]
enum For {
    /// Remote control: it takes that over from another computer of the person.
    Remote,
    /// The photos alone.
    Photos,
}

/// Asks Connect to take this computer. None: it does not take this sign-in for that. With it, what became of other computers.
/// `key`: this computer's. Connect knows it by that, so it is never there twice.
async fn enroll(
    connect: &ConnectState,
    token: &str,
    what: For,
    key: &DeviceKey,
) -> Result<Option<(Identity, Option<String>)>, String> {
    let origin = connect.origin();
    let ath = {
        use base64::Engine as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes()))
    };
    let proof = key.sign(jws::ENROLL, &origin, json!({ "ath": ath }), now_secs())?;
    let mut body = json!({ "jwk": key.jwk(), "name": computer_name(), "proof": proof });
    if what == For::Photos {
        body["for"] = json!("photos");
    }
    let (status, answer) = connect.post_json(DEVICES_PATH, Some(token), &body).await?;
    // Too many computers, for one: it says which limit, and when to try again.
    if status == 429
        && let Some(why) = place::sentence(&answer["message"])
    {
        return Err(why);
    }
    match status {
        200 => {}
        401 => return Ok(None),
        403 => {
            return Err(not_in_plan(what).into());
        }
        _ if answer["error"] == "bad_proof" => {
            return Err("Connect did not accept this computer. Check that its clock is right, then try again.".into());
        }
        _ => return Err("Editmamei Connect did not add this computer. Try again.".into()),
    }
    identity_from(&answer, &origin, key)
        .map(|id| Some((id, place::others(&answer))))
        .ok_or_else(|| "Editmamei Connect did not answer as expected.".into())
}

/// What a 403 says to someone who adds this computer.
fn not_in_plan(what: For) -> &'static str {
    match what {
        For::Photos => "Your Editmamei plan does not include this. Your account shows your plan.",
        For::Remote => {
            "Remote control comes with Editmamei Pro. If you have Pro, sign in with the email you bought it with. Your account shows your plan."
        }
    }
}

/// `token`: the person's sign-in for it, good once. Not to be dropped half way: Connect may have the computer by then.
async fn add_computer(
    app: &AppHandle,
    token: String,
    what: For,
) -> Result<Option<Identity>, String> {
    let state = app.state::<RemoteState>();
    let connect = state.connect()?;
    let (before, key, new) = with_key(state.kept()?, &connect.origin())?;
    let keep = |id: &Identity| {
        state.keep(id)?;
        state.now.lock().unwrap().read_again();
        Ok(())
    };
    let asks = enroll(connect, &token, what, &key);
    let Some((id, others)) = kept_first(new.then_some(&before), keep, asks).await? else {
        return Ok(None);
    };
    // Someone else signed in. Nothing here is theirs but the computer.
    let other = Some(before).filter(|b| b.was_another(&id.user));
    let mut said = Vec::from_iter(others);
    if other.is_some() {
        let a = app.clone();
        let off = move || folder::is_on(&a).then(|| folder::turn_off(&a));
        match tokio::task::spawn_blocking(off).await {
            Ok(None) => {}
            Ok(Some(Ok(()))) => said.push(FOLDER_OFF.into()),
            Ok(Some(Err(why))) => said.push(format!("{FOLDER_STILL_ON} {why}")),
            Err(_) => said.push(FOLDER_STILL_ON.into()),
        }
    }
    state.keep(&id)?;
    if let Some(old) = other {
        forget_photos(app);
        if old.place != Role::Out && !leave(connect, &old).await {
            said.push(STILL_LISTED.into());
        }
    }
    update(app, |n| {
        // Read again: the account may have said something else of it by now.
        n.read_again();
        n.added = (!said.is_empty()).then(|| said.join(" "));
    });
    // It can wait for the folder to end what it does.
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || folder::anew(&a));
    Ok(Some(id))
}

/// Keeps this computer's new key, if it has one, and only then asks the account to take it.
async fn kept_first<T>(
    new: Option<&Identity>,
    keep: impl FnOnce(&Identity) -> Result<(), String>,
    asks: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    if let Some(id) = new {
        keep(id)?;
    }
    asks.await
}

const FOLDER_OFF: &str = "Someone else signed in, so the photo folder was turned off. Photos that were downloaded are still in it.";
const FOLDER_STILL_ON: &str =
    "Someone else signed in, and the photo folder could not be turned off. Turn it off yourself.";
const STILL_LISTED: &str = "Editmamei Connect could not be told that this computer left the account it was in before, so that account may still list it.";

/// Takes this computer out of the account. Whether Connect was told.
async fn leave(connect: &ConnectState, id: &Identity) -> bool {
    let proof = DeviceKey::from_text(&id.key).and_then(|k| {
        let who = json!({ "iss": id.device_id, "sub": id.user });
        k.sign(jws::LEAVE, &connect.origin(), who, now_secs())
    });
    let Ok(proof) = proof else { return false };
    let body = json!({ "proof": proof });
    matches!(
        connect.post_json(LEAVE_PATH, None, &body).await,
        Ok((200, _))
    )
}

/// Which photos of an account the files here were made from.
fn forget_photos(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    *state.origins.lock().unwrap() = Origins::default();
    *state.left.lock().unwrap() = Photos::default();
    if let Some(file) = own_file(app, ORIGINS_FILE) {
        let _ = std::fs::remove_file(file);
    }
}

/// The account said to the photo folder that it does not have this computer.
#[cfg(all(windows, feature = "remote"))]
fn is_out(app: &AppHandle, device: &str) {
    if app.state::<RemoteState>().moved(device, Role::Out) {
        update(app, Now::read_again);
    }
}

/// The same as `look`, for who does not wait for it.
fn look_soon(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { look(&app).await });
}

/// Asks the account what this computer is in it, and keeps that.
async fn look(app: &AppHandle) -> Standing {
    let a = app.clone();
    let known = off_thread(move || {
        let state = a.state::<RemoteState>();
        Ok::<_, String>((state.connect()?.clone(), state.kept()?))
    });
    // Also one that was told that it is not in the account: that is taken back when it is.
    let Ok(Ok((connect, Some(id)))) = known.await else {
        return Standing::Unsure;
    };
    if id.role().is_none() {
        return Standing::Unsure;
    }
    let Ok(key) = DeviceKey::from_text(&id.key) else {
        return Standing::Unsure;
    };
    let standing = place::standing(&me(&connect, &id, &key)).await;
    if let Standing::In(place) = standing {
        let (a, device) = (app.clone(), id.device_id);
        let moved = off_thread(move || a.state::<RemoteState>().moved(&device, place)).await;
        if matches!(moved, Ok(true)) {
            // Read again: this computer may have been added anew meanwhile.
            update(app, Now::read_again);
        }
    }
    standing
}

/// The same, to its end even when nobody waits for it any more: the account never lists a computer without a key.
async fn added(app: &AppHandle, token: String, what: For) -> Result<Option<Identity>, String> {
    let app = app.clone();
    tokio::spawn(async move { add_computer(&app, token, what).await })
        .await
        .map_err(|_| "This computer could not be added. Try again.")?
}

/// The sign-in that the app has already, where it is one to the same Connect.
async fn own_token(account: &ConnectState, connect: &ConnectState) -> Option<String> {
    if account.origin() != connect.origin() {
        return None;
    }
    account.sign_in().access_token().await.ok()
}

/// Adds this computer without a browser, when the person signed in to the app only minutes ago: Connect decides whether that
/// is recent enough. None: they have to sign in for it.
async fn added_by_own(app: &AppHandle, what: For) -> Result<Option<Identity>, String> {
    let state = app.state::<RemoteState>();
    match own_token(&app.state::<ConnectState>(), state.connect()?).await {
        Some(token) => added(app, token, what).await,
        None => Ok(None),
    }
}

/// Adds this computer with a sign-in made for it in the browser, and brings the app back to the front.
async fn added_by(app: &AppHandle, token: String, what: For) -> Result<Identity, String> {
    crate::show_main(app);
    let id = added(app, token, what).await?;
    id.ok_or_else(|| "Editmamei Connect did not add this computer. Try again.".into())
}

/// The person signs in, for the photo folder alone. Nothing happens when this computer is in their account already.
async fn sign_in_for_folder(app: &AppHandle) -> Result<(), AppError> {
    let state = app.state::<RemoteState>();
    let connect = state.connect()?;
    let Ok(_turn) = state.turn.try_lock() else {
        return Err("Remote control is starting or stopping. Try again in a moment.".into());
    };
    if state.identity()?.is_some() {
        return Ok(());
    }
    // From here on the person can stop it, until the computer is added.
    let (quit, quits) = watch::channel(false);
    *state.signing.lock().unwrap() = Some(quit);
    let sign_in = || {
        folder::signing_in(app, true);
        connect.one_time_token(DEVICES_PATH, open_sign_in)
    };
    let add = |token| added_by(app, token, For::Photos);
    let done = added_unless_stopped(quits, added_by_own(app, For::Photos), sign_in, add).await;
    state.signing.lock().unwrap().take();
    folder::signing_in(app, false);
    done
}

/// Adds this computer with the sign-in there is (`own`), or else with one from the browser. `quits`: the person wants it no
/// more. The browser does not open after that, and a computer that is added by then stays added, with nothing else switched on.
async fn added_unless_stopped<T, S, A>(
    mut quits: watch::Receiver<bool>,
    own: impl Future<Output = Result<Option<T>, String>>,
    sign_in: impl FnOnce() -> S,
    add: impl FnOnce(String) -> A,
) -> Result<(), AppError>
where
    S: Future<Output = Result<String, String>>,
    A: Future<Output = Result<T, String>>,
{
    let heard = quits.clone();
    let wanted = || {
        (!*heard.borrow())
            .then_some(())
            .ok_or_else(AppError::cancelled)
    };
    let own = own.await;
    wanted()?;
    if own?.is_some() {
        return Ok(());
    }
    let token = tokio::select! {
        biased;
        _ = link::asked(&mut quits) => return Err(AppError::cancelled()),
        t = sign_in() => t?,
    };
    // Not dropped half way: the account may have the computer by then.
    let added = add(token).await;
    wanted()?;
    added?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// While it is on
// ---------------------------------------------------------------------------------------------

/// The app, as the calls see it.
#[derive(Clone)]
struct App {
    app: AppHandle,
    id: Identity,
    shared: Shared,
}

impl Host for App {
    type Editor = Engine;

    fn check(&self, grant: &str, id: &str) -> Option<Grant> {
        let state = self.app.state::<RemoteState>();
        let mut used = state.used.lock().unwrap();
        if let Some(file) = own_file(&self.app, USED_FILE) {
            used.keep_in(file);
        }
        jws::check_grant(
            grant,
            &self.id.grant_keys,
            &self.id.issuer,
            &self.id.device_id,
            id,
            &mut used,
            now_secs(),
        )
    }

    async fn start_editor(&self, ours: &Ours) -> Result<Arc<Engine>, String> {
        start_engine(&self.app, &self.shared, ours).await
    }

    fn holds(&self, editor: &Arc<Engine>) {
        self.app.state::<RemoteState>().now.lock().unwrap().engine = Some(editor.clone());
    }

    fn began(&self, grant: &Grant, stop: &Arc<watch::Sender<bool>>) {
        update(&self.app, |n| {
            n.current = Some(Current {
                app: grant.app.clone(),
                verb: grant.verb.clone(),
                about: String::new(),
                since: now_secs(),
            });
            n.stop = Some(stop.clone());
        });
    }

    fn about(&self, about: String) {
        update(&self.app, |n| {
            if let Some(c) = &mut n.current {
                c.about = about;
            }
        });
    }

    fn ended(&self, outcome: Outcome, ms: u64) {
        update(&self.app, |n| ended(&self.app, n, outcome, Some(ms)));
    }

    fn saved(&self, file: &str, ms: u64) {
        self.list("export_photo", file.into(), Outcome::Done, ms);
    }

    async fn fetch(&self, id: &str) -> Result<PathBuf, String> {
        let state = self.app.state::<RemoteState>();
        let own = own_file(&self.app, ORIGINS_FILE).ok_or("The app's folder is unknown.")?;
        if let Some(file) = state.origins.lock().unwrap().copy(&own, id) {
            return Ok(file);
        }
        let began = Instant::now();
        let key = DeviceKey::from_text(&self.id.key)?;
        let me = me(state.connect()?, &self.id, &key);
        let file = me.get(id, &self.shared.output).await?;
        state.origins.lock().unwrap().add(&own, &file, id, true);
        let ms = began.elapsed().as_millis() as u64;
        self.list("get_photo", name_of(&file), Outcome::Done, ms);
        Ok(file)
    }

    fn origin(&self, file: &Path) -> Option<String> {
        let state = self.app.state::<RemoteState>();
        let own = own_file(&self.app, ORIGINS_FILE)?;
        let known = state.origins.lock().unwrap().of(&own, file);
        known.or_else(|| folder::origin(&self.app, file))
    }

    fn made_from(&self, file: &Path, id: &str) {
        let state = self.app.state::<RemoteState>();
        if let Some(own) = own_file(&self.app, ORIGINS_FILE) {
            state.origins.lock().unwrap().add(&own, file, id, false);
        }
    }

    fn send(&self, file: &Path, from: Option<&str>) -> Result<String, String> {
        const OFF: &str = "Remote control is turning off.";
        let state = self.app.state::<RemoteState>();
        let quit = state
            .now
            .lock()
            .unwrap()
            .quit
            .as_ref()
            .map(|q| q.subscribe());
        let mut quit = quit.ok_or(OFF)?;
        if std::fs::metadata(file).is_ok_and(|m| m.len() > photos::MAX_BYTES) {
            return Err("It is too large to send.".into());
        }
        let key = DeviceKey::from_text(&self.id.key)?;
        let id = photos::new_id()?;
        let (host, file, to) = (self.clone(), file.to_path_buf(), id.clone());
        let from = from.map(str::to_string);
        tauri::async_runtime::spawn(async move {
            let began = Instant::now();
            let state = host.app.state::<RemoteState>();
            let Ok(connect) = state.connect() else { return };
            let me = me(connect, &host.id, &key);
            let sent = tokio::select! {
                biased;
                // Off is off: nothing leaves after it.
                _ = link::asked(&mut quit) => Err(OFF.to_string()),
                r = me.put(&to, &file, from.as_deref()) => r,
                _ = stay_awake() => unreachable!("it has no end"),
            };
            let name = name_of(&file);
            let outcome = match &sent {
                Ok(_) => Outcome::Done,
                Err(_) => Outcome::Failed,
            };
            host.list(
                "send_photo",
                name.clone(),
                outcome,
                began.elapsed().as_millis() as u64,
            );
            match sent {
                Ok(photos::Kept::There) => {}
                Ok(photos::Kept::StorageFull) => host.tell(format!(
                    "Your photo storage is full. \"{name}\" is saved here, and in your account for 24 hours."
                )),
                Err(why) => host.tell(format!(
                    "\"{name}\" is saved here, but was not sent to your account. {why}"
                )),
            }
        });
        Ok(id)
    }

    fn lost(&self, photos: usize) {
        let about = lost_text(photos);
        self.list("keep_open_photos", about, Outcome::Failed, 0);
    }

    fn tell(&self, text: String) {
        update(&self.app, |n| n.tell(text));
    }
}

impl App {
    /// Puts what the app itself did on the person's list, on the disk too.
    fn list(&self, verb: &str, about: String, outcome: Outcome, ms: u64) {
        let entry = Entry {
            at: now_secs(),
            app: OWN_NAME.into(),
            verb: verb.into(),
            about,
            outcome,
            ms,
        };
        update(&self.app, |n| {
            if let Some(file) = activity_path(&self.app) {
                n.activity.add(&file, entry);
            }
        });
    }
}

fn me<'a>(connect: &'a ConnectState, id: &'a Identity, key: &'a DeviceKey) -> Me<'a> {
    Me {
        connect,
        key,
        device: &id.device_id,
        user: &id.user,
    }
}

fn name_of(file: &Path) -> String {
    file.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn lost_text(photos: usize) -> String {
    match photos {
        1 => "1 was not kept".into(),
        n => format!("{n} were not kept"),
    }
}

async fn start_engine(
    app: &AppHandle,
    shared: &Shared,
    ours: &Ours,
) -> Result<Arc<Engine>, String> {
    let launcher = crate::engine::find_launcher(app)?;
    Engine::start(&launcher, crate::engine::engine_env_for(app), shared, ours).await
}

/// How often it has tried, and been refused, since it was last connected.
#[derive(Default)]
struct Tries {
    waits: u32,
    unknown: u32,
}

#[derive(Debug, PartialEq)]
enum Next {
    /// It is over. What to tell the person, unless they asked for it.
    Stop(Option<&'static str>),
    /// Try again after `link::wait_before` this many tries.
    Again(u32, &'static str),
}

/// What to do now that a connection has ended. `up`: how long it was open, if it was.
fn next(end: &End, up: Option<Duration>, tries: &mut Tries) -> Next {
    if up.is_some() {
        tries.unknown = 0;
    }
    let say = match end {
        End::Asked => return Next::Stop(None),
        End::Removed => {
            return Next::Stop(Some(
                "Your account ended remote control for this computer. To use it again, turn it on here.",
            ));
        }
        End::Replaced => {
            return Next::Stop(Some(
                "Remote control was turned on by another copy of this app.",
            ));
        }
        End::Unknown if tries.unknown + 1 < UNKNOWN_TRIES => {
            tries.unknown += 1;
            "The connection was not accepted. Trying again."
        }
        End::Unknown => {
            return Next::Stop(Some(
                "This computer was not let in. Check that its clock is right, then turn it on again.",
            ));
        }
        End::TooOld => {
            return Next::Stop(Some(
                "Remote control needs a newer Editmamei Desktop. Update the app, then turn it on again.",
            ));
        }
        End::NoPlan => {
            return Next::Stop(Some(
                "Remote control comes with Editmamei Pro, which your account does not have now. Your account shows your plan. Once it has Pro, turn this on again.",
            ));
        }
        End::Blocked => {
            tries.waits = tries.waits.max(6);
            "The relay is not letting this computer in for a while. It connects by itself later. If this goes on, update Editmamei Desktop."
        }
        End::Off => {
            tries.waits = tries.waits.max(6);
            "Remote control is switched off for everyone at the moment. It connects by itself when it is back."
        }
        End::Lost => {
            if up.is_some_and(|t| t > Duration::from_secs(60)) {
                tries.waits = 0;
            }
            "The connection was lost. Trying again."
        }
    };
    let n = tries.waits;
    tries.waits += 1;
    Next::Again(n, say)
}

/// Keeps the line open until the person turns it off or the account no longer wants this computer. What to tell them.
async fn hold(
    session: Arc<Session<App>>,
    key: DeviceKey,
    engine: String,
    mut out: mpsc::Receiver<String>,
    queue: mpsc::Sender<Call>,
    mut quit: watch::Receiver<bool>,
) -> Option<&'static str> {
    let app = session.host.app.clone();
    #[cfg(all(target_os = "macos", feature = "remote"))]
    let _answering = awake::keep_answering();
    let Ok(relay) = session.host.id.relay.parse::<Url>() else {
        return Some(
            "The relay's address is not valid. Forget this computer, then turn it on again.",
        );
    };
    let name = relay_name(&relay);
    let hello = json!({ "t": "hello", "app": env!("CARGO_PKG_VERSION"), "engine": engine, "editors": [session.host.shared.editor.id()] });
    let (mut tries, mut line) = (Tries::default(), 0u64);
    loop {
        line += 1;
        let up_at: Mutex<Option<Instant>> = Mutex::new(None);
        let proof = || {
            key.sign(
                jws::CONNECT,
                &name,
                json!({ "iss": session.host.id.device_id }),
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
                    session.up(line);
                    show(&app, Phase::On, None);
                }
                Event::Execute { id, grant } => session.take(id, &grant, &queue),
                Event::Cancel { id } => session.cancel(&id),
            },
        )
        .await;
        // The key stays even when the relay says the computer was removed: only the person has it deleted, since the
        // relay's word is not signed.
        session.down();
        let up = up_at.lock().unwrap().map(|t| t.elapsed());
        let end = if matches!(end, End::Unknown | End::Removed) {
            show(
                &app,
                Phase::Waiting,
                Some("The connection was not accepted. Asking your account why."),
            );
            let standing = tokio::select! {
                s = look(&app) => s,
                _ = link::asked(&mut quit) => return None,
            };
            match place::weigh(end, standing) {
                Ok(end) => end,
                Err(why) => return Some(why),
            }
        } else {
            end
        };
        let n = match next(&end, up, &mut tries) {
            Next::Stop(say) => return say,
            Next::Again(n, say) => {
                show(&app, Phase::Waiting, Some(say));
                n
            }
        };
        tokio::select! {
            _ = tokio::time::sleep(link::wait_before(n)) => {}
            _ = link::asked(&mut quit) => return None,
        }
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
    // Held while turning on reads them, so that no change goes unseen.
    let Ok(_turn) = state.turn.try_lock() else {
        return Err("Remote control is starting or stopping. Try again in a moment.".into());
    };
    if !state.is_off() {
        return Err("Turn off Remote control first.".into());
    }
    // It is theirs to turn on now, with what they changed.
    by_person(app);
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
            let real = sharable(&p)?;
            if folder::overlaps(&app, &real) {
                return Err(
                    "Your photo folder is there. Choose another place for finished photos.".into(),
                );
            }
            c.output = Some(real);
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

/// What does the edits, and whether AI apps get at the photos that are open in Photoshop already.
#[tauri::command]
pub async fn remote_set_editor(
    app: AppHandle,
    editor: EditorApp,
    open_too: bool,
) -> Result<Status, AppError> {
    off_thread(move || {
        if editor == EditorApp::Photoshop && !HAS_PHOTOSHOP {
            return Err("There is no Photoshop for this computer.".into());
        }
        change(&app, |c| {
            c.editor = editor;
            c.only_own = !open_too;
            Ok(())
        })
    })
    .await?
}

/// The name of the entry in the system's list of programs to start.
fn login_name(app: &AppHandle) -> String {
    let c = app.config();
    if cfg!(target_os = "macos") {
        return c.identifier.clone();
    }
    c.product_name.clone().unwrap_or(c.identifier.clone())
}

/// Whether the app starts, with remote control on, when the person signs in to the computer. Only for a computer that is
/// in their account: a sign-in needs them there.
#[tauri::command]
pub async fn remote_set_at_login(app: AppHandle, on: bool) -> Result<Status, AppError> {
    off_thread(move || {
        let state = app.state::<RemoteState>();
        state.connect()?;
        let has_it = |i: Identity| i.place == Role::Remote;
        if on && !state.identity()?.is_some_and(has_it) {
            return Err("Turn on Remote control once first, so you can sign in.".into());
        }
        at_login::set(&login_name(&app), BACKGROUND, on)?;
        Ok(status(&app))
    })
    .await?
}

/// `take_over`: the person knows that this may end remote control on another computer. Without it, a computer that does not have
/// remote control is not given it, and the error has the code `take_over`.
#[tauri::command]
pub async fn remote_turn_on(app: AppHandle, take_over: bool) -> Result<Status, AppError> {
    let state = app.state::<RemoteState>();
    let number = state.now.lock().unwrap().by_itself.person_turns_on()?;
    turn_on(&app, number, By::Person { take_over }).await?;
    remote_status(app).await
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum By {
    Itself,
    Person { take_over: bool },
}

/// Whether this computer has to be added for remote control first. `place`: what it is in the account. By itself it never is: a
/// browser would open with nobody there, or another computer would lose remote control.
fn has_to_be_added(place: Option<Role>, by: By) -> Result<bool, AppError> {
    match (place, by) {
        (Some(Role::Remote), _) => Ok(false),
        (Some(_), By::Itself) => Err(AppError::new(NOT_HERE, place::NOT_HERE)),
        (None, By::Itself) => Err(AppError::new(
            NOT_HERE,
            "Turn it on here once, so you can sign in.",
        )),
        (_, By::Person { take_over: false }) => Err(AppError::new(
            "take_over",
            "Another of your computers may have remote control. Turn it on again to use this one instead.",
        )),
        (_, By::Person { take_over: true }) => Ok(true),
    }
}

/// The code of an error that another try by itself cannot change.
const NOT_HERE: &str = "not_here";

/// The person has done something about it, so nothing turns it on by itself any more.
fn by_person(app: &AppHandle) {
    app.state::<RemoteState>()
        .now
        .lock()
        .unwrap()
        .by_itself
        .by_person();
    if let Some(file) = own_file(app, WAS_ON_FILE) {
        let _ = std::fs::remove_file(file);
    }
}

/// Starts the engine, and only then adds this computer where it has to be: that can take remote control from another computer,
/// which keeps it when the engine does not start. An engine that is not handed on ends here. `ours`: the photos that are this
/// person's to go on with. Someone else may sign in, so it is asked again.
async fn engine_first<E, I, O, F>(
    ours: impl Fn() -> O,
    start: impl Fn(O) -> F,
    add: impl Future<Output = Result<I, AppError>>,
) -> Result<(I, E), AppError>
where
    O: Clone + PartialEq,
    F: Future<Output = Result<E, String>>,
{
    let before = ours();
    let engine = start(before.clone()).await?;
    let id = add.await?;
    let now = ours();
    if now == before {
        return Ok((id, engine));
    }
    drop(engine);
    Ok((id, start(now).await?))
}

/// Starts the engine, signs in when this computer has not been added yet, then connects. `number`: see `by_itself`.
async fn turn_on(app: &AppHandle, number: u64, by: By) -> Result<(), AppError> {
    let there = by != By::Itself;
    let app = app.clone();
    let state = app.state::<RemoteState>();
    let connect = state.connect()?;
    // One of its own tries may be looking for the folders. It gives way, so the person only waits for that.
    let _turn = if there {
        state.turn.lock().await
    } else {
        let turn = state.turn.try_lock();
        turn.map_err(|_| "Remote control is already starting or stopping.")?
    };
    let phase = state.now.lock().unwrap().phase;
    match phase {
        Phase::Off => {}
        Phase::Stopping if !there => return Err("It is still turning off.".into()),
        _ => return Ok(()),
    }
    let choices = read_choices(&app);
    let shared = {
        let c = choices.clone();
        off_thread(move || shared_now(&c)).await??
    };
    let (quit_tx, quit) = watch::channel(false);
    let mut refused = None;
    update(&app, |n| {
        refused = n.by_itself.refuses(number);
        if refused.is_some() {
            return;
        }
        n.phase = Phase::Starting;
        n.message = None;
        if there {
            n.kept = None;
            n.added = None;
        }
        n.quit = Some(quit_tx);
    });
    if let Some(e) = refused {
        return Err(e);
    }
    let prepare = async {
        let id = state.identity()?;
        let add = has_to_be_added(id.as_ref().map(|i| i.place), by)?;
        let added = async {
            if let Some(id) = id.filter(|_| !add) {
                return Ok(id);
            }
            if let Some(id) = added_by_own(&app, For::Remote).await? {
                return Ok(id);
            }
            show(&app, Phase::SignIn, None);
            let token = connect.one_time_token(DEVICES_PATH, open_sign_in).await?;
            let id = added_by(&app, token, For::Remote).await?;
            show(&app, Phase::Starting, None);
            Ok(id)
        };
        let ours = || {
            let mut left = state.left.lock().unwrap();
            *left = std::mem::take(&mut *left).go_on(&shared);
            left.ours()
        };
        let start = |ours: Ours| {
            let (app, shared) = (&app, &shared);
            async move { start_engine(app, shared, &ours).await }
        };
        let (id, engine) = engine_first(ours, start, added).await?;
        let key = DeviceKey::from_text(&id.key)?;
        Ok::<_, AppError>((id, key, engine))
    };
    let mut stopped = quit.clone();
    let ready = tokio::select! {
        r = prepare => r,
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
    update(&app, |n| n.engine = Some(engine.clone()));
    let (out_tx, out_rx) = mpsc::channel(32);
    let (queue_tx, queue_rx) = mpsc::channel(MAX_WAITING);
    let host = App {
        app: app.clone(),
        id,
        shared: shared.clone(),
    };
    let left = std::mem::take(&mut *state.left.lock().unwrap());
    let session = Arc::new(Session::new(
        host,
        shared,
        engine,
        out_tx,
        quit.clone(),
        left,
    ));
    update(&app, |n| n.session = Some(session.clone()));
    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        let worker = tokio::spawn(session.clone().work(queue_rx));
        let message = hold(session.clone(), key, version, out_rx, queue_tx, quit).await;
        show(&a, Phase::Stopping, None);
        let kept = session.finish(worker).await;
        *a.state::<RemoteState>().left.lock().unwrap() = session.leaves();
        update(&a, |n| {
            if let Some(e) = n.engine.take() {
                e.stop();
            }
            // The edit that was running ends with its engine.
            ended(&a, n, Outcome::Stopped, None);
            n.quit = None;
            n.session = None;
            n.phase = Phase::Off;
            n.message = message.map(str::to_string);
            if let Some(text) = kept {
                n.tell(text);
            }
        });
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Without the window
// ---------------------------------------------------------------------------------------------

pub use at_login::FLAG as BACKGROUND;
#[cfg(all(target_os = "macos", feature = "remote"))]
pub use at_login::remember_the_start;
pub use folder::bring;

/// Whether this version starts here for the first time. `file` names the version that ran last. One that cannot be kept
/// is a no: with a yes, the app would never start without a window again.
fn first_start(file: &Path, version: &str) -> bool {
    if std::fs::read_to_string(file).is_ok_and(|v| v == version) {
        return false;
    }
    file.parent()
        .is_some_and(|d| std::fs::create_dir_all(d).is_ok())
        && crate::chats::write_atomic(file, version.as_bytes()).is_ok()
}

/// Whether no window opens. Never at the first start of a version: that may be the one after an update, where the person
/// is there. It is told by the version, because the app that was replaced may be one that leaves no sign.
fn without_window(file: Option<&Path>, version: &str, asked: impl FnOnce() -> bool) -> bool {
    // Before the words are looked at: a start with a window counts as a start too.
    let first = file.is_some_and(|f| first_start(f, version));
    !first && asked()
}

/// The system started the app because the person chose that here. The word alone is not enough: the installer of an
/// update on Windows starts the new version with the words the old one had.
pub fn starts_in_background(app: &AppHandle) -> bool {
    let has_it = app.state::<RemoteState>().connect.is_some();
    let file = own_file(app, VERSION_FILE).filter(|_| cfg!(windows) && has_it);
    let version = app.package_info().version.to_string();
    without_window(file.as_deref(), &version, || {
        let told = |flag: &str| std::env::args().any(|a| a == flag);
        let by_system = at_login::is_by_the_system(&login_name(app), BACKGROUND);
        told(BACKGROUND) && by_system && turns_on_at_login(app)
            || told(folder::BACKGROUND) && folder::starts_at_login(app)
    })
}

fn turns_on_at_login(app: &AppHandle) -> bool {
    app.state::<RemoteState>().connect.is_some()
        && at_login::is_on(&login_name(app), BACKGROUND) == Some(true)
}

/// The system starts an app that already runs. Whether that is what this start was: then there is nothing to show.
pub fn started_again(app: &AppHandle, args: &[String]) -> bool {
    let told = |flag: &str| args.iter().any(|a| a == flag);
    // The photo folder's own entry may have been first.
    if told(BACKGROUND) && app.get_webview_window("main").is_none() && turns_on_at_login(app) {
        start_in_background(app);
    }
    told(BACKGROUND) || told(folder::BACKGROUND)
}

/// What goes on from the last time the app ran, with a window or without. Also after an update that was not installed.
pub fn resume(app: &AppHandle) {
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let own = copies_dir(&a).ok();
        photos::sweep(own.as_deref(), read_choices(&a).output.as_deref());
    });
    let state = app.state::<RemoteState>();
    if state.connect.is_some() {
        let was = own_file(app, WAS_ON_FILE).and_then(|f| WasOn::take(&f, now_secs()));
        let began = {
            let mut now = state.now.lock().unwrap();
            let back = now.by_itself.update_failed().unwrap_or_else(|| {
                // The window hears of it when it turns on, or could not.
                now.kept = was.as_ref().and_then(|w| w.kept.clone());
                was.is_some()
            });
            back.then(|| now.by_itself.begin()).flatten()
        };
        if let Some(mine) = began {
            turn_on_by_itself(app, mine, false);
        }
        #[cfg(all(target_os = "macos", feature = "remote"))]
        at_login::is_the_only_start(app, turns_on_at_login(app));
        folder::resume(app);
    }
}

/// The app is being removed from this computer.
pub fn on_uninstall() {
    if CONNECT.is_some() {
        folder::on_uninstall();
    }
}

/// Turns remote control on with no window open, if that is how the app was started. Why it did not is on the page and
/// beside the clock.
pub fn start_in_background(app: &AppHandle) {
    if turns_on_at_login(app) {
        let state = app.state::<RemoteState>();
        let began = state.now.lock().unwrap().by_itself.begin();
        if let Some(mine) = began {
            turn_on_by_itself(app, mine, true);
        }
    }
}

/// `unseen`: only while no window is open. Once the person has opened the app, it is theirs to turn on.
fn turn_on_by_itself(app: &AppHandle, mine: u64, unseen: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for k in 0..START_TRIES {
            if k > 0 {
                tokio::time::sleep(START_AGAIN).await;
                if unseen && app.get_webview_window("main").is_some() {
                    break;
                }
            }
            match turn_on(&app, mine, By::Itself).await {
                Ok(()) => break,
                Err(e) if e.code == "cancelled" => break,
                Err(e) => {
                    let last = e.code == NOT_HERE || k + 1 == START_TRIES;
                    update(&app, |n| {
                        // Not over what the person has done meanwhile.
                        if n.by_itself.goes_on(mine) && n.phase == Phase::Off {
                            let why = &e.message;
                            // An open window ends the tries that are for a start without one, so nothing is promised there.
                            n.by_itself.failed(mine, !unseen && !last);
                            n.message =
                                Some(format!("Remote control did not turn on by itself. {why}"));
                        }
                    });
                    if last {
                        break;
                    }
                }
            }
        }
        update(&app, |n| n.by_itself.end(mine));
    });
}

/// Whether a newer version of the app was found. The icon beside the clock says so while no window is open.
pub fn newer_version(app: &AppHandle, found: bool) {
    #[cfg(feature = "remote")]
    {
        app.state::<RemoteState>().now.lock().unwrap().newer = found;
        background::refresh(app);
    }
    #[cfg(not(feature = "remote"))]
    let _ = (app, found);
}

/// Whether the app goes on when its window closes. Not while it is turning off: `on_exit` waits for the open photos.
#[cfg(feature = "remote")]
fn goes_on(phase: Phase, folder: bool) -> bool {
    folder || !matches!(phase, Phase::Off | Phase::Stopping)
}

#[cfg(feature = "remote")]
#[derive(PartialEq, Debug)]
enum Closing {
    End,
    /// Its icon beside the clock stays.
    Hide,
    /// There may be no icon to see, so the window stays in the task bar: the app never runs unseen.
    Minimize,
}

/// `icon`: it is known to be drawn. Many Linux desktops take an icon and show it nowhere, with no error.
#[cfg(feature = "remote")]
fn closing(phase: Phase, folder: bool, icon: bool, linux: bool) -> Closing {
    match (goes_on(phase, folder), icon && !linux) {
        (false, _) => Closing::End,
        (true, true) => Closing::Hide,
        (true, false) => Closing::Minimize,
    }
}

/// The window is closing. While remote control or the photo folder is on the app goes on without it.
pub fn on_close(app: &AppHandle, api: &tauri::CloseRequestApi) {
    #[cfg(feature = "remote")]
    if let Some(w) = app.get_webview_window("main") {
        let state = app.state::<RemoteState>();
        let phase = state.now.lock().unwrap().phase_ahead();
        let folder = folder::on_now(app).0;
        let icon = state.drawn.lock().unwrap().is_some();
        let how = closing(phase, folder, icon, cfg!(target_os = "linux"));
        if how == Closing::End {
            return;
        }
        api.prevent_close();
        let _ = if how == Closing::Hide {
            crate::telemetry::window_shown(app, false);
            w.hide()
        } else {
            w.minimize()
        };
        background::refresh(app);
        let mut c = read_choices(app);
        if !c.told_background {
            use tauri_plugin_dialog::DialogExt;
            c.told_background = true;
            let _ = write_choices(app, &c);
            app.dialog()
                .message(background::told_text(
                    how == Closing::Hide,
                    goes_on(phase, false),
                    folder,
                ))
                .title("Editmamei Desktop")
                .show(|_| {});
        }
    }
    #[cfg(not(feature = "remote"))]
    let _ = (app, api);
}

/// The window can be seen again.
pub fn window_shown(app: &AppHandle) {
    #[cfg(feature = "remote")]
    background::refresh(app);
    #[cfg(not(feature = "remote"))]
    let _ = app;
}

/// The person turns it off.
async fn turn_off(app: &AppHandle) {
    by_person(app);
    end(app).await;
}

/// Ends it and waits until it is off: the edit that is running is stopped, and the open photos are kept.
async fn end(app: &AppHandle) {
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

/// Before an update is installed: on Windows the installer ends the app with no chance to keep anything. `resume` brings
/// back what was on.
pub async fn before_update(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    {
        let mut now = state.now.lock().unwrap();
        // Not a sign-in that waits for the browser: that one needs the person.
        let on = matches!(now.phase, Phase::Starting | Phase::On | Phase::Waiting);
        now.by_itself.update_begins(on);
    }
    let a = app.clone();
    let _ = off_thread(move || folder::stop(&a)).await;
    if !state.is_off() {
        end(app).await;
        cut_off(app);
    }
    // Written with the lock held: what the person does comes before it and counts, or after it and removes the file.
    let now = state.now.lock().unwrap();
    if let (true, Some(file)) = (now.by_itself.comes_back(), own_file(app, WAS_ON_FILE)) {
        let kept = now.kept.clone();
        let at = now_secs();
        WasOn { at, kept }.leave(&file);
    }
}

/// The update is in place, and the app starts again.
pub fn update_installed(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    state.now.lock().unwrap().by_itself.update_installed();
}

#[tauri::command]
pub async fn remote_turn_off(app: AppHandle) -> Result<Status, AppError> {
    turn_off(&app).await;
    remote_status(app).await
}

/// Stops the edit that is running, and leaves remote control on.
#[tauri::command]
pub async fn remote_cancel(app: AppHandle) -> Result<Status, AppError> {
    stop_edit(&app);
    remote_status(app).await
}

fn stop_edit(app: &AppHandle) {
    if let Some(s) = &app.state::<RemoteState>().now.lock().unwrap().stop {
        s.send_replace(true);
    }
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

/// The key could not be deleted (`why`). `told`: the account does not have this computer any more, and the window says so.
fn key_left(told: bool, why: String) -> AppError {
    if !told {
        return why.into();
    }
    AppError::new(
        "key_left",
        "This computer is not in your account any more, but its key could not be removed from the system keychain.",
    )
}

/// Takes this computer out of the account and deletes its key. The key goes even when Connect cannot be reached: without
/// it, nothing can connect as this computer.
#[tauri::command]
pub async fn remote_forget(app: AppHandle) -> Result<Status, AppError> {
    // One that waits for the browser would hold this up until the person is done there.
    end_sign_in(&app);
    let a = app.clone();
    off_thread(move || folder::turn_off(&a)).await??;
    turn_off(&app).await;
    let state = app.state::<RemoteState>();
    let connect = state.connect()?;
    let _turn = state.turn.lock().await;
    if !state.is_off() {
        return Err("Remote control is still stopping. Try again in a moment.".into());
    }
    let mut told = true;
    if let Some(id) = state.kept()? {
        told = id.place == Role::Out || leave(connect, &id).await;
        state.forget_identity().map_err(|why| key_left(told, why))?;
    } else {
        // Someone took the key out of the keychain already.
        state.now.lock().unwrap().forgotten(true);
    }
    forget_photos(&app);
    // Also an entry that the person switched off in the system's own settings.
    if at_login::is_on(&login_name(&app), BACKGROUND).is_some() {
        let _ = at_login::set(&login_name(&app), BACKGROUND, false);
    }
    let message = (!told).then_some("This computer's key is deleted. Editmamei Connect could not be told, so your account may still list it.");
    update(&app, |n| {
        n.phase = Phase::Off;
        n.message = message.map(str::to_string);
        n.added = None;
    });
    remote_status(app.clone()).await
}

// ---------------------------------------------------------------------------------------------
// The photo folder
// ---------------------------------------------------------------------------------------------

async fn with_folder(
    app: AppHandle,
    f: impl FnOnce(&AppHandle) -> Result<(), String> + Send + 'static,
) -> Result<Status, AppError> {
    off_thread(move || {
        app.state::<RemoteState>().connect()?;
        f(&app)?;
        Ok(status(&app))
    })
    .await?
}

#[tauri::command]
pub async fn remote_folder_on(app: AppHandle) -> Result<Status, AppError> {
    sign_in_for_folder(&app).await?;
    with_folder(app, |a| folder::turn_on(a, None)).await
}

/// Adds this computer to the account for its photos, with a photo folder or without. A folder that waits for that goes on.
#[tauri::command]
pub async fn remote_folder_sign_in(app: AppHandle) -> Result<Status, AppError> {
    sign_in_for_folder(&app).await?;
    remote_status(app).await
}

/// Ends the sign-in that waits for the browser, and changes nothing else.
#[tauri::command]
pub async fn remote_folder_sign_in_cancel(app: AppHandle) -> Result<Status, AppError> {
    end_sign_in(&app);
    remote_status(app).await
}

fn end_sign_in(app: &AppHandle) {
    if let Some(signing) = app.state::<RemoteState>().signing.lock().unwrap().take() {
        signing.send_replace(true);
    }
}

#[tauri::command]
pub async fn remote_folder_off(app: AppHandle) -> Result<Status, AppError> {
    end_sign_in(&app);
    with_folder(app, folder::turn_off).await
}

#[tauri::command]
pub async fn remote_folder_choose(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Status, AppError> {
    app.state::<RemoteState>().connect()?;
    let Some(p) = pick_folder(window, "Where the photo folder goes").await? else {
        return remote_status(app).await;
    };
    with_folder(app, move |a| folder::choose(a, &p)).await
}

/// What becomes of the photos that are in the chosen folder already. `of`: the ones the page showed.
#[tauri::command]
pub async fn remote_folder_merge(
    app: AppHandle,
    what: folder::Merge,
    of: u32,
) -> Result<Status, AppError> {
    with_folder(app, move |a| folder::merge(a, what, of)).await
}

/// The person's answer to a question the page showed them.
#[tauri::command]
pub async fn remote_folder_answer(
    app: AppHandle,
    yes: bool,
    question: folder::Question,
) -> Result<Status, AppError> {
    with_folder(app, move |a| {
        folder::answer(a, yes, question);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn remote_folder_again(app: AppHandle) -> Result<Status, AppError> {
    with_folder(app, |a| {
        folder::again(a);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn remote_folder_open(app: AppHandle) -> Result<Status, AppError> {
    with_folder(app, folder::show_in_explorer).await
}

#[tauri::command]
pub async fn remote_folder_at_login(app: AppHandle, on: bool) -> Result<Status, AppError> {
    with_folder(app, move |a| folder::set_at_login(a, on)).await
}

// ---------------------------------------------------------------------------------------------
// The photos of the account, in the window
// ---------------------------------------------------------------------------------------------

/// Whether the person's plan has remote control and photo storage: the window shows the pages for them to nobody else. With it,
/// what the plan is called. None when the account could not be asked.
#[tauri::command]
pub async fn remote_included(app: AppHandle) -> Result<Option<stored::Included>, AppError> {
    let state = app.state::<RemoteState>();
    let account = app.state::<ConnectState>();
    if state.connect.is_some() {
        // Another computer may have taken remote control over. The window hears of it by itself.
        look_soon(&app);
    }
    let Some(connect) = &state.connect else {
        // This version has no remote control, and still shows the photos of the account and the name of the plan.
        let has = stored::included(&account).await;
        return Ok(has.map(|has| stored::Included {
            plan: has.plan,
            storage: has.storage,
            ..Default::default()
        }));
    };
    if account.origin() != connect.origin() {
        // A build for a test server is only ever given to someone who is to try it.
        return Ok(Some(stored::Included {
            computer: true,
            storage: true,
            ..Default::default()
        }));
    }
    Ok(stored::included(&account).await)
}

/// Where a photo is opened from.
enum Place {
    Here(PathBuf),
    CopyTo(PathBuf),
}

/// The app's own folder for photos from the account.
fn copies_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let home = app.path().home_dir();
    let home = home.map_err(|_| "Your home folder could not be found.")?;
    Ok(home.join(".editmamei").join("connect"))
}

/// The file that this photo is in the photo folder, downloaded if it was not. Without the folder, where a copy of it goes: the
/// app's own folder for photos from the account.
async fn place_of(app: &AppHandle, id: &str) -> Result<Place, AppError> {
    let (a, i) = (app.clone(), id.to_string());
    let there = off_thread(move || {
        let file = folder::place(&a, &i).map(|(file, _)| file);
        if file.as_ref().is_some_and(|f| !folder::bring(f)) {
            return Err("That photo could not be downloaded. Try again.".to_string());
        }
        if let Some(file) = file {
            return Ok(Place::Here(file));
        }
        let dir = private_dir(&copies_dir(&a)?)?;
        Ok(Place::CopyTo(local_path(&dir.to_string_lossy())?))
    });
    Ok(there.await??)
}

/// The system's file picker, for photos to add to the account. It answers the paths the person chose.
#[tauri::command]
pub async fn remote_stored_pick(window: tauri::WebviewWindow) -> Result<Vec<PathBuf>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    off_thread(move || {
        window
            .dialog()
            .file()
            .set_title("Add photos to your account")
            .add_filter("Photos", &policy::addable())
            .set_parent(&window)
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .collect()
    })
    .await
}

/// The app is closing: the open photos are kept if that goes quickly, and nothing may be left editing.
pub fn on_exit(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    // Quitting turns it off, also while an update waits for a password.
    let again = state.now.lock().unwrap().by_itself.is_installed();
    if !again {
        by_person(app);
    }
    // First, so that a waiting call does not start another engine.
    if let Some(q) = &state.now.lock().unwrap().quit {
        q.send_replace(true);
    }
    folder::stop(app);
    let until = Instant::now() + EXIT;
    while !state.is_off() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    cut_off(app);
}

/// The app ends now, whatever is still going on: the engine goes, and work that is not kept by now is on the person's list.
fn cut_off(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    let (engine, session) = {
        let mut now = state.now.lock().unwrap();
        ended(app, &mut now, Outcome::Stopped, None);
        (now.engine.take(), now.session.take())
    };
    if let Some(e) = engine {
        e.stop_now();
    }
    if let Some(s) = session {
        s.lost();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_later_notice_does_not_take_the_place_of_one_not_read_yet() {
        let mut now = Now::default();
        now.tell("One open photo was closed.".into());
        now.tell("The photo that was open is kept.".into());
        assert_eq!(
            now.kept.as_deref(),
            Some("One open photo was closed. The photo that was open is kept.")
        );
        assert_eq!(lost_text(1), "1 was not kept");
        assert_eq!(lost_text(2), "2 were not kept");
    }

    #[test]
    #[cfg(feature = "remote")]
    fn closing_the_window_ends_the_app_only_when_nothing_is_on() {
        for phase in [Phase::SignIn, Phase::Starting, Phase::On, Phase::Waiting] {
            assert!(goes_on(phase, false), "{phase:?}");
        }
        assert!(!goes_on(Phase::Off, false) && !goes_on(Phase::Stopping, false));
        assert!(goes_on(Phase::Off, true) && goes_on(Phase::Stopping, true));
        // Between two tries of the app itself it is still to come. After the last one it is off.
        let mut now = Now::default();
        let mine = now.by_itself.begin().unwrap();
        now.by_itself.failed(mine, true);
        assert!(goes_on(now.phase_ahead(), false));
        now.by_itself.failed(mine, false);
        assert!(!goes_on(now.phase_ahead(), false));
        now.by_itself.failed(mine, true);
        now.by_itself.by_person();
        assert!(!goes_on(now.phase_ahead(), false));
        now.phase = Phase::Stopping;
        assert!(!goes_on(now.phase_ahead(), false));
    }

    /// Connect decides whether the sign-in of the app is recent enough. Where it is not, there is no computer and no error, and
    /// the person signs in for it.
    #[tokio::test]
    async fn a_fresh_sign_in_adds_the_computer_and_an_older_one_does_not() {
        use crate::connect::tests::{fake, linked, unlinked};
        let f = fake().await;
        let (app, _) = linked(&f).await;
        let token = own_token(&app, &app).await.unwrap();
        f.state.lock().unwrap().devices = Some((
            200,
            json!({
                "device_id": "d1", "user": "u1", "issuer": app.origin(), "relay": "wss://relay.invalid/v1/connect",
                "grant_keys": [{ "kty": "EC", "crv": "P-256", "x": "x", "y": "y", "kid": "k1" }],
            }),
        ));
        let key = DeviceKey::generate().unwrap();
        let add = |what| enroll(&app, &token, what, &key);
        let (id, others) = add(For::Remote).await.unwrap().unwrap();
        assert_eq!((id.device_id.as_str(), others), ("d1", None));
        f.state.lock().unwrap().devices = Some((401, json!({ "error": "invalid_token" })));
        assert!(add(For::Photos).await.unwrap().is_none());
        f.state.lock().unwrap().devices = Some((403, json!({ "error": "plan" })));
        assert!(add(For::Remote).await.is_err());
        let bearer = format!("Bearer {token}");
        assert_eq!(f.state.lock().unwrap().devices_auth, vec![bearer; 3]);
        // Nobody signed in, or signed in to another Connect: that one's sign-in goes nowhere else.
        assert!(own_token(&unlinked(&f).0, &app).await.is_none());
        let other = fake().await;
        assert!(own_token(&app, &unlinked(&other).0).await.is_none());
    }

    #[tokio::test]
    async fn what_connect_says_about_too_many_computers_is_shown() {
        use crate::connect::tests::{fake, linked};
        const SAID: &str = "Too many new computers were added. Try again in a few days.";
        const GENERAL: &str = "Editmamei Connect did not add this computer. Try again.";
        let f = fake().await;
        let (app, _) = linked(&f).await;
        let token = own_token(&app, &app).await.unwrap();
        let key = DeviceKey::generate().unwrap();
        for (status, message, shown) in [
            (429, json!(SAID), SAID),
            (429, json!(format!(" {SAID}\n")), SAID),
            (429, json!("a".repeat(301)), GENERAL),
            (429, json!("Two\nlines"), GENERAL),
            (429, json!("Turned \u{202e}around"), GENERAL),
            (429, json!(""), GENERAL),
            (429, json!(7), GENERAL),
            (429, Value::Null, GENERAL),
            (503, json!(SAID), GENERAL),
        ] {
            let said = json!({ "error": "too_many", "message": message });
            f.state.lock().unwrap().devices = Some((status, said));
            let no = enroll(&app, &token, For::Remote, &key).await;
            assert_eq!(no.err().unwrap(), shown, "{status} {message}");
        }
    }

    /// Cancel at each step of adding a computer for the photo folder.
    #[tokio::test]
    async fn a_photo_folder_is_not_switched_on_after_cancel() {
        #[derive(Clone, Copy, PartialEq, Debug)]
        enum At {
            Own,
            SignIn,
            Add,
            Never,
        }
        for (at, has_own) in [
            (At::Own, true),
            (At::Own, false),
            (At::SignIn, false),
            (At::Add, false),
            (At::Never, true),
            (At::Never, false),
        ] {
            let (quit, quits) = watch::channel(false);
            let steps = Mutex::new(Vec::new());
            let step = |now: At| {
                steps.lock().unwrap().push(now);
                if now == at {
                    quit.send_replace(true);
                }
            };
            let own = async {
                step(At::Own);
                Ok(has_own.then_some(()))
            };
            let sign_in = || async {
                step(At::SignIn);
                tokio::task::yield_now().await;
                Ok("token".to_string())
            };
            let add = |token| {
                assert_eq!(token, "token");
                step(At::Add);
                async { Ok(()) }
            };
            let done = added_unless_stopped(quits, own, sign_in, add).await;
            let code = done.map_err(|e| e.code);
            let steps = steps.into_inner().unwrap();
            if at == At::Never {
                assert_eq!(code, Ok(()));
            } else {
                assert_eq!(code, Err("cancelled"), "{at:?}");
                assert_eq!(steps.last(), Some(&at), "nothing follows");
            }
        }
    }

    /// Says when it is ended, as the engine does.
    struct Fake<'a>(&'static str, &'a Mutex<Vec<String>>);

    impl Drop for Fake<'_> {
        fn drop(&mut self) {
            self.1.lock().unwrap().push(format!("{} ended", self.0));
        }
    }

    #[tokio::test]
    async fn remote_control_leaves_another_computer_only_for_an_engine_that_runs() {
        use crate::connect::tests::{fake, linked};
        let f = fake().await;
        let (app, _) = linked(&f).await;
        let token = own_token(&app, &app).await.unwrap();
        let key = DeviceKey::generate().unwrap();
        let mut said = answer();
        said["issuer"] = json!(app.origin());
        f.state.lock().unwrap().devices = Some((200, said));
        let asked = || f.state.lock().unwrap().devices_said.len();
        let add = async || {
            let added = enroll(&app, &token, For::Remote, &key).await?;
            Ok::<_, AppError>(added.unwrap().0.device_id)
        };
        let log = Mutex::new(Vec::new());
        let logged = || log.lock().unwrap().split_off(0);
        let fails = |_: u8| async { Err::<Fake, _>("It could not start.".to_string()) };
        let no = engine_first(|| 1, fails, add()).await;
        assert_eq!(no.err().unwrap().message, "It could not start.");
        assert_eq!(asked(), 0, "the other computer keeps remote control");

        let starts = |photos: u8| {
            let name = if photos == 1 { "first" } else { "second" };
            log.lock().unwrap().push(format!("{name} started"));
            async { Ok(Fake(name, &log)) }
        };
        let (id, engine) = engine_first(|| 1, starts, add()).await.unwrap();
        assert_eq!((id.as_str(), engine.0, asked()), ("d1", "first", 1));
        assert_eq!(logged(), ["first started"]);
        drop(engine);
        logged();

        // Refused, or stopped while the browser is open: no engine is left.
        f.state.lock().unwrap().devices = Some((403, json!({ "error": "plan" })));
        assert!(engine_first(|| 1, starts, add()).await.is_err());
        assert_eq!(logged(), ["first started", "first ended"]);
        let waits = std::future::pending::<Result<(), AppError>>();
        let stopped = engine_first(|| 1, starts, waits);
        let stopped = tokio::time::timeout(Duration::from_millis(20), stopped).await;
        assert!(stopped.is_err());
        assert_eq!(logged(), ["first started", "first ended"]);

        // Someone else signed in: the engine that knew the photos of the one before does not go on.
        let photos = Mutex::new(1);
        let someone_else = async {
            *photos.lock().unwrap() = 2;
            Ok(())
        };
        let ours = || *photos.lock().unwrap();
        let ((), engine) = engine_first(ours, starts, someone_else).await.unwrap();
        assert_eq!(engine.0, "second");
        assert_eq!(logged(), ["first started", "first ended", "second started"]);
    }

    #[tokio::test]
    async fn a_computer_that_is_added_again_keeps_its_key_and_says_what_for() {
        use crate::connect::tests::{fake, linked};
        let f = fake().await;
        let (app, _) = linked(&f).await;
        let token = own_token(&app, &app).await.unwrap();
        let mut said = answer();
        said["issuer"] = json!(app.origin());
        said["remote"] = json!(false);
        said["dropped"] = json!("Old PC");
        f.state.lock().unwrap().devices = Some((200, said));
        let key = DeviceKey::generate().unwrap();
        let add = |what| {
            let (app, token, key) = (&app, &token, &key);
            async move { enroll(app, token, what, key).await.unwrap().unwrap() }
        };
        let (first, others) = add(For::Photos).await;
        assert_eq!(first.place, Role::Photos);
        assert!(others.unwrap().contains("Old PC"));
        let (again, _) = add(For::Remote).await;
        assert!(first.key == key.to_text() && again.key == first.key);
        let sent = f.state.lock().unwrap().devices_said.clone();
        assert_eq!(sent[0]["for"], "photos");
        assert_eq!(sent[1].get("for"), None);
        assert_eq!(sent[0]["jwk"], sent[1]["jwk"]);
    }

    #[tokio::test]
    async fn the_account_hears_of_a_new_key_only_once_it_is_kept() {
        let (id, ..) = with_key(None, HOME).unwrap();
        let steps = Mutex::new(Vec::new());
        let step = |s: &'static str| steps.lock().unwrap().push(s);
        let asks = || async {
            step("asked");
            Ok(1)
        };
        let keeps = |_: &Identity| {
            step("kept");
            Ok(())
        };
        assert_eq!(kept_first(Some(&id), keeps, asks()).await, Ok(1));
        assert_eq!(steps.lock().unwrap().split_off(0), ["kept", "asked"]);
        let fails = |_: &Identity| Err("The keychain is locked.".to_string());
        assert!(kept_first(Some(&id), fails, asks()).await.is_err());
        assert!(steps.lock().unwrap().is_empty());
        // A key that is there already is not written again.
        assert_eq!(kept_first(None, keeps, asks()).await, Ok(1));
        assert_eq!(*steps.lock().unwrap(), ["asked"]);
    }

    #[test]
    fn a_key_is_used_again_after_a_lost_answer_and_made_anew_when_it_cannot_be_read() {
        let (first, key, new) = with_key(None, HOME).unwrap();
        assert!(new && first.key == key.to_text() && first.issuer == HOME);
        // No account is known to have it: nothing to forget, and no one whose photos these would be.
        assert_eq!((first.role(), first.place), (None, Role::Out));
        assert!(!first.was_another("u1"));
        let (again, key, new) = with_key(Some(first.clone()), HOME).unwrap();
        assert!(!new && again.key == first.key && key.to_text() == first.key);
        // One that cannot be read is no key. Whose computer it was still counts.
        let damaged = Identity {
            key: "nope".into(),
            ..identity_from(&answer(), HOME, &key).unwrap()
        };
        let (mended, key, new) = with_key(Some(damaged), HOME).unwrap();
        assert!(new && mended.key == key.to_text() && mended.key != first.key);
        assert_eq!(mended.place, Role::Out);
        assert!(mended.was_another("u2") && !mended.was_another("u1"));
    }

    #[test]
    fn what_the_account_says_counts_for_the_computer_it_was_said_of() {
        let id = identity_from(&answer(), HOME, &DeviceKey::generate().unwrap()).unwrap();
        let to = |device, place| id.clone().moved_to(device, place).map(|i| i.place);
        assert_eq!(to("d1", Role::Out), Some(Role::Out));
        assert_eq!(to("d1", Role::Photos), Some(Role::Photos));
        assert_eq!(to("d1", Role::Remote), None);
        // This one was added anew since the account was asked.
        assert_eq!(to("d0", Role::Out), None);
        let out = id.clone().moved_to("d1", Role::Out).unwrap();
        assert_eq!(out.role(), Some(Role::Out));
        // Taken back when the account has it after all.
        let back = out.moved_to("d1", Role::Remote).unwrap();
        assert!(back.place == Role::Remote && back.key == id.key);
    }

    #[test]
    fn remote_control_is_taken_from_another_computer_only_with_a_yes() {
        let person = |take_over| By::Person { take_over };
        for by in [By::Itself, person(false), person(true)] {
            assert_eq!(has_to_be_added(Some(Role::Remote), by), Ok(false));
        }
        for place in [None, Some(Role::Photos), Some(Role::Out)] {
            let code = |by| has_to_be_added(place, by).unwrap_err().code;
            assert_eq!(code(person(false)), "take_over", "{place:?}");
            assert_eq!(code(By::Itself), NOT_HERE, "{place:?}");
            assert_eq!(has_to_be_added(place, person(true)), Ok(true));
        }
    }

    #[test]
    fn an_entry_that_does_not_say_its_place_has_remote_control() {
        let key = DeviceKey::generate().unwrap();
        let id = identity_from(&answer(), HOME, &key).unwrap();
        let mut kept = serde_json::to_value(&id).unwrap();
        assert_eq!(kept["place"], "remote");
        kept.as_object_mut().unwrap().remove("place");
        let old: Identity = serde_json::from_value(kept).unwrap();
        assert_eq!(old.place, Role::Remote);
    }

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
    fn a_computer_has_a_name_people_know() {
        assert_eq!(name_from("STUDIO-PC"), "STUDIO-PC");
        assert_eq!(name_from("Studio.local\n"), "Studio");
        assert_eq!(name_from("localhost"), "My computer");
        assert_eq!(name_from(" "), "My computer");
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
    fn only_the_first_start_of_a_version_is_one_after_an_update() {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-version-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        // The folder and the file are not there yet: the version before this one may not have kept its name.
        let file = root.join("app").join(VERSION_FILE);
        assert!(first_start(&file, "0.13.0"));
        assert!(!first_start(&file, "0.13.0"));
        assert!(!first_start(&file, "0.13.0"));
        assert!(first_start(&file, "0.13.1"));
        assert!(!first_start(&file, "0.13.1"));
        // An older one that is put back is another version too.
        assert!(first_start(&file, "0.13.0"));
        // Where nothing can be kept, a start by Windows still counts as one.
        std::fs::write(root.join("not-a-folder"), "").unwrap();
        let nowhere = root.join("not-a-folder").join(VERSION_FILE);
        assert!(!first_start(&nowhere, "0.13.0"));
        assert!(without_window(Some(&nowhere), "0.13.0", || true));
        let taken = root.join("taken").join(VERSION_FILE);
        std::fs::create_dir_all(&taken).unwrap();
        assert!(!first_start(&taken, "0.13.0"));
        // A damaged one names no version, and is written again.
        for damaged in [&b""[..], &b"\xff\xfe"[..]] {
            std::fs::write(&file, damaged).unwrap();
            assert!(first_start(&file, "0.13.0"));
            assert!(!first_start(&file, "0.13.0"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_start_after_an_update_has_a_window_and_the_next_sign_in_has_none() {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-window-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let file = root.join(VERSION_FILE);
        let hidden = |version: &str, asked: bool| without_window(Some(&file), version, || asked);
        // The installer starts the new version with the words of the old one.
        assert!(!hidden("0.13.0", true));
        assert!(hidden("0.13.0", true));
        assert!(!hidden("0.13.0", false));
        // Opened by hand after an update: the next sign-in is a start by Windows all the same.
        assert!(!hidden("0.13.1", false));
        assert!(hidden("0.13.1", true));
        // Where the system says by itself what it started, no version is kept.
        assert!(without_window(None, "0.13.2", || true));
        assert!(!without_window(None, "0.13.2", || false));
        let _ = std::fs::remove_dir_all(&root);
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
    fn a_forgotten_computer_is_not_brought_back_by_an_older_answer() {
        let (mut now, at) = (Now::default(), Instant::now());
        let remote = Some(Role::Remote);
        assert_eq!(now.place_or(Some(Ok(remote)), at), remote);
        now.forgotten(true);
        assert_eq!(now.place_or(Some(Ok(remote)), at), None);
        // The key is still there: the keychain is asked again.
        now.forgotten(false);
        assert_eq!(now.place_or(Some(Ok(Some(Role::Out))), at), Some(Role::Out));
    }

    #[test]
    fn a_key_that_stays_does_not_hide_that_the_account_was_told() {
        let why =
            || "This computer's key could not be removed from the system keychain.".to_string();
        let told = key_left(true, why());
        assert_eq!(told.code, "key_left");
        assert!(told.message.contains("not in your account any more"));
        assert!(told.message.contains("key could not be removed"));
        // The account may still have it then.
        assert_eq!(key_left(false, why()), AppError::from(why()));
    }

    #[test]
    fn a_keychain_that_could_not_be_read_is_asked_again_and_an_empty_one_is_not() {
        let (mut now, at) = (Now::default(), Instant::now());
        let refused = || Some(Err("The system keychain could not be read.".to_string()));
        let remote = Some(Role::Remote);
        assert!(now.asks(at));
        assert_eq!(now.place_or(refused(), at), None);
        // Not each time the page is drawn.
        assert!(!now.asks(at + UNREAD_AGAIN - Duration::from_secs(1)));
        assert_eq!(now.place_or(None, at), None);
        let later = at + UNREAD_AGAIN;
        assert!(now.asks(later));
        assert_eq!(now.place_or(Some(Ok(remote)), later), remote);
        assert!(!now.asks(later + UNREAD_AGAIN));
        // One that fails after another said it changes nothing.
        assert_eq!(now.place_or(refused(), later), remote);
        // Once the app wrote a key there, it is asked at once.
        let mut now = Now::default();
        now.place_or(refused(), at);
        now.read_again();
        assert!(now.asks(at));
        // Nothing of an account there is an answer.
        assert_eq!(now.place_or(Some(Ok(None)), at), None);
        assert!(!now.asks(later));
    }

    #[test]
    fn a_folder_among_those_the_system_runs_is_never_shared() {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-startup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (startup, inside) = (root.join("Startup"), root.join("Startup").join("Inside"));
        let beside = root.join("Startup photos");
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::create_dir_all(&beside).unwrap();
        let all = [local_path(&startup.to_string_lossy()).unwrap()];
        for raw in [&startup, &inside] {
            let why = sharable_beside(raw, &all).unwrap_err();
            assert!(why.contains("when you sign in"), "{why}");
            assert!(sharable_beside(raw, &[]).is_ok());
        }
        assert!(sharable_beside(&beside, &all).is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[cfg(all(any(windows, target_os = "macos"), feature = "remote"))]
    fn a_folder_the_system_runs_at_sign_in_is_never_shared() {
        // The real one, only looked at. A new Mac account has none yet: the test above does not need it.
        let all = at_login::startup_folders();
        #[cfg(windows)]
        assert!(!all.is_empty(), "this account has a Startup folder");
        let Some(startup) = all.first() else { return };
        for raw in [
            startup.clone(),
            PathBuf::from(startup.to_string_lossy().to_uppercase()),
        ] {
            assert!(sharable(&raw).unwrap_err().contains("when you sign in"));
        }
        // A computer where it was chosen before does not turn on with it.
        let photos = std::env::temp_dir();
        let c = Choices {
            folders: vec![sharable(&photos).unwrap()],
            output: Some(startup.clone()),
            ..Choices::default()
        };
        assert!(shared_now(&c).is_err());
    }

    #[test]
    fn a_computer_that_was_set_up_before_keeps_photocraft_until_the_person_changes_it() {
        let old: Choices = serde_json::from_value(json!({ "folders": [] })).unwrap();
        let photos = sharable(&std::env::temp_dir()).unwrap();
        let shared = |c: Choices| {
            shared_now(&Choices {
                folders: vec![photos.clone()],
                output: Some(photos.clone()),
                ..c
            })
            .unwrap()
        };
        assert_eq!(shared(old).editor, EditorApp::Photocraft);
        // Chosen now, Photoshop comes with what is open there, unless the person says no.
        let new = |v: Value| shared(serde_json::from_value(v).unwrap());
        let all = new(json!({ "editor": "photoshop" }));
        assert!(all.editor == EditorApp::Photoshop && all.open_too);
        assert!(!new(json!({ "editor": "photoshop", "only_own": true })).open_too);
    }

    #[test]
    fn sharing_the_whole_home_folder_is_told_apart_from_a_folder_in_it() {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-home-{}", std::process::id()));
        let home = root.join("Users").join("sample");
        std::fs::create_dir_all(home.join("Pictures")).unwrap();
        let real = |p: &Path| local_path(&p.to_string_lossy()).unwrap();
        let held = |folders: &[&Path], output: Option<&Path>| {
            let c = Choices {
                folders: folders.iter().map(|p| real(p)).collect(),
                output: output.map(real),
                ..Choices::default()
            };
            holds_home(&c, &home)
        };
        let pictures = home.join("Pictures");
        assert_eq!(held(&[&pictures], Some(&pictures)), None);
        assert_eq!(held(&[&pictures, &home], None), Some(real(&home)));
        let above = root.join("Users");
        assert_eq!(held(&[&above], None), Some(real(&above)));
        // Finished photos are read back from there, so it counts as well.
        assert_eq!(held(&[&pictures], Some(&home)), Some(real(&home)));
        // A name that only begins the same.
        let other = root.join("Users").join("sam");
        std::fs::create_dir_all(&other).unwrap();
        assert_eq!(held(&[&other], None), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_refused_connection_is_tried_again_before_it_gives_up() {
        let mut t = Tries::default();
        for _ in 1..UNKNOWN_TRIES {
            assert!(matches!(next(&End::Unknown, None, &mut t), Next::Again(..)));
        }
        assert!(matches!(
            next(&End::Unknown, None, &mut t),
            Next::Stop(Some(_))
        ));
        // A good connection in between starts the count over.
        let mut t = Tries::default();
        for _ in 0..3 * UNKNOWN_TRIES {
            assert!(matches!(next(&End::Unknown, None, &mut t), Next::Again(..)));
            next(&End::Lost, Some(Duration::from_secs(1)), &mut t);
        }
    }

    #[test]
    fn it_waits_longer_each_time_and_starts_over_after_a_good_minute() {
        let mut t = Tries::default();
        let mut wait =
            |end: End, up: Option<u64>| match next(&end, up.map(Duration::from_secs), &mut t) {
                Next::Again(n, _) => n,
                stop => panic!("{stop:?}"),
            };
        assert_eq!([wait(End::Lost, None), wait(End::Lost, None)], [0, 1]);
        assert_eq!(wait(End::Lost, Some(60)), 2);
        assert_eq!(wait(End::Lost, Some(61)), 0);
        assert_eq!(wait(End::Blocked, None), 6);
        assert_eq!(wait(End::Off, None), 7);
    }

    #[test]
    #[cfg(feature = "remote")]
    fn closing_the_window_never_leaves_the_app_running_unseen() {
        for phase in [Phase::On, Phase::Waiting, Phase::Starting, Phase::SignIn] {
            assert_eq!(closing(phase, false, true, false), Closing::Hide);
            assert_eq!(closing(phase, false, false, false), Closing::Minimize);
            assert_eq!(closing(phase, false, true, true), Closing::Minimize);
        }
        for phase in [Phase::Off, Phase::Stopping] {
            assert_eq!(closing(phase, false, false, false), Closing::End);
            assert_eq!(closing(phase, true, true, false), Closing::Hide);
        }
    }

    #[test]
    fn what_the_account_decided_is_not_argued_with() {
        for end in [End::Removed, End::Replaced, End::TooOld, End::NoPlan] {
            let n = next(&end, Some(Duration::from_secs(5)), &mut Tries::default());
            assert!(matches!(n, Next::Stop(Some(_))), "{end:?}");
        }
        assert_eq!(
            next(&End::Asked, None, &mut Tries::default()),
            Next::Stop(None)
        );
    }

    #[test]
    fn a_refusal_names_pro_only_where_pro_is_what_is_missing() {
        assert!(not_in_plan(For::Remote).contains("comes with Editmamei Pro"));
        assert!(!not_in_plan(For::Photos).contains("Pro"));
        let Next::Stop(Some(stopped)) = next(&End::NoPlan, None, &mut Tries::default()) else {
            panic!("it goes on trying");
        };
        assert!(stopped.contains("comes with Editmamei Pro"));
        for said in [not_in_plan(For::Remote), not_in_plan(For::Photos), stopped] {
            assert!(said.contains("Your account shows your plan."), "{said}");
        }
    }

    /// Without the feature, as in the Linux releases, every command that would do something refuses.
    #[test]
    #[cfg(not(feature = "remote"))]
    fn it_does_nothing_in_a_build_without_it() {
        let s = RemoteState::default();
        assert!(s.connect().is_err());
        assert!(s.identity().is_err());
    }
}
