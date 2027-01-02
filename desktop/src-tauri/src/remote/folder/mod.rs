//! The person's photo storage as a folder on this computer: every photo is there as a file, and its bytes come when it is
//! opened. A change on either side is made on the other.
//!
//! - It is off until the person switches it on, and then on again at every start of the app, until they switch it off.
//! - It needs this computer to be in their account (`Identity`), and does not need remote control to be on.
//! - `plan` says what is to be done, `sync` does it, `shell` is Windows and `line` is the account.

mod bin;
mod line;
mod plan;
mod shell;
mod sync;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

use super::activity::write_own;
use super::hash;
use super::{
    CONNECT, Identity, RemoteState, at_login, is_in, login_name, own_file, sharable, update,
};
use crate::util::now_secs;
use line::Line;
use plan::{Ask, Base, Disk, Id, Why};
pub use shell::bring;
use shell::{Shell, idle, which};
use sync::{Done, Fail, Here, Sync};

pub use at_login::PHOTOS_FLAG as BACKGROUND;

const SETTINGS_FILE: &str = "photo-folder.json";
const KNOWN_FILE: &str = "photo-folder-known.json";
/// The folder's own name, where the person did not choose an empty one.
const FOLDER: &str = "Editmamei Photos";
/// How often the account is asked, and how often while someone is at the computer or photos are coming.
const POLL: Duration = Duration::from_secs(60);
const QUICK: Duration = Duration::from_secs(10);
/// For this long after the last touch of the keyboard or the mouse, or the last change, somebody may be waiting.
const NEAR: Duration = Duration::from_secs(5 * 60);
/// How often the folder is looked at, and how soon again while something is changing.
const LOOK: Duration = Duration::from_secs(5);
const SOON: Duration = Duration::from_secs(2);
/// Several things done at once are one look.
const SETTLE: Duration = Duration::from_secs(1);
/// How long it waits after each failure in a row, in seconds.
const AGAIN: [u64; 5] = [10, 30, 60, 120, 300];
/// How long ending it may take: a photo that is being read or marked is not left half way.
const ENDING: Duration = Duration::from_secs(20);
/// Files that did not go to the account, at most so many by name.
const LISTED: usize = 50;

// ---------------------------------------------------------------------------------------------
// What is kept
// ---------------------------------------------------------------------------------------------

/// The person's choices.
#[derive(Serialize, Deserialize, Default, Clone)]
struct Settings {
    #[serde(default)]
    on: bool,
    folder: Option<PathBuf>,
    /// Whose photos are in it.
    user: Option<String>,
    /// Whether it starts with Windows, once the person has said so. Until then it does.
    login: Option<bool>,
    /// The folders that were photo folders, the last one first.
    #[serde(default)]
    earlier: Vec<Earlier>,
}

/// A folder that is or was the photo folder of this person: what is in it can be theirs for as long as it is there.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Earlier {
    folder: PathBuf,
    user: String,
}

/// As many folders as are remembered.
const MAX_EARLIER: usize = 20;

impl Settings {
    /// `no`: they switched the entry off in Windows. Its mark goes with the entry when the folder is switched off, so it is
    /// kept here, or the next time on would start with Windows again.
    fn off(&mut self, no: bool) {
        self.on = false;
        if no {
            self.login = Some(false);
        }
    }

    /// The same, switched on with this folder for this person. `kept`: what was last known of one.
    fn turned_on(mut self, folder: &Path, user: &str, kept: &Kept) -> Self {
        self.remember(&kept.folder, &kept.user);
        self.remember(folder, user);
        Self {
            on: true,
            folder: Some(folder.into()),
            user: Some(user.into()),
            ..self
        }
    }

    /// Whose photos are in this folder now.
    fn remember(&mut self, folder: &Path, user: &str) {
        // On a drive that is not there now it can still be.
        let drive = |p: &Path| p.ancestors().last().is_some_and(Path::exists);
        self.earlier
            .retain(|e| e.folder != folder && (e.folder.exists() || !drive(&e.folder)));
        if !user.is_empty() {
            let (folder, user) = (folder.into(), user.into());
            self.earlier.insert(0, Earlier { folder, user });
            self.earlier.truncate(MAX_EARLIER);
        }
    }

    /// Whose folder it was says nothing about another one.
    fn choose(&mut self, folder: PathBuf) {
        if self.folder.as_ref() != Some(&folder) {
            if let (Some(was), Some(user)) = (self.folder.take(), self.user.take()) {
                self.remember(&was, &user);
            }
            self.user = None;
        }
        self.folder = Some(folder);
    }

    /// The files in it are one person's: they never go to the account of another who signed in since.
    fn is_theirs(&self, user: &str) -> Result<(), String> {
        let same = self.user.as_deref().is_none_or(|u| u == user);
        same.then_some(()).ok_or_else(|| OTHER.into())
    }
}

const OTHER: &str =
    "The photo folder is another account's. Switch it off, then on again with a new folder.";

/// What was last the same on both sides, for one folder and one person.
#[derive(Serialize, Deserialize, Default)]
struct Kept {
    user: String,
    folder: PathBuf,
    /// The folder on the disk that it was. None: the folder was switched on anew.
    is: Option<(u32, u64)>,
    /// The app that Windows was told of, for its icon.
    exe: Option<PathBuf>,
    base: Base,
}

impl Kept {
    /// What is known of this folder. Nothing, when it is of another one.
    fn of(self, user: &str, root: &Path) -> Result<Self, String> {
        if self.folder != root {
            return Ok(Self {
                user: user.into(),
                folder: root.into(),
                ..Self::default()
            });
        }
        // The settings say whose it is too, and can be lost.
        (self.user == user)
            .then_some(self)
            .ok_or_else(|| OTHER.into())
    }
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join(SETTINGS_FILE))
}

fn read<T: for<'a> Deserialize<'a> + Default>(path: Option<PathBuf>) -> T {
    let bytes = path.and_then(|p| std::fs::read(p).ok());
    bytes
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn settings(app: &AppHandle) -> Settings {
    read(settings_path(app))
}

fn save(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let saved = settings_path(app).map(|p| write_own(&p, s));
    matches!(saved, Some(Ok(())))
        .then_some(())
        .ok_or_else(|| "That choice could not be saved.".into())
}

/// The same for as long as the app signs in to the same place: a trial of the app has a folder of its own.
fn who() -> String {
    let of = Sha256::digest(CONNECT.unwrap_or_default());
    of[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// What is still known of a folder that was off for a while: only of the files that are in it. What is not there now was
/// not deleted by anyone.
fn still_there(mut base: Base, disk: &Disk) -> Base {
    let low = |s: &str| s.to_lowercase();
    let dirs: Vec<String> = disk.dirs.iter().map(|d| low(&d.file)).collect();
    base.dirs.retain(|_, d| dirs.contains(&low(&d.file)));
    let files: std::collections::HashSet<_> = disk
        .files
        .iter()
        .map(|f| (f.at.dir.as_deref().map(low), low(&f.at.file)))
        .collect();
    let known = &base.dirs;
    base.photos.retain(|_, k| {
        k.place(|a| known.get(a).map(|d| d.file.as_str()))
            .is_some_and(|at| files.contains(&at))
    });
    if disk.files.is_empty() {
        // Nothing can be lost or sent, so it can be the same as any storage.
        base.library = None;
    }
    base
}

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "snake_case")]
enum Stage {
    #[default]
    Off,
    /// Waiting for the person to finish in their browser. Nothing is on yet.
    SignIn,
    Starting,
    On,
    /// It could not go on. It tries again by itself.
    Waiting,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Gone from the folder. Do they go to the trash of the account?
    Trash,
    /// Gone from the account. Do they go from the folder?
    Remove,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Question {
    kind: Kind,
    count: usize,
    /// Which photos: a yes to these is no yes to as many others.
    of: u32,
}

/// Photos that are in the chosen folder already, before it is on. They go to the account only with the person's yes.
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
pub struct Found {
    photos: usize,
    bytes: u64,
    /// Which folder and photos: a yes to these is no yes to others.
    of: u32,
}

/// What the person wants done with them.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Merge {
    /// They go to the account.
    Add,
    /// They stay as they are, and the photo folder is a new one beside them.
    Inside,
    No,
}

#[derive(Serialize, Clone, PartialEq, Debug)]
struct Left {
    file: String,
    why: Why,
}

#[derive(Clone, PartialEq, Debug, Default)]
struct Live {
    stage: Stage,
    message: Option<String>,
    photos: usize,
    question: Option<Question>,
    found: Option<Found>,
    left: Vec<Left>,
    /// All of them, the ones not listed too.
    left_count: usize,
    /// Another number whenever the photos in the account are not what they were.
    rev: Option<u64>,
}

/// The folder as the window shows it.
#[derive(Serialize, Clone)]
pub struct Shown {
    stage: Stage,
    folder: PathBuf,
    message: Option<String>,
    photos: usize,
    question: Option<Question>,
    found: Option<Found>,
    left: Vec<Left>,
    left_count: usize,
    rev: Option<u64>,
    at_login: bool,
}

enum Word {
    /// Something was done in the folder.
    Nudge,
    Answer(bool, Question),
    Again,
    /// This computer was added to the account again: it has another name there from now on.
    Anew,
    Stop,
}

struct Run {
    quit: watch::Sender<bool>,
    say: Sender<Word>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
pub struct State {
    /// One of switching on and off at a time.
    turn: Mutex<()>,
    run: Mutex<Option<Run>>,
    live: Mutex<Live>,
    /// Which photo each file is, by its path in small letters.
    ids: Mutex<HashMap<String, Id>>,
    /// And where each photo is.
    files: Mutex<HashMap<Id, PathBuf>>,
}

fn state(app: &AppHandle) -> tauri::State<'_, RemoteState> {
    app.state::<RemoteState>()
}

/// Changes what is shown, and tells the window when it differs.
fn set(app: &AppHandle, f: impl FnOnce(&mut Live)) {
    let changed = {
        let state = state(app);
        let mut live = state.folder.live.lock().unwrap();
        let was = live.clone();
        f(&mut live);
        *live != was
    };
    if changed {
        update(app, |_| {});
    }
}

fn default_folder(app: &AppHandle) -> PathBuf {
    app.path().home_dir().unwrap_or_default().join(FOLDER)
}

pub fn shown(app: &AppHandle) -> Option<Shown> {
    let live = state(app).folder.live.lock().unwrap().clone();
    Some(Shown {
        stage: live.stage,
        folder: settings(app).folder.unwrap_or_else(|| default_folder(app)),
        message: live.message,
        photos: live.photos,
        question: live.question,
        found: live.found,
        left: live.left,
        left_count: live.left_count,
        rev: live.rev,
        at_login: starts_at_login(app),
    })
}

/// Whether this build has a photo folder at all.
pub const HERE: bool = true;

/// Whether the person has it switched on, whatever it does just now.
pub fn is_on(app: &AppHandle) -> bool {
    settings(app).on
}

/// Whether it is on now, and whether it asks something.
pub fn on_now(app: &AppHandle) -> (bool, bool) {
    let state = state(app);
    let live = state.folder.live.lock().unwrap();
    let on = !matches!(live.stage, Stage::Off | Stage::SignIn);
    (on, live.question.is_some() || live.found.is_some())
}

/// Where this photo of the account is in the folder, and the folder of its album.
pub fn place(app: &AppHandle, id: &str) -> Option<(PathBuf, Option<String>)> {
    let file = state(app).folder.files.lock().unwrap().get(id).cloned()?;
    let root = settings(app).folder?;
    let dir = file.parent().filter(|d| *d != root);
    let album = dir.and_then(|d| d.file_name());
    let album = album.map(|n| n.to_string_lossy().into_owned());
    Some((file, album))
}

/// The person signs in first, in their browser: this computer is not in their account yet.
pub fn signing_in(app: &AppHandle, on: bool) {
    set(app, |l| match (l.stage, on) {
        (Stage::Off, true) => l.stage = Stage::SignIn,
        (Stage::SignIn, false) => l.stage = Stage::Off,
        _ => {}
    });
}

/// The photo of the account that a file in the folder is.
pub fn origin(app: &AppHandle, file: &Path) -> Option<Id> {
    let state = state(app);
    let ids = state.folder.ids.lock().unwrap();
    ids.get(&file.to_string_lossy().to_lowercase()).cloned()
}

/// Finished photos are not saved in it, nor it among them: each would be sent as a new photo, or be in both.
pub fn overlaps(app: &AppHandle, output: &Path) -> bool {
    let s = settings(app);
    s.on && s
        .folder
        .is_some_and(|f| is_in(&f, output) || is_in(output, &f))
}

// ---------------------------------------------------------------------------------------------
// While it is on
// ---------------------------------------------------------------------------------------------

/// Saves what is known, not more often than it has to.
struct Keeper {
    app: AppHandle,
    file: Option<PathBuf>,
    kept: Kept,
    saved: Instant,
    unsaved: bool,
}

impl Keeper {
    fn keep(&mut self, base: &Base, now: bool) {
        self.unsaved = true;
        if now || self.saved.elapsed() > SOON {
            self.save(base);
        }
    }

    fn save(&mut self, base: &Base) {
        if !self.unsaved {
            return;
        }
        self.kept.base = base.clone();
        let done = self
            .file
            .as_ref()
            .is_some_and(|f| write_own(f, &self.kept).is_ok());
        self.unsaved = !done;
        self.saved = Instant::now();
        let root = &self.kept.folder;
        let path = |k: &plan::Known| {
            let dir = match &k.dir {
                None => root.clone(),
                Some(a) => root.join(&base.dirs.get(a)?.file),
            };
            Some(dir.join(&k.file))
        };
        let files: HashMap<Id, PathBuf> = base
            .photos
            .iter()
            .filter_map(|(id, k)| Some((id.clone(), path(k)?)))
            .collect();
        let ids = files
            .iter()
            .map(|(id, f)| (f.to_string_lossy().to_lowercase(), id.clone()));
        let state = state(&self.app);
        *state.folder.ids.lock().unwrap() = ids.collect();
        *state.folder.files.lock().unwrap() = files;
        set(&self.app, |l| l.photos = base.photos.len());
    }
}

struct Open {
    shell: Shell,
    line: Line,
    sync: Sync,
    keeper: Keeper,
}

const OTHER_STORAGE: &str =
    "Your account has a new photo storage, so the photo folder was turned off.";
const STILL_IN: &str = "The photos that were downloaded are still in it.";

const NOT_IN: &str = "This computer is not in your account any more, so the folder is not kept up to date. Nothing in it was deleted.";
const GONE: &str =
    "The photo folder is not where it was. Put it back, or switch it off and on again.";

fn identity(app: &AppHandle) -> Result<Identity, String> {
    let id = state(app).identity()?;
    if id.is_none() {
        // The account may have it after all. The next try hears of that.
        super::look_soon(app);
    }
    id.ok_or_else(|| NOT_IN.into())
}

/// Takes the folder up again as it was left.
fn open(
    app: &AppHandle,
    root: &Path,
    say: &Sender<Word>,
    quit: &watch::Receiver<bool>,
) -> Result<Open, String> {
    let identity = identity(app)?;
    settings(app).is_theirs(&identity.user)?;
    if sharable(root).as_deref() != Ok(root) {
        return Err(GONE.into());
    }
    let file = own_file(app, KNOWN_FILE);
    let mut kept = read::<Kept>(file.clone()).of(&identity.user, root)?;
    let is = which(root).ok_or(GONE)?;
    if kept.is.is_some_and(|i| i != is) {
        // Another folder with its name. Nobody deleted the photos that are not in this one.
        return Err(GONE.into());
    }
    let exe = std::env::current_exe().ok();
    let who = who();
    let ours = Shell::is_ours(root, &who);
    if !ours || kept.exe != exe {
        Shell::register(root, &who)?;
    }
    let mut anew = !ours || kept.is.is_none();
    let line = Line {
        connect: state(app).connect()?.clone(),
        identity,
        root: root.into(),
        quit: quit.clone(),
        known: None,
        library: None,
    };
    let from = line.clone();
    let fetch: shell::Fetch = Arc::new(move |id, size, take| from.read(id, size, take).is_ok());
    let nudge = |say: &Sender<Word>| {
        let say = say.clone();
        Box::new(move || drop(say.send(Word::Nudge)))
    };
    let mut shell = Shell::new(root)?;
    if shell.connect(fetch.clone(), nudge(say)).is_err() {
        // Windows lists it and does not have it as one any more.
        Shell::register(root, &who)?;
        shell.connect(fetch, nudge(say))?;
        anew = true;
    }
    if anew {
        kept.base = still_there(kept.base, &shell.look()?);
    }
    kept.is = Some(is);
    kept.exe = exe;
    let sync = Sync::new(kept.base.clone());
    let mut keeper = Keeper {
        app: app.clone(),
        file,
        kept,
        saved: Instant::now(),
        unsaved: true,
    };
    keeper.save(&sync.base);
    Ok(Open {
        shell,
        line,
        sync,
        keeper,
    })
}

/// How long after it was last asked the account is asked again. `quiet`: since anyone touched the computer, or anything changed.
fn pace(quiet: Duration) -> Duration {
    if quiet < NEAR { QUICK } else { POLL }
}

fn after(fails: usize) -> Duration {
    Duration::from_secs(AGAIN[fails.min(AGAIN.len() - 1)])
}

/// Waits for something to do, until then at most. `nudges`: something done in the folder counts too.
fn listen(words: &Receiver<Word>, wait: Duration, nudges: bool) -> Word {
    let mut until = Instant::now() + wait;
    loop {
        match words.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(Word::Nudge) if nudges => until = until.min(Instant::now() + SETTLE),
            Ok(Word::Nudge) => {}
            Ok(w) => return w,
            Err(RecvTimeoutError::Timeout) => return Word::Nudge,
            Err(RecvTimeoutError::Disconnected) => return Word::Stop,
        }
    }
}

/// A short mark of these photos, in whatever order.
fn of(ids: &[Id]) -> u32 {
    let mut ids: Vec<&str> = ids.iter().map(String::as_str).collect();
    ids.sort_unstable();
    let all = Sha256::digest(ids.join(" "));
    u32::from_be_bytes([all[0], all[1], all[2], all[3]])
}

fn question(ask: &Option<Ask>) -> Option<Question> {
    let (kind, ids) = match ask.as_ref()? {
        Ask::Trash(ids) => (Kind::Trash, ids),
        Ask::Remove(ids) => (Kind::Remove, ids),
    };
    Some(Question {
        kind,
        count: ids.len(),
        of: of(ids),
    })
}

fn show_done(app: &AppHandle, done: Done, rev: Option<u64>) {
    set(app, |l| {
        l.stage = Stage::On;
        l.rev = rev;
        l.message = None;
        l.photos = done.photos;
        l.question = question(&done.ask);
        l.left_count = done.left.len();
        let listed = done.left.iter().take(LISTED);
        l.left = listed
            .map(|(at, why)| Left {
                file: at.text(),
                why: *why,
            })
            .collect();
    });
}

fn waiting(app: &AppHandle, why: String) {
    set(app, |l| {
        l.stage = Stage::Waiting;
        l.message = Some(why);
    });
}

/// Until it is switched off, or the app ends.
fn work(
    app: AppHandle,
    root: PathBuf,
    say: Sender<Word>,
    words: Receiver<Word>,
    quit: watch::Receiver<bool>,
) {
    let mut fails = 0;
    loop {
        match open(&app, &root, &say, &quit) {
            Ok(o) => {
                fails = 0;
                match go_on(&app, o, &words) {
                    End::Stop => return,
                    End::Anew => continue,
                    End::Gone => waiting(&app, GONE.into()),
                    End::Other => match let_go(&app, &root) {
                        Ok(()) => return,
                        Err(why) => waiting(&app, why),
                    },
                }
            }
            Err(why) => waiting(&app, why),
        }
        if matches!(listen(&words, after(fails), false), Word::Stop) {
            return;
        }
        fails += 1;
    }
}

/// Whether a failure is the end of this folder as it was opened. A computer that is not in the account is no end: the folder waits,
/// and what is in it stays.
fn over(why: &Fail, gone: impl FnOnce() -> bool) -> Option<End> {
    match why {
        Fail::Stop => Some(End::Stop),
        Fail::Other => Some(End::Other),
        Fail::Later(_) if gone() => Some(End::Gone),
        _ => None,
    }
}

#[derive(PartialEq, Debug)]
enum End {
    Stop,
    /// To be taken up again at once.
    Anew,
    /// The folder is not there any more.
    Gone,
    /// The account has another storage now.
    Other,
}

/// Looks at both sides again and again.
fn go_on(app: &AppHandle, o: Open, words: &Receiver<Word>) -> End {
    let Open {
        mut shell,
        mut line,
        mut sync,
        mut keeper,
    } = o;
    let (mut fails, mut polled) = (0, None::<Instant>);
    let mut out = false;
    let mut changed = Instant::now();
    loop {
        let began = Instant::now();
        // Looked at again at each turn, so that it is asked at once when the person comes back to the computer.
        let pace = pace(idle().min(changed.elapsed()));
        let poll = polled.is_none_or(|t| t.elapsed() >= pace);
        let rev = line.known;
        let r = sync.round(&mut shell, &mut line, poll, now_secs(), &mut |b, now| {
            keeper.keep(b, now)
        });
        keeper.save(&sync.base);
        if r.is_err() {
            // It can have come to another question than the page shows.
            set(app, |l| l.question = sync.question());
        }
        if let Some(end) = r.as_ref().err().and_then(|f| over(f, || shell.is_gone())) {
            return end;
        }
        let more = shell.wishes();
        let (wait, nudges) = match r {
            Err(Fail::Out) => {
                out = true;
                super::is_out(app, &line.identity.device_id);
                waiting(app, NOT_IN.into());
                fails += 1;
                polled = None;
                (after(fails - 1), false)
            }
            Err(Fail::Later(why)) => {
                waiting(app, why);
                fails += 1;
                polled = None;
                (after(fails - 1), false)
            }
            Err(_) => (SOON, true),
            Ok(done) => {
                fails = 0;
                if poll && std::mem::take(&mut out) {
                    super::look_soon(app);
                }
                if poll {
                    polled = Some(Instant::now());
                }
                let soon = done.soon || more;
                if soon || line.known != rev {
                    changed = Instant::now();
                }
                show_done(app, done, line.known);
                // A folder that takes long to look at is looked at less often.
                let calm = LOOK.max(began.elapsed() * 20).min(POLL);
                (if soon { SOON } else { calm }, true)
            }
        };
        match listen(words, wait, nudges) {
            Word::Stop => return End::Stop,
            Word::Anew => return End::Anew,
            Word::Answer(yes, q) => {
                sync.answer(yes, q, &mut |b, now| keeper.keep(b, now));
                keeper.save(&sync.base);
            }
            Word::Again => {
                sync.again();
                polled = None;
            }
            Word::Nudge => {}
        }
    }
}

/// Switched off for good: what is known goes last. With it, another storage is found again after a crash. Without it while the
/// folder is still on, the photos in it would go to the account as new ones, without a question.
fn forget(
    off: impl FnOnce() -> Result<(), String>,
    leave: impl FnOnce() -> Option<String>,
    known: Option<&Path>,
) -> Result<Option<String>, String> {
    off()?;
    let said = leave();
    if let Some(f) = known {
        let _ = write_own(f, &Kept::default());
    }
    Ok(said)
}

/// The storage that the folder was the same as is gone, and its photos can be here alone. So nothing of the new one is taken for
/// a change: the folder is switched off, which keeps every photo that was downloaded, and what was known of it is forgotten. From
/// then on it is a folder with photos in it, which go to the account only with the person's yes. Called by its own thread.
fn let_go(app: &AppHandle, root: &Path) -> Result<(), String> {
    const BUSY: &str = "The photo folder is being changed.";
    let state = state(app);
    // Never waits for them: whoever has one of the two may be waiting for this thread to end.
    let _turn = state.folder.turn.try_lock().map_err(|_| BUSY)?;
    let mut run = state.folder.run.try_lock().map_err(|_| BUSY)?;
    let leave = || {
        // Nobody has to wait for the rest, however long it takes: the app can end at any point of it.
        *run = None;
        drop(run);
        leave(app)
    };
    let known = own_file(app, KNOWN_FILE);
    let said = forget(|| set_off(app, settings(app)), leave, known.as_deref())?;
    let here = found(root);
    let still = (here != Ok(None)).then(|| STILL_IN.to_string());
    let all = [Some(OTHER_STORAGE.to_string()), still, said];
    let message = all.into_iter().flatten().collect::<Vec<_>>().join(" ");
    set(app, |l| {
        *l = Live {
            message: Some(message),
            found: here.unwrap_or_default(),
            ..Live::default()
        }
    });
    Ok(())
}

fn start(app: &AppHandle, root: PathBuf) {
    let (say, words) = channel();
    let (quit, quits) = watch::channel(false);
    set(app, |l| {
        *l = Live {
            stage: Stage::Starting,
            ..Live::default()
        }
    });
    let (a, s) = (app.clone(), say.clone());
    let thread = std::thread::spawn(move || work(a, root, s, words, quits));
    *state(app).folder.run.lock().unwrap() = Some(Run { quit, say, thread });
}

/// Ends it, and leaves the folder as it is. Whether it has ended.
pub fn stop(app: &AppHandle) -> bool {
    let state = state(app);
    let mut run = state.folder.run.lock().unwrap();
    let Some(r) = run.as_ref() else { return true };
    r.quit.send_replace(true);
    let _ = r.say.send(Word::Stop);
    let until = Instant::now() + ENDING;
    while !r.thread.is_finished() {
        if Instant::now() > until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    *run = None;
    true
}

/// The app has started: the folder goes on if it was on.
pub fn resume(app: &AppHandle) {
    let state = state(app);
    let _turn = state.folder.turn.lock().unwrap();
    let s = settings(app);
    if let (true, Some(folder)) = (s.on, s.folder)
        && state.folder.run.lock().unwrap().is_none()
    {
        start(app, folder);
    }
}

// ---------------------------------------------------------------------------------------------
// What the person does
// ---------------------------------------------------------------------------------------------

fn is_empty(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut d| d.next().is_none())
}

/// Whether this folder was this person's photo folder before.
fn was_ours(app: &AppHandle, root: &Path, user: &str) -> bool {
    let kept: Kept = read(own_file(app, KNOWN_FILE));
    kept.user == user && kept.folder == root
}

/// Whether what is in it came from the account of someone else: it is not this person's to add to theirs. So is a folder in
/// one of theirs, and one that has theirs in it with anything left there.
fn was_others(kept: &Kept, s: &Settings, root: &Path, user: &str) -> bool {
    let others = |folder: &Path, of: &str| {
        !of.is_empty()
            && of != user
            && (is_in(root, folder) || (is_in(folder, root) && !is_empty(folder)))
    };
    if others(&kept.folder, &kept.user) {
        return true;
    }
    if let (Some(folder), Some(of)) = (&s.folder, &s.user)
        && others(folder, of)
    {
        return true;
    }
    // The last one first: what was someone else's before this very folder was this person's says nothing any more.
    s.earlier
        .iter()
        .take_while(|e| e.folder != root || e.user != user)
        .any(|e| others(&e.folder, &e.user))
}

/// The photos that would go to the account. None: there are none.
fn found(root: &Path) -> Result<Option<Found>, String> {
    let here = shell::photos_in(root).map_err(
        |_| "Some of what is in that folder could not be read. Try again, or choose another place.",
    )?;
    if here.is_empty() {
        return Ok(None);
    }
    let mut all = Sha256::new();
    all.update(root.to_string_lossy().as_bytes());
    let mut bytes = 0;
    for (path, size) in &here {
        all.update(path.to_string_lossy().as_bytes());
        all.update(size.to_le_bytes());
        bytes += size;
    }
    let of = all.finalize();
    Ok(Some(Found {
        photos: here.len(),
        bytes,
        of: u32::from_le_bytes([of[0], of[1], of[2], of[3]]),
    }))
}

/// What the person has to be asked before this folder is on. None: nothing. `ours`, `others`: it was the photo folder of this
/// person, or of another. `agreed`: the photos they said yes to.
fn to_ask(
    root: &Path,
    ours: bool,
    others: bool,
    agreed: Option<u32>,
) -> Result<Option<Found>, String> {
    if ours || is_empty(root) {
        return Ok(None);
    }
    if others {
        return Err(
            "The files in that folder are from another account. Choose another place.".into(),
        );
    }
    Ok(found(root)?.filter(|f| agreed != Some(f.of)))
}

/// Whether a folder that the person chose is the photo folder itself, and not one in it. Never one that holds all they have, and
/// one that is or holds a folder of `mixed` only when it was theirs before.
fn is_itself(root: &Path, ours: bool, home: Option<&Path>, mixed: &[PathBuf]) -> bool {
    !home.is_some_and(|h| is_in(h, root))
        && !is_mixed(root, ours, mixed)
        && (ours || is_empty(root) || found(root).is_ok_and(|f| f.is_some()))
}

fn is_mixed(root: &Path, ours: bool, mixed: &[PathBuf]) -> bool {
    !ours && mixed.iter().any(|m| is_in(m, root))
}

/// Whether the photo folder is a new one in the folder that the settings have, as `choose` would make it. A yes is to photos in that
/// very folder: with none there, it is a yes to nothing.
fn goes_inside(root: &Path, ours: bool, mixed: &[PathBuf], agreed: Option<u32>) -> bool {
    is_mixed(root, ours, mixed) && !(agreed.is_some() && found(root).is_ok_and(|f| f.is_some()))
}

/// Folders where everything a person has ends up, not only photos. Their folder for pictures is none of them.
fn mixed(app: &AppHandle) -> Vec<PathBuf> {
    let p = app.path();
    [p.document_dir(), p.desktop_dir(), p.download_dir()]
        .into_iter()
        .flatten()
        .filter_map(|d| crate::files::local_path(&d.to_string_lossy()).ok())
        .collect()
}

/// `agreed`: the photos in the folder that the person said may go to the account. With others in it, it stays off and the page asks.
pub fn turn_on(app: &AppHandle, agreed: Option<u32>) -> Result<(), String> {
    turn_on_at(app, agreed, false)
}

/// `inside`: a new folder in the chosen one is the photo folder.
fn turn_on_at(app: &AppHandle, agreed: Option<u32>, inside: bool) -> Result<(), String> {
    let state = state(app);
    state.connect()?;
    let _turn = state.folder.turn.lock().unwrap();
    if state.folder.run.lock().unwrap().is_some() {
        return Ok(());
    }
    set(app, |l| l.found = None);
    let id = state
        .identity()?
        .ok_or("Sign in first, so this computer is in your account.")?;
    let was = settings(app);
    let mut folder = was.folder.clone().unwrap_or_else(|| default_folder(app));
    let ours = was_ours(app, &folder, &id.user);
    let inside = inside || goes_inside(&folder, ours, &mixed(app), agreed);
    if inside {
        folder.push(FOLDER);
    }
    let made = match std::fs::create_dir(&folder) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(_) => return Err("The folder could not be made. Choose another place.".into()),
    };
    let ready = || {
        let root = sharable(&folder)?;
        let output = super::read_choices(app).output;
        if output.is_some_and(|o| is_in(&root, &o) || is_in(&o, &root)) {
            return Err(
                "Finished photos are saved there. Choose another place for one of the two."
                    .to_string(),
            );
        }
        if let Some(app) = shell::holder(&root, &who())? {
            return Err(format!(
                "{app} already keeps that folder, or one in it, in a cloud of its own. Turn that off there first, or choose another place."
            ));
        }
        let ours = was_ours(app, &root, &id.user);
        let others = was_others(&read(own_file(app, KNOWN_FILE)), &was, &root, &id.user);
        let asks = to_ask(&root, ours, others, agreed)?;
        if asks.is_some() {
            return Ok((root, ours, asks));
        }
        Shell::register(&root, &who())?;
        Ok((root, ours, None))
    };
    let (root, ours, asks) = ready().inspect_err(|_| {
        if made {
            let _ = std::fs::remove_dir(&folder);
        }
    })?;
    if asks.is_some() {
        if inside {
            // The answer is about this one.
            let mut s = was;
            s.choose(root);
            save(app, &s)?;
        }
        set(app, |l| l.found = asks);
        return Ok(());
    }
    let on = || {
        let known = own_file(app, KNOWN_FILE);
        let mut kept: Kept = read(known.clone());
        let s = was.clone().turned_on(&root, &id.user, &kept);
        if let Some(f) = known {
            // What is not in it now was not deleted by anyone. Of an empty folder nothing is known, whoever had it before.
            if ours {
                kept.is = None;
            } else {
                kept = Kept::default();
            }
            write_own(&f, &kept).map_err(|_| "That choice could not be saved.")?;
        }
        save(app, &s)
    };
    on().inspect_err(|_| {
        let _ = Shell::unregister(&who());
    })?;
    if was.login != Some(false) {
        // Without it the photos that are not downloaded could not be opened after the next start of Windows. The page has
        // the switch, and shows it off when this did not work.
        let _ = at_login::set(&entry_name(app), BACKGROUND, true);
    }
    start(app, root);
    Ok(())
}

/// The person's answer about the photos that were in the folder already.
pub fn merge(app: &AppHandle, what: Merge, of: u32) -> Result<(), String> {
    match what {
        Merge::Add => turn_on(app, Some(of)),
        Merge::Inside => turn_on_at(app, None, true),
        Merge::No => {
            set(app, |l| l.found = None);
            Ok(())
        }
    }
}

fn set_off(app: &AppHandle, mut s: Settings) -> Result<(), String> {
    s.off(at_login::switched_off(&entry_name(app)));
    save(app, &s)
}

/// After `set_off`, once nothing works in the folder any more. What Windows said against it.
fn leave(app: &AppHandle) -> Option<String> {
    let state = state(app);
    let _ = at_login::set(&entry_name(app), BACKGROUND, false);
    state.folder.ids.lock().unwrap().clear();
    state.folder.files.lock().unwrap().clear();
    Shell::unregister(&who()).err()
}

/// Photos that are only in the account leave the folder. What is on this computer stays, as ordinary files.
pub fn turn_off(app: &AppHandle) -> Result<(), String> {
    let state = state(app);
    let _turn = state.folder.turn.lock().unwrap();
    let s = settings(app);
    if !s.on {
        return Ok(());
    }
    if !stop(app) {
        return Err("The photo folder is still finishing something. Try again in a moment.".into());
    }
    set_off(app, s)?;
    let message = leave(app);
    set(app, |l| {
        *l = Live {
            message,
            ..Live::default()
        }
    });
    Ok(())
}

/// `picked`: a folder the person chose. The photos get one of their own in it, unless it is empty, was theirs before, or has
/// photos: those can go to the account too, and turning it on asks. In Documents, Desktop and Downloads they always get one.
pub fn choose(app: &AppHandle, picked: &Path) -> Result<(), String> {
    let state = state(app);
    let _turn = state.folder.turn.lock().unwrap();
    let mut s = settings(app);
    if s.on {
        return Err("Switch the photo folder off first.".into());
    }
    let real = sharable(picked)?;
    let user = state.identity()?.map(|i| i.user).unwrap_or_default();
    let home = app.path().home_dir().ok();
    let home = home.and_then(|h| crate::files::local_path(&h.to_string_lossy()).ok());
    let itself = is_itself(
        &real,
        was_ours(app, &real, &user),
        home.as_deref(),
        &mixed(app),
    );
    s.choose(if itself { real } else { real.join(FOLDER) });
    save(app, &s)?;
    set(app, |l| l.found = None);
    Ok(())
}

fn say(app: &AppHandle, word: Word) {
    if let Some(r) = &*state(app).folder.run.lock().unwrap() {
        let _ = r.say.send(word);
    }
}

pub fn answer(app: &AppHandle, yes: bool, to: Question) {
    say(app, Word::Answer(yes, to));
    set(app, |l| {
        if l.question == Some(to) {
            l.question = None;
        }
    });
}

/// Asks the account now, and tries again what it did not take, and what the Recycle Bin did not.
pub fn again(app: &AppHandle) {
    say(app, Word::Again);
}

/// This computer was added to the account. A folder that is on goes on as that.
pub fn anew(app: &AppHandle) {
    say(app, Word::Anew);
}

pub fn show_in_explorer(app: &AppHandle) -> Result<(), String> {
    let s = settings(app);
    let folder = s
        .folder
        .filter(|_| s.on)
        .ok_or("The photo folder is off.")?;
    tauri_plugin_opener::open_path(&folder, None::<&str>)
        .map_err(|_| "The folder could not be opened.".into())
}

// ---------------------------------------------------------------------------------------------
// When the person signs in to Windows
// ---------------------------------------------------------------------------------------------

fn entry_name(app: &AppHandle) -> String {
    format!("{} photos", login_name(app))
}

/// It starts the app without a window.
pub fn starts_at_login(app: &AppHandle) -> bool {
    settings(app).on && at_login::is_on(&entry_name(app), BACKGROUND) == Some(true)
}

pub fn set_at_login(app: &AppHandle, on: bool) -> Result<(), String> {
    let state = state(app);
    let _turn = state.folder.turn.lock().unwrap();
    let mut s = settings(app);
    if on && !s.on {
        return Err("Switch the photo folder on first.".into());
    }
    at_login::set(&entry_name(app), BACKGROUND, on)?;
    s.login = Some(on);
    save(app, &s)
}

/// The app is being removed from this computer: Windows shows an ordinary folder again.
pub fn on_uninstall() {
    let _ = Shell::unregister(&who());
}

#[cfg(test)]
mod tests;
