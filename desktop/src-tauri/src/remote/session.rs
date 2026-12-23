//! The calls of one stretch of remote control, from "on" to "off": taken from the line, run one at a time in the editor,
//! answered on the connection they came on. It knows which open photos have work that is in no file yet, so that none of
//! it goes without the person hearing of it.

use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::activity::Outcome;
use super::documents::{self, Open};
use super::engine::{CallEnd, LAST_CHANCE};
use super::jws::Grant;
use super::link;
use super::policy::{self, Decision, Shared};

/// How long asking the editor what is open may take.
const ASK: Duration = Duration::from_secs(10);
/// How long a running step has to end once remote control is off, so that work on the open photos can be kept.
const OFF_WITH_WORK: Duration = Duration::from_secs(15);
/// The same when there is nothing to keep.
const OFF: Duration = Duration::from_secs(5);
/// How long the calls have to end once remote control does: a stopped step, then turned off, then a look at what is open.
pub const ENDING: Duration =
    Duration::from_secs(LAST_CHANCE.as_secs() + OFF_WITH_WORK.as_secs() + ASK.as_secs() + 3);
/// How long keeping the open photos may take, for all of them.
pub const KEEPING: Duration = Duration::from_secs(60);

/// What does the edits: the engine, or a stand-in under test.
pub trait Editor: Send + Sync + 'static {
    fn alive(&self) -> bool;
    /// Ends it, and with it every photo open in it.
    fn stop(&self);
    /// Runs one call. `off`: how long it may still take once `quit` resolves.
    fn call(
        &self,
        verb: &str,
        args: Map<String, Value>,
        ms: u64,
        off: Duration,
        stop: impl Future<Output = ()> + Send,
        quit: impl Future<Output = ()> + Send,
    ) -> impl Future<Output = CallEnd> + Send;
    /// What is open: what the editor calls each photo, and its name.
    fn documents(
        &self,
        within: Duration,
    ) -> impl Future<Output = Option<Vec<(String, String)>>> + Send;
    /// Saves an open photo with its layers as a new file.
    fn keep(
        &self,
        document: &str,
        file: &Path,
        within: Duration,
    ) -> impl Future<Output = bool> + Send;
}

/// The app around it.
pub trait Host: Send + Sync + 'static {
    type Editor: Editor;
    /// The call a grant allows, if it is good, for this computer, and not used before.
    fn check(&self, grant: &str, id: &str) -> Option<Grant>;
    fn start_editor(&self) -> impl Future<Output = Result<Arc<Self::Editor>, String>> + Send;
    /// A new editor is in use.
    fn holds(&self, editor: &Arc<Self::Editor>);
    fn began(&self, grant: &Grant, stop: &Arc<watch::Sender<bool>>);
    fn about(&self, about: String);
    fn ended(&self, outcome: Outcome, ms: u64);
    /// An open photo was kept in this file.
    fn saved(&self, file: &str, ms: u64);
    /// Copies photo `id` of the person's account here, unless it is here already. Its file.
    fn fetch(&self, id: &str) -> impl Future<Output = Result<PathBuf, String>> + Send;
    /// The photo of the account that this file is, or was made from.
    fn origin(&self, file: &Path) -> Option<String>;
    /// `file` was made from photo `id` of the account.
    fn made_from(&self, file: &Path, id: &str);
    /// Sends a finished photo to the account while the calls go on. Its id there. `from`: the photo of the account it was
    /// made from.
    fn send(&self, file: &Path, from: Option<&str>) -> Result<String, String>;
    /// So many open photos closed with work on them that was not kept. It has to last: nobody may be looking now.
    fn lost(&self, photos: usize);
    /// Something about the open photos that the person has to know.
    fn tell(&self, text: String);
}

pub struct Call {
    id: String,
    grant: Grant,
    /// The connection it came on. Its answer goes on no other.
    on: u64,
    stop: Arc<watch::Sender<bool>>,
}

/// The photos that are open, as AI apps know them, and those of them with work that is in no layered file.
#[derive(Default)]
struct Photos {
    open: Open,
    unsaved: HashSet<u32>,
    /// Those with work that is in no file at all, not even a flat one.
    unexported: HashSet<u32>,
    /// The photo of the person's account that an open one was made from.
    origins: HashMap<u32, String>,
}

impl Photos {
    /// They are closed. How many had work that was not kept.
    fn lose(&mut self) -> usize {
        self.open.clear();
        self.unexported.clear();
        self.origins.clear();
        std::mem::take(&mut self.unsaved).len()
    }
}

pub struct Session<H: Host> {
    pub host: H,
    shared: Shared,
    editor: Mutex<Option<Arc<H::Editor>>>,
    photos: Mutex<Photos>,
    /// Which connection is open; 0 is none.
    open: AtomicU64,
    out: mpsc::Sender<String>,
    calls: Mutex<HashMap<String, Arc<watch::Sender<bool>>>>,
    running: Mutex<Option<String>>,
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

/// Adds to an answer what became of the copy for the person's account. `id`: empty when none was sent.
fn say_sent(r: &mut Value, text: &str, id: &str) {
    if !r["content"].is_array() {
        r["content"] = json!([]);
    }
    if let Some(c) = r["content"].as_array_mut() {
        c.push(json!({ "type": "text", "text": text }));
    }
    if !id.is_empty() {
        if !r["structuredContent"].is_object() {
            r["structuredContent"] = json!({});
        }
        r["structuredContent"]["sent_to_account"] = format!("storage:{id}").into();
    }
}

fn failed(r: &Value) -> bool {
    r["isError"] == true
}

impl<H: Host> Session<H> {
    pub fn new(
        host: H,
        shared: Shared,
        editor: Arc<H::Editor>,
        out: mpsc::Sender<String>,
        quit: watch::Receiver<bool>,
    ) -> Self {
        Self {
            host,
            shared,
            editor: Mutex::new(Some(editor)),
            photos: Mutex::default(),
            open: AtomicU64::new(0),
            out,
            calls: Mutex::default(),
            running: Mutex::default(),
            quit,
        }
    }

    /// Connection number `line` is open.
    pub fn up(&self, line: u64) {
        self.open.store(line, Ordering::SeqCst);
    }

    /// The connection is gone, and with it everyone who asked: what has not started does not start. The edit that is
    /// running finishes.
    pub fn down(&self) {
        self.open.store(0, Ordering::SeqCst);
        let running = self.running.lock().unwrap().clone();
        for (id, stop) in self.calls.lock().unwrap().iter() {
            if Some(id) != running.as_ref() {
                stop.send_replace(true);
            }
        }
    }

    /// A call has arrived: checked at once, while its grant is fresh, then queued.
    pub fn take(&self, id: String, grant: &str, queue: &mpsc::Sender<Call>) {
        let on = self.open.load(Ordering::SeqCst);
        let Some(grant) = self.host.check(grant, &id) else {
            let why = "This computer did not accept the request. Check that its clock is right.";
            self.say(on, error_text(&id, "bad_grant", why));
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
            let why = "The computer is busy with other edits. Wait for one to finish.";
            self.say(on, error_text(&id, "busy", why));
        }
    }

    pub fn cancel(&self, id: &str) {
        if let Some(stop) = self.calls.lock().unwrap().get(id) {
            stop.send_replace(true);
        }
    }

    fn say(&self, on: u64, text: String) {
        if on != 0 && self.open.load(Ordering::SeqCst) == on {
            // Full only if the line is stuck, and then it is about to end.
            let _ = self.out.try_send(text);
        }
    }

    fn off(&self) -> bool {
        *self.quit.borrow()
    }

    /// The editor in use, started again if it has ended.
    async fn editor(&self) -> Result<Arc<H::Editor>, String> {
        let have = self.editor.lock().unwrap().clone();
        if let Some(e) = have.filter(|e| e.alive()) {
            return Ok(e);
        }
        self.lost();
        let e = self.host.start_editor().await?;
        *self.editor.lock().unwrap() = Some(e.clone());
        self.host.holds(&e);
        Ok(e)
    }

    /// The editor ended while remote control stays on: the photos in it are closed. The person hears of work that went
    /// with them.
    pub fn lost(&self) -> bool {
        let n = self.photos.lock().unwrap().lose();
        self.tell_lost(n);
        n > 0
    }

    fn tell_lost(&self, n: usize) {
        let what = match n {
            0 => return,
            1 => "One open photo was".to_string(),
            _ => format!("{n} open photos were"),
        };
        self.host.lost(n);
        self.host.tell(format!(
            "{what} closed without being kept, because the editing engine stopped."
        ));
    }

    /// An AI app is closing a photo. Work on it that was never saved is kept as a new file first: words in a photo may
    /// have talked the app into it. What stands in the way of closing it, if anything.
    async fn keep_before_closing(
        &self,
        editor: &H::Editor,
        args: &Map<String, Value>,
        within: Duration,
    ) -> Result<(), String> {
        let work = {
            let photos = self.photos.lock().unwrap();
            // One that is not open is answered by the call itself.
            let place = photos.open.aim(&mut args.clone()).ok().flatten();
            place
                .and_then(|p| Some((p, *photos.open.names().get(p)?)))
                .filter(|(_, id)| photos.unexported.contains(id))
        };
        let Some((place, id)) = work else {
            return Ok(());
        };
        if !self.shared.allow.save {
            self.host.lost(1);
            self.host.tell(
                "An AI app closed a photo with edits that were not saved, because Save is switched off."
                    .into(),
            );
            return Ok(());
        }
        const NO: &str = "This photo has edits that are not saved, and they could not be kept. It is still open: export it, then close it.";
        let began = Instant::now();
        let open = editor.documents(ASK).await.ok_or(NO)?;
        let (document, name) = open.get(place).ok_or(NO)?;
        let file = policy::unfinished_file(name, &self.shared.output).ok_or(NO)?;
        if !editor.keep(document, &file, within).await {
            return Err(NO.into());
        }
        documents::kept(id, &file);
        self.belongs(id, &file);
        {
            let mut photos = self.photos.lock().unwrap();
            photos.unsaved.remove(&id);
            photos.unexported.remove(&id);
        }
        let name = file
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        self.host.saved(&name, began.elapsed().as_millis() as u64);
        Ok(())
    }

    /// Work on open photo `id` is in this file now: if the photo came from the account, so did the file.
    fn belongs(&self, id: u32, file: &Path) {
        let from = self.photos.lock().unwrap().origins.get(&id).cloned();
        if let Some(from) = from {
            self.host.made_from(file, &from);
        }
    }

    /// A finished photo goes to the person's account when it came from there, or when the app asked for it. What to add
    /// to the answer, and its id there.
    fn send_on(&self, file: &Path, photo: Option<u32>, asked: bool) -> Option<(String, String)> {
        let from = photo.and_then(|id| self.photos.lock().unwrap().origins.get(&id).cloned());
        if !asked && from.is_none() {
            return None;
        }
        let not = |why: &str| {
            let text = format!("The file is saved on this computer only. {why}");
            Some((text, String::new()))
        };
        if !self.shared.allow.send {
            return not(
                "Sending finished photos to the person's account is switched off there. The person can switch it on under Remote control in Editmamei Desktop.",
            );
        }
        if file
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("psd"))
        {
            return not(
                "A file with layers is not sent to their account: export a .jpg, .png, .webp or .tif for that.",
            );
        }
        match self.host.send(file, from.as_deref()) {
            Ok(id) => Some((
                "It is also on its way to the person's account, where they can download it.".into(),
                id,
            )),
            Err(why) => not(&why),
        }
    }

    /// A call names a photo that is closed, and its edits were kept: where to go on. Nothing when the file is gone or is
    /// not where an AI app may read.
    fn kept_copy(&self, args: &Map<String, Value>) -> Option<String> {
        let file = documents::kept_in(args)?;
        let file = self.shared.real_within(&file.to_string_lossy()).ok()?;
        Some(format!(
            "That photo is closed, but its edits were kept, with their layers, in \"{}\". Open that file with open_photo and go on from there. Do not do the edits again.",
            file.to_string_lossy()
        ))
    }

    /// Runs one call: what to answer, and how it went.
    async fn run(&self, call: &Call) -> (String, Outcome) {
        let result = |r: &Value| json!({ "t": "result", "id": call.id, "result": r }).to_string();
        let early = || {
            let why = "Canceled before it started.";
            (error_text(&call.id, "canceled", why), Outcome::Stopped)
        };
        // Resolves when this call is stopped, or remote control turned off.
        let ended = || {
            let (mut stop, mut quit) = (call.stop.subscribe(), self.quit.clone());
            async move {
                tokio::select! {
                    _ = link::asked(&mut stop) => {}
                    _ = link::asked(&mut quit) => {}
                }
            }
        };
        let (verb, args) = (call.grant.verb.clone(), call.grant.args.clone());
        let asks_to_send = args.get(policy::SEND) == Some(&Value::Bool(true));
        let mut ms = call.grant.ms;
        let decide = |verb: String, args: Map<String, Value>| {
            let shared = self.shared.clone();
            async {
                tokio::task::spawn_blocking(move || policy::decide(&verb, &args, &shared))
                    .await
                    .unwrap_or_else(|_| Err("That could not be checked.".into()))
            }
        };
        let mut decided = decide(verb.clone(), args.clone()).await;
        if let Ok(Decision::Fetch { field, id }) = decided {
            self.host.about("a photo from your account".into());
            let (began, within) = (Instant::now(), Duration::from_millis(ms / 3 * 2));
            let file = tokio::select! {
                biased;
                _ = ended() => return early(),
                f = tokio::time::timeout(within, self.host.fetch(&id)) => f.unwrap_or_else(|_| {
                    Err("Copying the photo to this computer took too long. Its connection may be slow: try again.".into())
                }),
            };
            decided = match file {
                Err(why) => return (result(&refusal(&why)), Outcome::Failed),
                // Held to the same rules as any other file from here on.
                Ok(f) => {
                    let mut args = args;
                    args.insert(field, f.to_string_lossy().into());
                    decide(verb, args).await
                }
            };
            ms = ms
                .saturating_sub(began.elapsed().as_millis() as u64)
                .max(1_000);
        }
        let (verb, mut args, about) = match decided {
            Err(why) => return (result(&refusal(&why)), Outcome::Refused),
            Ok(Decision::Answer(v)) => return (result(&v), Outcome::Done),
            Ok(Decision::Run { verb, args, about }) => (verb, args, about),
            Ok(Decision::Fetch { .. }) => {
                let why = "That photo could not be copied to this computer.";
                return (result(&refusal(why)), Outcome::Failed);
            }
        };
        self.host.about(about);
        let editor = tokio::select! {
            biased;
            _ = ended() => return early(),
            e = self.editor() => match e {
                Ok(e) => e,
                Err(why) => return (error_text(&call.id, "engine", &why), Outcome::Failed),
            },
        };
        if verb == "close_photo" {
            let (began, within) = (Instant::now(), Duration::from_millis(ms / 2));
            tokio::select! {
                biased;
                _ = ended() => return early(),
                r = self.keep_before_closing(&editor, &args, within) => if let Err(why) = r {
                    return (result(&refusal(&why)), Outcome::Failed);
                },
            }
            ms = ms
                .saturating_sub(began.elapsed().as_millis() as u64)
                .max(1_000);
        }
        let (mut place, mut photo, mut work) = (None, None, false);
        {
            let mut photos = self.photos.lock().unwrap();
            if policy::names_a_photo(&verb) {
                match photos.open.aim(&mut args) {
                    Ok(p) => place = p,
                    Err(why) => {
                        drop(photos);
                        let why = self.kept_copy(&args).unwrap_or(why);
                        return (result(&refusal(&why)), Outcome::Failed);
                    }
                }
                photo = place.and_then(|p| photos.open.names().get(p).copied());
            }
            // Nothing stands between this and the call. Whoever asked may have gone while the editor started.
            let gone = self.open.load(Ordering::SeqCst) != call.on;
            if gone || *call.stop.borrow() || self.off() {
                return early();
            }
            // Before it runs: one that is cut off, or fails, may have been done in part.
            if let Some(id) = photo.filter(|_| policy::edits(&verb)) {
                photos.unsaved.insert(id);
                photos.unexported.insert(id);
            }
            work |= !photos.unsaved.is_empty();
        }
        let file = args
            .get("file_path")
            .and_then(Value::as_str)
            .map(PathBuf::from);
        let saved = verb == "export_photo";
        let layered = saved
            && args["file_path"]
                .as_str()
                .is_some_and(|f| f.to_ascii_lowercase().ends_with(".psd"));
        let (mut stop, mut quit) = (call.stop.subscribe(), self.quit.clone());
        let end = editor
            .call(
                &verb,
                args,
                ms,
                if work { OFF_WITH_WORK } else { OFF },
                async move { link::asked(&mut stop).await },
                async move { link::asked(&mut quit).await },
            )
            .await;
        if let (CallEnd::Done(r), Some(id)) = (&end, photo)
            && saved
            && !failed(r)
        {
            let mut photos = self.photos.lock().unwrap();
            photos.unexported.remove(&id);
            if layered {
                photos.unsaved.remove(&id);
            }
        }
        let had = self.photos.lock().unwrap().open.names();
        let names = self.settle(&editor, &verb, place).await;
        let went_well = matches!(&end, CallEnd::Done(r) if !failed(r));
        // A photo that opens goes at the end.
        if let (true, "open_photo", Some(file), Some(id)) =
            (went_well, verb.as_str(), &file, names.last())
            && !had.contains(id)
            && let Some(from) = self.host.origin(file)
        {
            self.photos.lock().unwrap().origins.insert(*id, from);
        }
        let mut sent = None;
        if let (true, true, Some(file)) = (went_well, saved, &file) {
            if let Some(id) = photo {
                self.belongs(id, file);
            }
            sent = self.send_on(file, photo, asks_to_send);
        }
        // When it was turned off, what became of the photos is said once, at the end.
        let gone = !editor.alive() && !self.off();
        let lost = gone && self.lost();
        let more = if lost {
            " Work on them that was not saved is gone."
        } else {
            ""
        };
        match end {
            CallEnd::Done(_) if gone => {
                let why = format!(
                    "The step was done, but the editing engine stopped after it. The photos that were open are closed.{more}"
                );
                (error_text(&call.id, "failed", &why), Outcome::Failed)
            }
            CallEnd::Done(mut r) => {
                documents::rename(&mut r, &names);
                if let Some((text, id)) = sent {
                    say_sent(&mut r, &text, &id);
                }
                if !self.shared.allow.preview {
                    policy::words_only(&mut r);
                }
                let text = result(&r);
                if text.len() > link::MAX_OUT {
                    let why = "The answer is too large to send. Ask for a smaller preview.";
                    return (error_text(&call.id, "failed", why), Outcome::Failed);
                }
                let outcome = if failed(&r) {
                    Outcome::Failed
                } else {
                    Outcome::Done
                };
                (text, outcome)
            }
            CallEnd::Failed(why) => {
                let closed = if gone {
                    " The photos that were open are closed."
                } else {
                    ""
                };
                let why = format!("{why}{closed}{more}");
                (error_text(&call.id, "failed", &why), Outcome::Failed)
            }
            CallEnd::Stopped { kept } => {
                let why = if kept && editor.alive() {
                    "The step that was running may have been done; the photo is still open.".into()
                } else {
                    format!("The photos that were open are closed.{more}")
                };
                (error_text(&call.id, "canceled", &why), Outcome::Stopped)
            }
        }
    }

    /// Finds out what is open after a call, and gives the numbers to read its result with.
    async fn settle(&self, editor: &H::Editor, verb: &str, place: Option<usize>) -> Vec<u32> {
        let before = self.photos.lock().unwrap().open.names();
        let looks = !policy::edits(verb) && !["open_photo", "close_photo"].contains(&verb);
        if looks || !editor.alive() {
            return before;
        }
        let Some(open) = editor.documents(ASK).await else {
            // Not knowing what is open, nothing more is done with it.
            editor.stop();
            return before;
        };
        let closed = place.filter(|_| verb == "close_photo" && open.len() < before.len());
        let mut photos = self.photos.lock().unwrap();
        photos.open.settle(open.len(), closed);
        let now = photos.open.names();
        if let Some(id) = closed.and_then(|p| before.get(p)) {
            photos.unsaved.remove(id);
            photos.unexported.remove(id);
        }
        let had = photos.unsaved.len();
        if photos.unsaved.iter().any(|id| !now.contains(id)) {
            // Which is which is not known any more: each may be the one with work on it.
            photos.unsaved = now.iter().copied().collect();
            photos.unexported = photos.unsaved.clone();
        }
        let gone = had.saturating_sub(photos.unsaved.len());
        drop(photos);
        self.tell_lost(gone);
        if closed.is_some() { before } else { now }
    }

    /// The calls, one at a time and in order.
    pub async fn work(self: Arc<Self>, mut queue: mpsc::Receiver<Call>) {
        while let Some(call) = queue.recv().await {
            *self.running.lock().unwrap() = Some(call.id.clone());
            if !*call.stop.borrow() && !self.off() {
                let began = Instant::now();
                self.host.began(&call.grant, &call.stop);
                let (text, outcome) = tokio::select! {
                    r = self.run(&call) => r,
                    _ = stay_awake() => unreachable!("it has no end"),
                };
                self.host.ended(outcome, began.elapsed().as_millis() as u64);
                self.say(call.on, text);
            } else {
                let why = "Canceled before it started.";
                self.say(call.on, error_text(&call.id, "canceled", why));
            }
            *self.running.lock().unwrap() = None;
            self.calls.lock().unwrap().remove(&call.id);
        }
    }

    /// Remote control is ending, and nothing more comes in: what waits does not start, the step that is running may end by
    /// itself, and the photos with work on them are kept. What to tell the person.
    pub async fn finish(&self, mut worker: JoinHandle<()>) -> Option<String> {
        self.open.store(0, Ordering::SeqCst);
        for stop in self.calls.lock().unwrap().values() {
            stop.send_replace(true);
        }
        let editor = || self.editor.lock().unwrap().clone();
        if tokio::time::timeout(ENDING, &mut worker).await.is_err() {
            if let Some(e) = editor() {
                e.stop();
            }
            worker.abort();
            let _ = worker.await;
        }
        let editor = editor();
        let said = match editor.as_ref().filter(|e| e.alive()) {
            Some(e) => self.keep_open_photos(e).await,
            None => self.over(&[], true),
        };
        if let Some(e) = editor {
            e.stop();
        }
        said
    }

    /// The open photos are closed, and these were kept. What to tell the person.
    fn over(&self, kept: &[String], may_save: bool) -> Option<String> {
        let lost = self.photos.lock().unwrap().lose();
        if lost > 0 {
            self.host.lost(lost);
        }
        kept_text(kept, lost, may_save)
    }

    /// Every photo with work on it that is in no file yet is kept with its layers, in the folder for finished photos. Each
    /// counts as unsaved until it is, so that `lost` is right whenever this is cut short.
    async fn keep_open_photos(&self, editor: &H::Editor) -> Option<String> {
        let until = Instant::now() + KEEPING;
        if self.photos.lock().unwrap().unsaved.is_empty() {
            return None;
        }
        let open = editor.documents(ASK).await.unwrap_or_default();
        let (ids, known) = {
            let mut p = self.photos.lock().unwrap();
            let ids = p.open.names();
            if open.len() == ids.len() {
                (ids, true)
            } else {
                // They do not match, so each may be the one with work on it: from here they go by their place.
                let all = p.unsaved.len().max(open.len()) as u32;
                p.unsaved = (0..all).collect();
                ((0..all).collect(), false)
            }
        };
        let mut kept = Vec::new();
        for ((document, name), id) in open.iter().zip(ids) {
            if !self.photos.lock().unwrap().unsaved.contains(&id) {
                continue;
            }
            let file = policy::unfinished_file(name, &self.shared.output)
                .filter(|_| self.shared.allow.save);
            let Some(file) = file else { continue };
            let began = Instant::now();
            let left = until.saturating_duration_since(began);
            if editor.keep(document, &file, left).await {
                self.photos.lock().unwrap().unsaved.remove(&id);
                if known {
                    documents::kept(id, &file);
                    self.belongs(id, &file);
                }
                let name = file
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                self.host.saved(&name, began.elapsed().as_millis() as u64);
                kept.push(name);
            }
        }
        self.over(&kept, self.shared.allow.save)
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
    let (one, more, why) = if may_save {
        ("", "", "could not be kept")
    } else {
        (
            "was ",
            "were ",
            "closed without being kept, because Save is switched off",
        )
    };
    match lost {
        0 => {}
        1 => say.push(format!("One open photo {one}{why}.")),
        n => say.push(format!("{n} open photos {more}{why}.")),
    }
    (!say.is_empty()).then(|| say.join(" "))
}

/// For as long as an edit runs, Windows does not go to sleep by itself: the person at work is somewhere else, and the
/// computer would look idle. The screen may still turn off. On macOS and Linux this does nothing.
pub async fn stay_awake() {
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

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
