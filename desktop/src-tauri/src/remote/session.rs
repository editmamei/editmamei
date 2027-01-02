//! The calls of one stretch of remote control, from "on" to "off": taken from the line, run one at a time in the editor,
//! answered on the connection they came on. It knows which open photos have work that is in no file yet, so that none of
//! it goes without the person hearing of it. PhotoCraft's photos close when its engine ends. Photoshop is the person's:
//! what is open there stays open whatever happens here, and may change between any two calls.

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
use super::awake::stay_awake;
use super::documents::{self, Found, Listed, Names, Open, Ours, Photo};
use super::engine::{CallEnd, LAST_CHANCE};
use super::jws::Grant;
use super::link;
use super::policy::{self, Decision, EditorApp, Shared};

/// How long asking the editor what is open may take.
const ASK: Duration = Duration::from_secs(10);
/// How long a checkpoint may take.
const MARK: Duration = Duration::from_secs(30);
/// Photoshop: a call that has fewer milliseconds left than this, after the look at what is open, is not made.
const ENOUGH: u64 = 5_000;
/// How long a running step has to end once remote control is off, so that work on the open photos can be kept.
const OFF_WITH_WORK: Duration = Duration::from_secs(15);
/// The same when there is nothing to keep.
const OFF: Duration = Duration::from_secs(5);
/// What the line puts around a result, in bytes, and more.
const ROOM: usize = 512;
/// How much a list of steps may have in its fields, in bytes. Connect drops all of them above 200,000 characters.
const MAX_FIELDS: usize = 180_000;
/// How much of the engine's own reason is told of a design that was cut short, in characters: what to do about it comes
/// after it, and Connect passes on the first 600.
const MAX_WHY: usize = 350;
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
    /// What is open.
    fn documents(&self, within: Duration) -> impl Future<Output = Option<Listed>> + Send;
    /// Sets a checkpoint in an open photo, to go back to.
    fn mark(&self, document: &str, within: Duration) -> impl Future<Output = bool> + Send;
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
    /// `ours`: what Photoshop calls the photos that were opened there through remote control.
    fn start_editor(
        &self,
        ours: &Ours,
    ) -> impl Future<Output = Result<Arc<Self::Editor>, String>> + Send;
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
pub struct Photos {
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

    /// What of it still holds for a stretch of remote control that begins now.
    pub fn go_on(mut self, shared: &Shared) -> Self {
        if shared.editor != EditorApp::Photoshop {
            return Self::default();
        }
        if !shared.open_too {
            self.open.only_ours();
        }
        self.open.no_marks();
        let ids = self.open.ids();
        self.unsaved.retain(|id| ids.contains(id));
        self.unexported.retain(|id| ids.contains(id));
        self.origins.retain(|id, _| ids.contains(id));
        self
    }

    /// What Photoshop calls the photos that were opened there through remote control.
    pub fn ours(&self) -> Ours {
        self.open.ours()
    }

    fn forget(&mut self, id: u32) {
        self.unsaved.remove(&id);
        self.unexported.remove(&id);
        self.origins.remove(&id);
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

/// What to answer a call with.
enum Answer {
    Result(Value),
    Error { code: &'static str, why: String },
}

impl Answer {
    fn error(code: &'static str, why: &str) -> Self {
        Self::Error {
            code,
            why: why.into(),
        }
    }

    fn text(&self, id: &str) -> String {
        match self {
            Self::Result(r) => json!({ "t": "result", "id": id, "result": r }).to_string(),
            Self::Error { code, why } => error_text(id, code, why),
        }
    }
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

/// The first line of each text in an answer, for a list of what the steps did.
fn first_lines(r: &Value) -> String {
    let texts = r["content"].as_array().into_iter().flatten();
    let lines = texts
        .filter_map(|c| c["text"].as_str())
        .filter_map(|t| t.lines().find(|l| !l.trim().is_empty()));
    let all: Vec<String> = lines.map(|l| l.chars().take(300).collect()).collect();
    all.join(" ")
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
        photos: Photos,
    ) -> Self {
        Self {
            host,
            shared,
            editor: Mutex::new(Some(editor)),
            photos: Mutex::new(photos),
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

    /// The photos are in the person's Photoshop, and stay open when the engine ends.
    fn lasting(&self) -> bool {
        self.shared.editor == EditorApp::Photoshop
    }

    /// What Photoshop has open now.
    fn now_open(&self, open: &Listed) {
        let closed = {
            let mut photos = self.photos.lock().unwrap();
            let gone = photos.open.is_now(open, self.shared.open_too);
            let mut closed = 0;
            for id in gone {
                closed += usize::from(photos.unexported.contains(&id));
                photos.forget(id);
            }
            closed
        };
        if closed > 0 {
            self.host.tell(match closed {
                1 => "A photo that an AI app edited is not open in Photoshop any more, and Remote control had not saved it.".into(),
                n => format!("{n} photos that AI apps edited are not open in Photoshop any more, and Remote control had not saved them."),
            });
        }
    }

    /// Photoshop, before a call: what is open there now, and whether the call may be made. The person's own photo gets a
    /// checkpoint before its first edit.
    async fn look(
        &self,
        editor: &H::Editor,
        verb: &str,
        args: &Map<String, Value>,
    ) -> Result<(), String> {
        let names = policy::names_a_photo(verb);
        let none = policy::about_no_photo(verb, args);
        let about = names && !none && (verb != "inspect" || args.contains_key("document"));
        match editor.documents(ASK).await {
            Some(open) => self.now_open(&open),
            // What it is about may be another photo by now. A call that only asks what is open says why it cannot.
            None if about || policy::shows_photos(verb, args) => {
                return Err("Photoshop on that computer does not answer now, so nothing was done. It is busy, or has a dialog open. Try again in a moment. If it goes on, someone has to look at Photoshop there.".into());
            }
            None => {}
        }
        if !names || none {
            return Ok(());
        }
        let theirs: Option<Photo> = {
            let photos = self.photos.lock().unwrap();
            let place = photos.open.aim(&mut args.clone()).ok().flatten();
            let photo = place.and_then(|p| photos.open.get(p));
            photo.filter(|p| !p.ours).cloned()
        };
        let Some(photo) = theirs else { return Ok(()) };
        if verb == "close_photo" {
            return Err("That photo was open in Photoshop before. Only the person at the computer closes it. export_photo saves a copy of it.".into());
        }
        if !photo.marked && policy::changes(verb, args) {
            if !editor.mark(&photo.document, MARK).await {
                return Err("That photo was open in Photoshop before, and a checkpoint could not be set to go back to, so it was not edited. Try again.".into());
            }
            self.photos.lock().unwrap().open.mark(photo.id);
        }
        Ok(())
    }

    /// The editor in use, started again if it has ended.
    async fn editor(&self) -> Result<Arc<H::Editor>, String> {
        let have = self.editor.lock().unwrap().clone();
        if let Some(e) = have.filter(|e| e.alive()) {
            return Ok(e);
        }
        self.lost();
        let ours = self.photos.lock().unwrap().ours();
        let e = self.host.start_editor(&ours).await?;
        *self.editor.lock().unwrap() = Some(e.clone());
        self.host.holds(&e);
        Ok(e)
    }

    /// The editor ended while remote control stays on: the photos in it are closed. The person hears of work that went
    /// with them.
    pub fn lost(&self) -> bool {
        if self.lasting() {
            return false;
        }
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
    /// have talked the app into it. In Photoshop the person may have gone on with it by hand, so there Photoshop says
    /// whether anything in it is not saved. What stands in the way of closing it, if anything.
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
                .and_then(|p| photos.open.get(p))
                .filter(|p| self.lasting() || photos.unexported.contains(&p.id))
                .map(|p| (p.document.clone(), p.id))
        };
        let Some((document, id)) = work else {
            return Ok(());
        };
        if !self.shared.allow.save && !self.lasting() {
            self.host.lost(1);
            self.host.tell(
                "An AI app closed a photo with edits that were not saved, because Save is switched off."
                    .into(),
            );
            return Ok(());
        }
        let no = if self.lasting() {
            "This photo has changes that are not saved, and they could not be kept, so it stays open in Photoshop. The person can close it there."
        } else {
            "This photo has edits that are not saved, and they could not be kept. It is still open: export it, then close it."
        };
        let began = Instant::now();
        let open = editor.documents(ASK).await.ok_or(no)?;
        let found: Option<&Found> = open.photos.iter().find(|f| f.document == document);
        let found = found.ok_or(no)?;
        if self.lasting() && !found.unsaved {
            return Ok(());
        }
        if !self.shared.allow.save {
            return Err("This photo has changes that are not saved, and Save is switched off, so it stays open in Photoshop. The person can close it there.".into());
        }
        let file = policy::unfinished_file(&found.name, &self.shared.output).ok_or(no)?;
        if !editor.keep(&document, &file, within).await {
            return Err(no.into());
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
            return not(if self.lasting() {
                "A file with layers is not sent to their account: export a .jpg or .png for that."
            } else {
                "A file with layers is not sent to their account: export a .jpg, .png, .webp or .tif for that."
            });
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

    /// Runs what was asked: what to answer, and how it went.
    async fn run(&self, call: &Call) -> (String, Outcome) {
        let Grant { verb, args, ms, .. } = &call.grant;
        let (answer, outcome) = if verb == policy::STEPS {
            self.steps(call, args, *ms).await
        } else {
            self.one(call, verb.clone(), args.clone(), *ms).await
        };
        (answer.text(&call.id), outcome)
    }

    /// Several calls in one, each run as a call of its own. What each did is always told: it is done, whatever became of
    /// the rest.
    async fn steps(&self, call: &Call, args: &Map<String, Value>, ms: u64) -> (Answer, Outcome) {
        let steps = match policy::decide(policy::STEPS, args, &self.shared) {
            Ok(Decision::Steps(steps)) => steps,
            Ok(_) => return (Answer::error("failed", ""), Outcome::Failed),
            Err(why) => return (Answer::Result(refusal(&why)), Outcome::Refused),
        };
        let began = Instant::now();
        let count = steps.calls.len();
        let mut told: Vec<Value> = Vec::new();
        let mut lines: Vec<String> = Vec::new();
        let mut all: Vec<Value> = Vec::new();
        let mut abouts: Vec<String> = Vec::new();
        // The photo that a step opened or made: those after it that name none mean this one.
        let mut made: Option<Value> = None;
        let mut bad = 0;
        let mut cut = None;
        let mut stopped = false;
        // A step whose answer never came: nobody knows what became of it.
        let mut unsure = false;
        for (i, (verb, mut args)) in steps.calls.into_iter().enumerate() {
            let left = ms.saturating_sub(began.elapsed().as_millis() as u64);
            // One that runs over its time costs the open photos in PhotoCraft, so each begins with a good part of it left. The
            // engine gives a font 105 of a call's 150 seconds, whenever it begins.
            let part = if verb == "make_font" { 4 } else { 2 };
            if i > 0 && left < ms / 5 * part {
                cut = Some("The time for one call was used up. Do the rest in another call.");
                break;
            }
            let asks_what = verb == "inspect"
                && ["documents", "fonts"]
                    .iter()
                    .any(|w| args.get("what") == Some(&json!(w)));
            if let Some(d) = made.as_ref().filter(|d| {
                policy::names_a_photo(&verb)
                    // The photo that something is taken from is not the one it goes into.
                    && policy::from_field(&verb).is_none_or(|f| args.get(f) != Some(*d))
                    && !args.contains_key("document")
                    && !asks_what
                    && !policy::about_no_photo(&verb, &args)
            }) {
                args.insert("document".into(), d.clone());
            }
            let file = args.get("file_path").and_then(Value::as_str).unwrap_or("");
            let file = file.rsplit(['/', '\\']).next().unwrap_or("");
            let font = policy::saved_font(&verb, &args).map(|f| format!("save {f}"));
            let what = font.as_deref().unwrap_or(file);
            abouts.push(format!("{verb} {what}").trim_end().to_string());
            let on = args.get("document").cloned();
            let (answer, outcome) = self.one(call, verb.clone(), args, left).await;
            let ok = outcome == Outcome::Done;
            bad += usize::from(!ok);
            let (said, over) = match &answer {
                Answer::Result(r) => (first_lines(r), false),
                Answer::Error {
                    code: "failed",
                    why,
                } if !why.contains(" done") && why != TOO_LARGE => {
                    (format!("Part of it may have been done. {why}"), true)
                }
                Answer::Error { why, .. } => (why.clone(), true),
            };
            unsure |= over;
            let mut step = json!({ "step": i + 1, "tool": verb, "ok": ok, "message": said });
            if let Answer::Result(mut r) = answer {
                let document = r.pointer("/structuredContent/document").cloned();
                if let Some(d) = document.filter(|d| ok && d.is_string()) {
                    step["document"] = d.clone();
                    if policy::makes_a_photo(&verb) {
                        made = Some(d);
                    }
                }
                if steps.full {
                    if let Some(c) = r.get_mut("content").and_then(Value::as_array_mut) {
                        all.append(c);
                    }
                    let fields = r.get_mut("structuredContent").map(Value::take);
                    if let Some(f) = fields.filter(Value::is_object) {
                        step["structuredContent"] = f;
                    }
                }
            }
            if ok && verb == "close_photo" && on == made {
                made = None;
            }
            let how = if ok { "ok" } else { "FAILED" };
            lines.push(format!("{how} {}. {verb}: {said}", i + 1));
            told.push(step);
            if outcome == Outcome::Stopped {
                stopped = true;
                break;
            }
            // After an open that failed, the next step would land on another photo. After an answer that never came, nobody
            // knows what is open.
            if !ok && (over || !steps.go_on || policy::makes_a_photo(&verb)) {
                cut = (i + 1 < count).then_some("The steps after it were not done.");
                break;
            }
        }
        self.host.about(abouts.join(", "));
        let ran = told.len();
        let mut head = format!("{} of {count} steps were done.", ran - bad);
        if let Some(why) = cut {
            head = format!("{head} {why}");
        }
        if stopped {
            // Only the first part of a message like this is passed on. The last step comes first, because what became of it is
            // not sure; of the others only how they went is told.
            let last = lines.pop().unwrap_or_default();
            let short = told[..ran - 1].iter().map(|s| {
                let how = if s["ok"] == true { "ok" } else { "FAILED" };
                format!("{how} {}. {}", s["step"], s["tool"].as_str().unwrap_or(""))
            });
            let short: Vec<String> = short.collect();
            let text = format!("{head}\n{last}\n{}", short.join(", "));
            return (Answer::error("canceled", &text), Outcome::Stopped);
        }
        let text = format!("{head}\n{}", lines.join("\n"));
        if told.iter().map(|s| s.to_string().len()).sum::<usize>() > MAX_FIELDS {
            for step in told.iter_mut().filter_map(Value::as_object_mut) {
                step.remove("structuredContent");
            }
            let why = "The fields of each step's answer are too large to send together. Ask for fewer steps in one call.";
            all.push(json!({ "type": "text", "text": why }));
        }
        // Also one that was told to go on and did nothing at all.
        let error = unsure || (bad > 0 && (!steps.go_on || ran < count || bad == ran));
        let mut r = json!({
            "isError": error,
            "content": [{ "type": "text", "text": text }],
            "structuredContent": { "steps": told, "completed": ran - bad, "failed": bad, "stopped": ran < count },
        });
        let size = |v: &[Value]| v.iter().map(|c| c.to_string().len()).sum::<usize>();
        if size(&all) > link::MAX_OUT / 10 * 9 {
            let why = "What each step answered in full is too large to send. Look with preview.";
            all = vec![json!({ "type": "text", "text": why })];
        }
        if let Some(c) = r["content"].as_array_mut() {
            c.append(&mut all);
        }
        let outcome = if error {
            Outcome::Failed
        } else {
            Outcome::Done
        };
        (Answer::Result(r), outcome)
    }

    /// Runs one call of one verb: what to answer, and how it went.
    async fn one(
        &self,
        call: &Call,
        verb: String,
        args: Map<String, Value>,
        mut ms: u64,
    ) -> (Answer, Outcome) {
        let result = |r: Value| Answer::Result(r);
        let early = || {
            let why = "Canceled before it started.";
            (Answer::error("canceled", why), Outcome::Stopped)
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
        let asks_to_send = args.get(policy::SEND) == Some(&Value::Bool(true));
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
                Err(why) => return (result(refusal(&why)), Outcome::Failed),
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
            Err(why) => return (result(refusal(&why)), Outcome::Refused),
            Ok(Decision::Answer(v)) => return (result(v), Outcome::Done),
            Ok(Decision::Run { verb, args, about }) => (verb, args, about),
            // They are taken apart before a call comes here.
            Ok(Decision::Steps(_)) => {
                return (
                    result(refusal("Steps do not go inside a step.")),
                    Outcome::Refused,
                );
            }
            Ok(Decision::Fetch { .. }) => {
                let why = "That photo could not be copied to this computer.";
                return (result(refusal(why)), Outcome::Failed);
            }
        };
        self.host.about(about);
        let editor = tokio::select! {
            biased;
            _ = ended() => return early(),
            e = self.editor() => match e {
                Ok(e) => e,
                Err(why) => return (Answer::error("engine", &why), Outcome::Failed),
            },
        };
        if self.lasting() {
            let began = Instant::now();
            tokio::select! {
                biased;
                _ = ended() => return early(),
                r = self.look(&editor, &verb, &args) => if let Err(why) = r {
                    return (result(refusal(&why)), Outcome::Failed);
                },
            }
            let left = ms.saturating_sub(began.elapsed().as_millis() as u64);
            // Cut off a moment later, Photoshop would still do it.
            if left < ENOUGH.min(ms) {
                let why = "Photoshop on that computer is slow to answer now, so nothing was done. Try again in a moment.";
                return (result(refusal(why)), Outcome::Failed);
            }
            ms = left;
        }
        if verb == "close_photo" {
            let (began, within) = (Instant::now(), Duration::from_millis(ms / 2));
            tokio::select! {
                biased;
                _ = ended() => return early(),
                r = self.keep_before_closing(&editor, &args, within) => if let Err(why) = r {
                    return (result(refusal(&why)), Outcome::Failed);
                },
            }
            ms = ms
                .saturating_sub(began.elapsed().as_millis() as u64)
                .max(1_000);
        }
        let (mut place, mut photo, mut work) = (None, None, false);
        {
            let mut photos = self.photos.lock().unwrap();
            // In Photoshop these two are about no photo.
            let lists = ["documents", "fonts"]
                .iter()
                .any(|w| args.get("what") == Some(&json!(w)));
            let about_none =
                self.lasting() && verb == "inspect" && lists && !args.contains_key("document");
            if policy::cuts_into_no_photo(&verb, &args) {
                let why = "Nothing was done. Say with document which open photo it goes into: one that is open may be the photo the thing comes from. status lists them, and open_photo opens another.";
                return (result(refusal(why)), Outcome::Failed);
            }
            if let Some(f) = policy::from_field(&verb)
                && let Err(why) = photos.open.aim_from(&mut args, f)
            {
                return (result(refusal(&why)), Outcome::Failed);
            }
            if policy::names_a_photo(&verb) && !about_none && !policy::about_no_photo(&verb, &args)
            {
                match photos.open.aim(&mut args) {
                    Ok(p) => place = p,
                    Err(why) => {
                        drop(photos);
                        let why = self.kept_copy(&args).unwrap_or(why);
                        return (result(refusal(&why)), Outcome::Failed);
                    }
                }
                photo = place.and_then(|p| photos.open.get(p)).map(|p| p.id);
            }
            for f in policy::photo_fields(&verb)
                .iter()
                .chain(policy::document_lists(&verb))
            {
                if let Err(why) = photos.open.aim_each(&mut args, f) {
                    return (result(refusal(&why)), Outcome::Failed);
                }
            }
            // Nothing stands between this and the call. Whoever asked may have gone while the editor started.
            let gone = self.open.load(Ordering::SeqCst) != call.on;
            if gone || *call.stop.borrow() || self.off() {
                return early();
            }
            // Before it runs: one that is cut off, or fails, may have been done in part.
            // A plan changes nothing that would have to be kept.
            if let Some(id) = photo.filter(|_| policy::edits(&verb) && verb != "plan_edit") {
                photos.unsaved.insert(id);
                photos.unexported.insert(id);
            }
            // Cut off, a design is left half built in Photoshop.
            work |= !photos.unsaved.is_empty() || (self.lasting() && policy::builds(&verb, &args));
        }
        let file = args
            .get("file_path")
            .and_then(Value::as_str)
            .map(PathBuf::from);
        let building = self.lasting() && policy::builds(&verb, &args);
        // PhotoCraft closes with its engine, and the photos of such a call with it.
        let leaves = match (verb.as_str(), args.get("op").and_then(Value::as_str)) {
            _ if !self.lasting() => "",
            ("batch", Some("run")) => LEFT_OPEN,
            ("edit_set", Some("refit")) => SET_LEFT_OPEN,
            _ => "",
        };
        let saved = verb == "export_photo";
        // The engine makes no folder for these. If this fails, its answer says that there is none.
        if let Some(Value::String(folder)) = args.get("output_folder") {
            let _ = std::fs::create_dir(folder);
        }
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
        let went_well = matches!(&end, CallEnd::Done(r) if !failed(r));
        let half_built = building && !matches!(end, CallEnd::Done(_));
        if half_built {
            self.host.tell("A design that an AI app was making in Photoshop was cut short. It may be open there, half finished.".into());
        }
        let cut_off = !matches!(end, CallEnd::Done(_) | CallEnd::Stopped { kept: true });
        let left_open = if cut_off { leaves } else { "" };
        if !left_open.is_empty() {
            self.host.tell(format!(
                "An AI app was working through several photos and was cut short. {left_open}"
            ));
        }
        let (names, new) = match &end {
            _ if !self.lasting() => {
                let had = self.photos.lock().unwrap().open.ids();
                let names = self.settle(&editor, &verb, place).await;
                // A photo that opens goes at the end.
                let new = names.last().map(|n| n.1).filter(|id| !had.contains(id));
                (names, new)
            }
            CallEnd::Done(r) if went_well => self.settle_by_answer(&verb, r, photo),
            _ => (self.photos.lock().unwrap().open.names(), None),
        };
        if let (true, "open_photo", Some(file), Some(id)) = (went_well, verb.as_str(), &file, new)
            && let Some(from) = self.host.origin(file)
        {
            self.photos.lock().unwrap().origins.insert(id, from);
        }
        // A finished layout is work from the start, and is in no file yet.
        if let (true, "make_graphic", Some(id)) = (went_well, verb.as_str(), new) {
            let mut photos = self.photos.lock().unwrap();
            photos.unsaved.insert(id);
            photos.unexported.insert(id);
        }
        let mut sent = None;
        if let (true, true, Some(file)) = (went_well, saved, &file) {
            if let Some(id) = photo {
                self.belongs(id, file);
            }
            sent = self.send_on(file, photo, asks_to_send);
        }
        // When it was turned off, what became of the photos is said once, at the end.
        let gone = !editor.alive() && !self.off() && !self.lasting();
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
                (Answer::error("failed", &why), Outcome::Failed)
            }
            CallEnd::Done(mut r) => {
                if self.lasting() {
                    if !self.shared.open_too && strangers(&r, &names) {
                        let why = "What is open in Photoshop changed just now. Ask again.";
                        return (result(refusal(why)), Outcome::Failed);
                    }
                    let fields = r.get_mut("structuredContent");
                    if let Some(o) = fields.and_then(Value::as_object_mut) {
                        o.remove("run");
                    }
                }
                documents::rename(&mut r, &names, self.shared.editor);
                if let Some((text, id)) = sent {
                    say_sent(&mut r, &text, &id);
                }
                if !self.shared.allow.preview {
                    policy::words_only(&mut r);
                }
                if r.to_string().len() + ROOM > link::MAX_OUT {
                    return (Answer::error("failed", TOO_LARGE), Outcome::Failed);
                }
                let outcome = if failed(&r) {
                    Outcome::Failed
                } else {
                    Outcome::Done
                };
                (result(r), outcome)
            }
            CallEnd::Failed(_) | CallEnd::Gone | CallEnd::TooLong => {
                let mut why = Value::from(match &end {
                    CallEnd::Failed(why) if half_built => {
                        let why: String = why.chars().take(MAX_WHY).collect();
                        format!("{}. {HALF_BUILT}", why.trim_end_matches(['.', ' ']))
                    }
                    CallEnd::Gone if half_built => {
                        format!("The editing engine stopped. {HALF_BUILT}")
                    }
                    _ if half_built => HALF_BUILT.into(),
                    _ => ended_text(&end, self.shared.editor),
                });
                documents::rename(&mut why, &names, self.shared.editor);
                let why = why.as_str().unwrap_or("");
                let closed = if gone {
                    " The photos that were open are closed."
                } else {
                    ""
                };
                let why = format!("{why}{closed}{more} {left_open}")
                    .trim_end()
                    .to_string();
                (Answer::error("failed", &why), Outcome::Failed)
            }
            CallEnd::Stopped { kept } => {
                let why = if half_built {
                    HALF_BUILT.into()
                } else if kept && editor.alive() {
                    "The step that was running may have been done; the photo is still open.".into()
                } else if self.lasting() {
                    format!("Photoshop may still finish the step that was running. The photos are still open there. {}", left_open)
                        .trim_end()
                        .into()
                } else {
                    format!("The photos that were open are closed.{more}")
                };
                (Answer::error("canceled", &why), Outcome::Stopped)
            }
        }
    }

    /// Photoshop, after a call that went well: the answer says which photo it opened or made. The numbers to read the
    /// answer with, and the photo that it opened.
    fn settle_by_answer(
        &self,
        verb: &str,
        answer: &Value,
        photo: Option<u32>,
    ) -> (Names, Option<u32>) {
        let mut photos = self.photos.lock().unwrap();
        let made = &answer["structuredContent"];
        let new = match (verb, made["document"].as_str()) {
            (v, Some(document)) if policy::makes_a_photo(v) => {
                let ours = made["already_open"] != true || !self.shared.open_too;
                Some(photos.open.opened(document, ours, made["run"].as_str()))
            }
            _ => None,
        };
        let names = photos.open.names();
        if let Some(id) = photo.filter(|_| verb == "close_photo") {
            photos.open.closed(id);
            photos.forget(id);
        }
        (names, new)
    }

    /// PhotoCraft: finds out what is open after a call, and gives the numbers to read its result with.
    async fn settle(&self, editor: &H::Editor, verb: &str, place: Option<usize>) -> Names {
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
        let count = open.photos.len();
        let closed = place.filter(|_| verb == "close_photo" && count < before.len());
        let mut photos = self.photos.lock().unwrap();
        let gone = (before.len() - usize::from(closed.is_some())).saturating_sub(count);
        photos.open.settle(count, closed);
        let now = photos.open.ids();
        if let Some((_, id)) = closed.and_then(|p| before.get(p)) {
            photos.unsaved.remove(id);
            photos.unexported.remove(id);
        }
        let had = photos.unsaved.len();
        if photos.unsaved.iter().any(|id| !now.contains(id)) {
            // Which is which is not known any more: each may be the one with work on it.
            photos.unsaved = now.iter().copied().collect();
            photos.unexported = photos.unsaved.clone();
        }
        let names = photos.open.names();
        drop(photos);
        // Nobody knows which ones are gone: as many as had work on them count as lost.
        self.tell_lost(gone.min(had));
        if closed.is_some() { before } else { names }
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
            _ if self.lasting() => still_open_text(self.photos.lock().unwrap().unsaved.len()),
            Some(e) => self.keep_open_photos(e).await,
            None => self.over(&[], true),
        };
        if let Some(e) = editor {
            e.stop();
        }
        said
    }

    /// What is open in Photoshop, for when remote control is turned on again: the photos are still there, and AI apps go
    /// on with them under the same numbers.
    pub fn leaves(&self) -> Photos {
        let mut photos = self.photos.lock().unwrap();
        if self.lasting() {
            std::mem::take(&mut *photos)
        } else {
            Photos::default()
        }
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
        let open = editor.documents(ASK).await.unwrap_or_default().photos;
        let (ids, known) = {
            let mut p = self.photos.lock().unwrap();
            let ids = p.open.ids();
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
        for (Found { document, name, .. }, id) in open.iter().zip(ids) {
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

/// Whether an answer lists a photo that has no number: where only ours may be reached, it is not named.
fn strangers(answer: &Value, names: &Names) -> bool {
    let known = |d: &Value| names.iter().any(|n| d["document"] == n.0.as_str());
    let listed = answer["structuredContent"]["documents"].as_array();
    listed.is_some_and(|l| !l.iter().all(known))
}

/// Of a design that was cut off. Its document has no id here, so an AI app cannot look at it.
const HALF_BUILT: &str = "The design was cut short. It may be open in Photoshop on that computer, half finished, and cannot be reached from here: tell the person. Do not build it again unless they ask, and then with fewer layers.";

/// Of a call that opens and closes photos of its own.
const LEFT_OPEN: &str = "A photo it was working on may still be open in Photoshop: it can be closed there without saving.";

/// The same of a set, whose first photo is open with the edits in it.
const SET_LEFT_OPEN: &str = "One of the set's other photos may still be open in Photoshop: that one can be closed there without saving. The set's first photo has the edits in it, so keep it open or save it.";
const TOO_LARGE: &str = "The answer is too large to send. Ask for a smaller preview.";

/// What an AI app hears of a call that gave no result.
fn ended_text(end: &CallEnd, editor: EditorApp) -> String {
    let shop = editor == EditorApp::Photoshop;
    let text = match end {
        CallEnd::Failed(why) => return why.clone(),
        CallEnd::Gone if shop => {
            "The editing engine stopped, and part of the step may have been done. The photos are still open in Photoshop: look at this one with preview before you go on."
        }
        CallEnd::Gone => {
            "The editing engine stopped. The next call starts it again; open the photo again then."
        }
        _ if shop => {
            "It took too long and was stopped, but Photoshop may still finish the step. The photos are still open there: look at this one with preview before you do it again."
        }
        _ => "It took too long and was stopped. Open the photo again.",
    };
    text.into()
}

/// Photoshop, when remote control has ended: how many photos have edits that are in no layered file.
fn still_open_text(unsaved: usize) -> Option<String> {
    match unsaved {
        0 => None,
        1 => Some(
            "One photo with edits that are not saved with their layers is still open in Photoshop."
                .into(),
        ),
        n => Some(format!(
            "{n} photos with edits that are not saved with their layers are still open in Photoshop."
        )),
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

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
