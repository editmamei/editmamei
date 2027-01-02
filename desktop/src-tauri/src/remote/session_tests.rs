use super::super::engine::{Limits, ended};
use super::super::policy::Allow;
use super::*;
use crate::files::local_path;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32};
use tokio::sync::oneshot;

const MINUTE: Duration = Duration::from_secs(60);

/// How the stand-in's next steps go.
#[derive(Clone, Copy)]
enum Step {
    After(Duration),
    Refused,
    Never,
    /// It does not even end when it is told to.
    Stuck,
    /// The engine answers that the call itself failed.
    Fails(&'static str),
    /// The engine ends, and no answer comes.
    Breaks,
}

/// Holds photos as the engine does, by their place in a list, and ends its steps by the engine's own rules.
struct Desk {
    alive: AtomicBool,
    /// None: it does not say what is open.
    open: Mutex<Option<Vec<String>>>,
    step: Mutex<Step>,
    /// How many letters more its answers have in their fields.
    more: Mutex<usize>,
    seen: Mutex<Vec<(String, Value)>>,
    kept: Mutex<Vec<(String, PathBuf)>>,
    /// How long keeping a photo takes.
    keep_takes: Mutex<Duration>,
    /// Photos it cannot keep, by its name for them.
    unkeepable: Mutex<Vec<String>>,
    /// The person's Photoshop: this one works in there, and what is open outlives it.
    shop: Option<Arc<Shop>>,
}

/// Photoshop, with what the person and the calls have open.
#[derive(Default)]
struct Shop {
    /// Id and file of each.
    open: Mutex<Vec<(u32, String)>>,
    last: AtomicU32,
    /// Goes up when it is started again.
    run: AtomicU32,
    /// Those with nothing in them that is not saved.
    clean: Mutex<Vec<String>>,
    /// How long it takes to say what is open.
    slow: Mutex<Duration>,
    /// A dialog is open: it answers nothing.
    busy: AtomicBool,
    /// Checkpoints it was asked for.
    marks: Mutex<Vec<String>>,
}

impl Shop {
    fn open(&self, file: &str) -> String {
        let id = 11 + self.last.fetch_add(1, Ordering::SeqCst);
        self.open.lock().unwrap().push((id, file.into()));
        format!("ps:{id}")
    }
    fn close(&self, document: &str) {
        let is = |o: &(u32, String)| format!("ps:{}", o.0) == document;
        self.open.lock().unwrap().retain(|o| !is(o));
    }
    /// Closed, and started again with this open.
    fn again(&self, open: &[(u32, &str)]) {
        self.run.fetch_add(1, Ordering::SeqCst);
        let one = |o: &(u32, &str)| (o.0, o.1.to_string());
        *self.open.lock().unwrap() = open.iter().map(one).collect();
    }
    fn run(&self) -> String {
        (400 + self.run.load(Ordering::SeqCst)).to_string()
    }
    fn busy(&self, busy: bool) {
        self.busy.store(busy, Ordering::SeqCst);
    }
}

impl Desk {
    fn on(shop: Option<Arc<Shop>>) -> Arc<Self> {
        Arc::new(Self {
            shop,
            alive: AtomicBool::new(true),
            open: Mutex::new(Some(vec![])),
            step: Mutex::new(Step::After(Duration::ZERO)),
            more: Mutex::default(),
            seen: Mutex::default(),
            kept: Mutex::default(),
            keep_takes: Mutex::default(),
            unkeepable: Mutex::default(),
        })
    }
    fn verbs(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.0.clone())
            .collect()
    }
    fn next(&self, step: Step) {
        *self.step.lock().unwrap() = step;
    }
    fn kept(&self) -> Vec<String> {
        self.kept
            .lock()
            .unwrap()
            .iter()
            .map(|k| k.0.clone())
            .collect()
    }
}

impl Editor for Desk {
    fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
    fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
    }
    async fn call(
        &self,
        verb: &str,
        args: Map<String, Value>,
        ms: u64,
        off: Duration,
        stop: impl Future<Output = ()> + Send,
        quit: impl Future<Output = ()> + Send,
    ) -> CallEnd {
        let at = |d: &Value| d.as_str().and_then(|d| d[3..].parse::<usize>().ok());
        let mut place = args.get("document").and_then(at);
        let step = *self.step.lock().unwrap();
        self.seen
            .lock()
            .unwrap()
            .push((verb.into(), Value::Object(args.clone())));
        if matches!(step, Step::Stuck) {
            std::future::pending::<()>().await;
        }
        let (tx, mut rx) = oneshot::channel();
        let answer = async {
            match step {
                Step::After(d) => tokio::time::sleep(d).await,
                Step::Refused => {}
                Step::Never | Step::Stuck => std::future::pending().await,
                Step::Fails(why) => {
                    let _ = tx.send(json!({ "error": { "message": why } }));
                    return std::future::pending().await;
                }
                Step::Breaks => {
                    drop(tx);
                    return std::future::pending().await;
                }
            }
            if let (None, Some(open)) = (&self.shop, self.open.lock().unwrap().as_mut()) {
                match verb {
                    "open_photo" => {
                        open.push(args["file_path"].as_str().unwrap().into());
                        place = Some(open.len() - 1);
                    }
                    "edit_set" if args["op"] == "start" => {
                        open.push(args["sources"][0].as_str().unwrap().into());
                        place = Some(open.len() - 1);
                    }
                    "close_photo" => drop(open.remove(place.unwrap())),
                    _ => {}
                }
            }
            let mut document = format!("pc:{}", place.unwrap_or(0));
            if let Some(shop) = &self.shop {
                document = match verb {
                    "open_photo" => shop.open(args["file_path"].as_str().unwrap()),
                    "new_canvas" => shop.open("Untitled-1"),
                    "make_graphic" if args["op"] == "build" => shop.open("Untitled-2"),
                    "edit_set" if args["op"] == "start" => {
                        shop.open(args["sources"][0].as_str().unwrap())
                    }
                    _ => args
                        .get("document")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                };
                if verb == "close_photo" && !matches!(step, Step::Refused) {
                    shop.close(&document);
                }
            }
            let mut r = json!({ "isError": matches!(step, Step::Refused), "structuredContent": { "document": document } });
            if verb == "make_graphic" && args["op"] != "build" {
                r["structuredContent"] = json!({ "op": "preview" });
            }
            let more = *self.more.lock().unwrap();
            if more > 0 {
                r["structuredContent"]["more"] = "x".repeat(more).into();
            }
            if let Some(shop) = &self.shop {
                r["structuredContent"]["run"] = shop.run().into();
                if verb == "status" {
                    let open = shop.open.lock().unwrap().clone();
                    let one = |o: &(u32, String)| json!({ "document": format!("ps:{}", o.0), "name": o.1 });
                    r["structuredContent"]["documents"] = open.iter().map(one).collect();
                }
            }
            let _ = tx.send(json!({ "result": r }));
            std::future::pending::<()>().await
        };
        let limits = Limits {
            run: Duration::from_millis(ms),
            stop: LAST_CHANCE,
            off,
        };
        let (end, over) = tokio::select! {
            x = ended(&mut rx, stop, quit, || (), limits) => x,
            _ = answer => unreachable!(),
        };
        if !over {
            self.stop();
        }
        end
    }
    async fn documents(&self, within: Duration) -> Option<Listed> {
        let open = self.open.lock().unwrap().clone();
        let Some(open) = open else {
            tokio::time::sleep(within).await;
            return None;
        };
        let name = |f: &String| {
            Path::new(f)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        };
        if let Some(shop) = &self.shop {
            let slow = *shop.slow.lock().unwrap();
            tokio::time::sleep(slow).await;
            let open = shop.open.lock().unwrap();
            let clean = shop.clean.lock().unwrap();
            let photos = open.iter().map(|(id, f)| {
                let document = format!("ps:{id}");
                Found {
                    unsaved: !clean.contains(&document),
                    name: name(f),
                    document,
                }
            });
            return (!shop.busy.load(Ordering::SeqCst)).then(|| Listed {
                run: shop.run(),
                photos: photos.collect(),
            });
        }
        let one = |(i, f)| Found {
            document: format!("pc:{i}"),
            name: name(f),
            unsaved: false,
        };
        Some(Listed {
            run: String::new(),
            photos: open.iter().enumerate().map(one).collect(),
        })
    }
    async fn mark(&self, document: &str, _: Duration) -> bool {
        let shop = self.shop.as_ref().unwrap();
        shop.marks.lock().unwrap().push(document.into());
        !self.unkeepable.lock().unwrap().contains(&document.into())
    }
    async fn keep(&self, document: &str, file: &Path, within: Duration) -> bool {
        let takes = *self.keep_takes.lock().unwrap();
        tokio::time::sleep(takes.min(within)).await;
        let cannot = self.unkeepable.lock().unwrap().contains(&document.into());
        if cannot || takes > within || !self.alive() {
            return false;
        }
        std::fs::write(file, "x").unwrap();
        self.kept
            .lock()
            .unwrap()
            .push((document.into(), file.into()));
        true
    }
}

/// A grant here is the call itself, as text.
struct Stage {
    shop: Option<Arc<Shop>>,
    /// The photos each editor was told are ours.
    ours: Mutex<Vec<Ours>>,
    desks: Mutex<Vec<Arc<Desk>>>,
    start_takes: Mutex<Duration>,
    told: Mutex<Vec<String>>,
    abouts: Mutex<Vec<String>>,
    saved: Mutex<Vec<String>>,
    lost: Mutex<Vec<usize>>,
    outcomes: Mutex<Vec<Outcome>>,
    /// The photos of the account, by id: where each is once it is copied here.
    account: Mutex<HashMap<String, PathBuf>>,
    fetch_takes: Mutex<Duration>,
    fetched: Mutex<Vec<String>>,
    origins: Mutex<HashMap<PathBuf, String>>,
    sent: Mutex<Vec<PathBuf>>,
    sent_from: Mutex<Vec<Option<String>>>,
}

impl Host for Arc<Stage> {
    type Editor = Desk;
    fn check(&self, grant: &str, _: &str) -> Option<Grant> {
        let v: Value = serde_json::from_str(grant).ok()?;
        Some(Grant {
            app: "Trial".into(),
            verb: v["verb"].as_str()?.into(),
            args: v["args"].as_object()?.clone(),
            ms: 180_000,
        })
    }
    async fn start_editor(&self, ours: &Ours) -> Result<Arc<Desk>, String> {
        self.ours.lock().unwrap().push(ours.clone());
        let takes = *self.start_takes.lock().unwrap();
        tokio::time::sleep(takes).await;
        let desk = Desk::on(self.shop.clone());
        self.desks.lock().unwrap().push(desk.clone());
        Ok(desk)
    }
    fn holds(&self, _: &Arc<Desk>) {}
    fn began(&self, _: &Grant, _: &Arc<watch::Sender<bool>>) {}
    fn about(&self, about: String) {
        self.abouts.lock().unwrap().push(about);
    }
    fn ended(&self, outcome: Outcome, _: u64) {
        self.outcomes.lock().unwrap().push(outcome);
    }
    fn saved(&self, file: &str, _: u64) {
        self.saved.lock().unwrap().push(file.into());
    }
    async fn fetch(&self, id: &str) -> Result<PathBuf, String> {
        let takes = *self.fetch_takes.lock().unwrap();
        tokio::time::sleep(takes).await;
        let file = self.account.lock().unwrap().get(id).cloned();
        let file = file.ok_or("That photo is not in the account any more.")?;
        self.fetched.lock().unwrap().push(id.into());
        self.made_from(&file, id);
        Ok(file)
    }
    fn origin(&self, file: &Path) -> Option<String> {
        self.origins.lock().unwrap().get(file).cloned()
    }
    fn made_from(&self, file: &Path, id: &str) {
        self.origins.lock().unwrap().insert(file.into(), id.into());
    }
    fn send(&self, file: &Path, from: Option<&str>) -> Result<String, String> {
        self.sent.lock().unwrap().push(file.into());
        self.sent_from
            .lock()
            .unwrap()
            .push(from.map(str::to_string));
        Ok("f".repeat(32))
    }
    fn lost(&self, photos: usize) {
        self.lost.lock().unwrap().push(photos);
    }
    fn tell(&self, text: String) {
        self.told.lock().unwrap().push(text);
    }
}

struct Rig {
    root: PathBuf,
    stage: Arc<Stage>,
    desk: Arc<Desk>,
    session: Arc<Session<Arc<Stage>>>,
    queue: mpsc::Sender<Call>,
    answers: mpsc::Receiver<String>,
    quit: watch::Sender<bool>,
    worker: Option<JoinHandle<()>>,
    calls: usize,
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn rig(tag: &str, allow: Allow) -> Rig {
    rig_on(tag, allow, None, true)
}

fn rig_on(tag: &str, allow: Allow, shop: Option<Arc<Shop>>, open_too: bool) -> Rig {
    let root = std::env::temp_dir().join(format!(
        "editmamei-remote-session-{tag}-{}",
        std::process::id()
    ));
    for d in ["Photos", "Out"] {
        std::fs::create_dir_all(root.join(d)).unwrap();
    }
    for f in ["a.jpg", "b.jpg"] {
        std::fs::write(root.join("Photos").join(f), "x").unwrap();
    }
    let real = |d: &str| local_path(&root.join(d).to_string_lossy()).unwrap();
    let shared = Shared {
        folders: vec![real("Photos")],
        output: real("Out"),
        allow,
        editor: match shop {
            Some(_) => EditorApp::Photoshop,
            None => EditorApp::Photocraft,
        },
        open_too,
    };
    let stage = Arc::new(Stage {
        shop: shop.clone(),
        ours: Mutex::default(),
        desks: Mutex::default(),
        start_takes: Mutex::default(),
        told: Mutex::default(),
        abouts: Mutex::default(),
        saved: Mutex::default(),
        lost: Mutex::default(),
        outcomes: Mutex::default(),
        account: Mutex::default(),
        fetch_takes: Mutex::default(),
        fetched: Mutex::default(),
        origins: Mutex::default(),
        sent: Mutex::default(),
        sent_from: Mutex::default(),
    });
    let desk = Desk::on(shop);
    let (out, answers) = mpsc::channel(32);
    let (queue, waiting) = mpsc::channel(5);
    let (quit, asked) = watch::channel(false);
    let session = Arc::new(Session::new(
        stage.clone(),
        shared,
        desk.clone(),
        out,
        asked,
        Photos::default(),
    ));
    session.up(1);
    let worker = Some(tokio::spawn(session.clone().work(waiting)));
    Rig {
        root,
        stage,
        desk,
        session,
        queue,
        answers,
        quit,
        worker,
        calls: 0,
    }
}

impl Rig {
    /// Sends a call and does not wait for it.
    fn send(&mut self, verb: &str, args: Value) -> String {
        self.calls += 1;
        let id = format!("c{}", self.calls);
        let grant = json!({ "verb": verb, "args": args }).to_string();
        self.session.take(id.clone(), &grant, &self.queue);
        id
    }
    async fn answer(&mut self) -> Value {
        let text = tokio::time::timeout(10 * MINUTE, self.answers.recv()).await;
        serde_json::from_str(&text.expect("an answer").unwrap()).unwrap()
    }
    async fn ask(&mut self, verb: &str, args: Value) -> Value {
        let id = self.send(verb, args);
        let a = self.answer().await;
        assert_eq!(a["id"], id);
        a
    }
    /// Opens a photo; its id.
    async fn open(&mut self, name: &str) -> String {
        let file = self.session.shared.folders[0].join(name);
        let a = self.ask("open_photo", json!({ "file_path": file })).await;
        assert_eq!(a["t"], "result", "{a}");
        let ids = self.session.photos.lock().unwrap().open.ids();
        format!("pc:{}", ids.last().unwrap())
    }
    async fn edit(&mut self, document: &str) -> Value {
        self.ask(
            "add_adjustment",
            json!({ "type": "invert", "document": document }),
        )
        .await
    }
    /// Lets the worker get on with what it has.
    async fn a_moment(&self) {
        let n = self.desk.seen.lock().unwrap().len();
        for _ in 0..2000 {
            if self.desk.seen.lock().unwrap().len() > n {
                return;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        panic!("the step did not begin");
    }
    /// Remote control ends. `quit`: the person turned it off.
    async fn finish(&mut self, quit: bool) -> Option<String> {
        if quit {
            self.quit.send_replace(true);
        }
        self.session.down();
        // The line holds the way in, and is gone.
        self.queue = mpsc::channel(1).0;
        self.session.finish(self.worker.take().unwrap()).await
    }
    fn unsaved(&self) -> usize {
        self.session.photos.lock().unwrap().unsaved.len()
    }
    fn lost(&self) -> Vec<usize> {
        self.stage.lost.lock().unwrap().clone()
    }
    fn told(&self) -> String {
        self.stage.told.lock().unwrap().join(" ")
    }
}

#[tokio::test(start_paused = true)]
async fn turning_off_keeps_the_photo_with_work_on_it_and_no_other() {
    let mut r = rig("idle", Allow::default());
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    assert_ne!(a, b);
    r.edit(&b).await;
    let said = r.finish(true).await.unwrap();
    assert!(said.contains("\"b (unfinished).psd\""), "{said}");
    assert_eq!(r.desk.kept(), ["pc:1"]);
    assert_eq!(*r.stage.saved.lock().unwrap(), ["b (unfinished).psd"]);
    assert!(!r.desk.alive());
}

/// Remote control is turned on again.
fn on_again(r: &mut Rig, shared: Shared) {
    let (out, answers) = mpsc::channel(32);
    let (queue, waiting) = mpsc::channel(5);
    let (quit, asked) = watch::channel(false);
    r.desk = Desk::on(r.stage.shop.clone());
    let left = r.session.leaves().go_on(&shared);
    r.session = Arc::new(Session::new(
        r.stage.clone(),
        shared,
        r.desk.clone(),
        out,
        asked,
        left,
    ));
    r.session.up(1);
    r.worker = Some(tokio::spawn(r.session.clone().work(waiting)));
    (r.queue, r.answers, r.quit) = (queue, answers, quit);
}

/// What an app hears that goes on with a photo after remote control was turned off and on.
async fn goes_on_with(r: &mut Rig, document: &str, shared: Shared) -> String {
    on_again(r, shared);
    let a = r
        .ask(
            "export_photo",
            json!({ "file_path": "done.jpg", "document": document }),
        )
        .await;
    assert_eq!(a["result"]["isError"], true, "{a}");
    assert!(r.desk.verbs().is_empty());
    a["result"]["content"][0]["text"].as_str().unwrap().into()
}

#[tokio::test(start_paused = true)]
async fn after_off_and_on_an_app_hears_where_its_photo_was_kept() {
    let mut r = rig("goeson", Allow::default());
    let shared = r.session.shared.clone();
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    r.edit(&b).await;
    r.finish(true).await.unwrap();
    let file = shared.output.join("b (unfinished).psd");
    let said = goes_on_with(&mut r, &b, shared.clone()).await;
    assert!(said.contains(&*file.to_string_lossy()), "{said}");
    // It can be opened as it was told.
    let opened = r.ask("open_photo", json!({ "file_path": file })).await;
    assert_ne!(opened["result"]["isError"], true, "{opened}");
    // One that had no edits was not kept.
    let said = goes_on_with(&mut r, &a, shared.clone()).await;
    assert!(said.contains("not open here any more"), "{said}");
    // The person chose another folder since: the old one is not named.
    let elsewhere = Shared {
        output: shared.folders[0].clone(),
        ..shared.clone()
    };
    let said = goes_on_with(&mut r, &b, elsewhere).await;
    assert!(said.contains("not open here any more"), "{said}");
    // The person deleted it.
    std::fs::remove_file(&file).unwrap();
    let said = goes_on_with(&mut r, &b, shared).await;
    assert!(said.contains("not open here any more"), "{said}");
}

#[tokio::test(start_paused = true)]
async fn when_the_photos_do_not_match_no_app_is_sent_to_a_file() {
    let mut r = rig("nomatch", Allow::default());
    let shared = r.session.shared.clone();
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    r.desk
        .open
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .push("c.jpg".into());
    assert!(r.finish(true).await.unwrap().contains("(unfinished)"));
    for d in [a.as_str(), "pc:0", "pc:1"] {
        let said = goes_on_with(&mut r, d, shared.clone()).await;
        assert!(said.contains("not open here any more"), "{said}");
    }
}

#[tokio::test(start_paused = true)]
async fn photos_are_kept_too_when_the_account_ends_it() {
    let mut r = rig("ended", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    assert!(
        r.finish(false)
            .await
            .unwrap()
            .contains("a (unfinished).psd")
    );
    assert!(!r.desk.alive());
}

#[tokio::test(start_paused = true)]
async fn a_step_that_ends_in_time_is_in_the_kept_photo() {
    let mut r = rig("intime", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk
        .next(Step::After(OFF_WITH_WORK - Duration::from_secs(1)));
    r.send("add_adjustment", json!({ "type": "invert", "document": a }));
    r.a_moment().await;
    assert!(r.finish(true).await.unwrap().contains("a (unfinished).psd"));
}

#[tokio::test(start_paused = true)]
async fn a_step_that_does_not_end_costs_the_open_work_and_that_is_said() {
    let mut r = rig("late", Allow::default());
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    r.edit(&a).await;
    r.desk.next(Step::Never);
    r.send("crop", json!({ "document": b }));
    r.a_moment().await;
    let began = Instant::now();
    let said = r.finish(true).await.unwrap();
    assert_eq!(said, "2 open photos could not be kept.");
    assert_eq!(r.lost(), [2]);
    assert!(began.elapsed() < OFF_WITH_WORK + Duration::from_secs(1));
    assert!(!r.desk.alive() && r.desk.kept().is_empty());
}

#[tokio::test(start_paused = true)]
async fn with_nothing_to_keep_off_waits_less() {
    let mut r = rig("less", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk.next(Step::Never);
    r.send("preview", json!({ "document": a }));
    r.a_moment().await;
    let began = Instant::now();
    assert_eq!(r.finish(true).await, None);
    assert!(began.elapsed() < OFF + Duration::from_secs(1));
}

#[tokio::test(start_paused = true)]
async fn an_engine_that_is_gone_or_silent_at_the_end_is_said() {
    let mut r = rig("gone", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    r.desk.stop();
    let said = r.finish(true).await.unwrap();
    assert_eq!(said, "One open photo could not be kept.");

    let mut r = rig("silent", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    *r.desk.open.lock().unwrap() = None;
    let said = r.finish(true).await.unwrap();
    assert_eq!(said, "One open photo could not be kept.");
}

#[tokio::test(start_paused = true)]
async fn with_save_switched_off_nothing_is_written_and_that_is_said() {
    let allow = Allow {
        save: false,
        ..Allow::default()
    };
    let mut r = rig("nosave", allow);
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    let said = r.finish(true).await.unwrap();
    assert!(said.contains("Save is switched off"), "{said}");
    assert_eq!(r.lost(), [1]);
    assert!(r.desk.kept().is_empty());
}

#[tokio::test(start_paused = true)]
async fn work_lost_while_it_stays_on_is_told_to_both_sides() {
    let mut r = rig("while", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    // It stops saying what is open.
    *r.desk.open.lock().unwrap() = None;
    let answer = r.edit(&a).await;
    assert_eq!(answer["t"], "error");
    let text = answer["message"].as_str().unwrap();
    assert!(text.contains("stopped after it") && text.contains("is gone"));
    assert!(r.told().starts_with("One open photo was closed"));
    // The next call has an editor of its own, and the old id names nothing in it.
    let b = r.open("b.jpg").await;
    assert_ne!(a, b);
    let old = r.edit(&a).await;
    assert_eq!(old["result"]["isError"], true);
    assert_eq!(r.finish(true).await, None);
    assert_eq!(r.lost(), [1]);
}

#[tokio::test(start_paused = true)]
async fn each_loss_is_put_on_the_list_and_a_kept_photo_after_it_too() {
    let mut r = rig("each", Allow::default());
    for n in 1..=2 {
        let a = r.open("a.jpg").await;
        r.edit(&a).await;
        let desk = r.stage.desks.lock().unwrap().last().cloned();
        desk.unwrap_or(r.desk.clone()).stop();
        r.open("b.jpg").await;
        assert_eq!(r.lost().len(), n);
    }
    let ids = r.session.photos.lock().unwrap().open.ids();
    r.edit(&format!("pc:{}", ids[0])).await;
    let said = r.finish(true).await.unwrap();
    assert!(said.contains("b (unfinished).psd"), "{said}");
    assert_eq!(r.lost(), [1, 1]);
    assert_eq!(r.stage.saved.lock().unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_cannot_be_kept_is_said_beside_those_that_are() {
    let mut r = rig("mixed", Allow::default());
    for f in ["a.jpg", "b.jpg"] {
        let id = r.open(f).await;
        r.edit(&id).await;
    }
    r.desk.unkeepable.lock().unwrap().push("pc:0".into());
    let said = r.finish(true).await.unwrap();
    assert!(said.contains("b (unfinished).psd"), "{said}");
    assert!(
        said.ends_with("One open photo could not be kept."),
        "{said}"
    );
    assert_eq!(r.lost(), [1]);
}

#[tokio::test(start_paused = true)]
async fn keeping_the_photos_ends_in_time_and_the_rest_are_said() {
    let mut r = rig("slow", Allow::default());
    for f in ["a.jpg", "b.jpg", "a.jpg"] {
        let id = r.open(f).await;
        r.edit(&id).await;
    }
    *r.desk.keep_takes.lock().unwrap() = Duration::from_secs(25);
    let began = Instant::now();
    r.finish(true).await;
    let took = began.elapsed();
    assert!(
        took >= KEEPING && took < KEEPING + Duration::from_secs(1),
        "{took:?}"
    );
    assert_eq!(r.desk.kept(), ["pc:0", "pc:1"]);
    assert_eq!(r.lost(), [1]);
}

#[tokio::test(start_paused = true)]
async fn when_the_app_ends_first_what_is_not_kept_by_then_is_lost_once() {
    let mut r = rig("first", Allow::default());
    for f in ["a.jpg", "b.jpg"] {
        let id = r.open(f).await;
        r.edit(&id).await;
    }
    *r.desk.keep_takes.lock().unwrap() = Duration::from_secs(15);
    let (session, desk) = (r.session.clone(), r.desk.clone());
    let app_ends = async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        desk.stop();
        assert!(session.lost());
    };
    tokio::join!(r.finish(true), app_ends);
    assert_eq!(r.desk.kept(), ["pc:0"]);
    assert_eq!(r.lost(), [1]);
}

#[tokio::test(start_paused = true)]
async fn a_step_that_nothing_ends_does_not_keep_it_on() {
    let mut r = rig("stuck", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk.next(Step::Stuck);
    r.send("crop", json!({ "document": a }));
    r.a_moment().await;
    let began = Instant::now();
    r.finish(true).await;
    let took = began.elapsed();
    assert!(
        took >= ENDING && took < ENDING + Duration::from_secs(1),
        "{took:?}"
    );
    assert!(!r.desk.alive());
    assert_eq!(r.lost(), [1]);
}

#[tokio::test(start_paused = true)]
async fn an_engine_that_ended_between_calls_is_told_at_the_next() {
    let mut r = rig("between", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    r.desk.stop();
    r.open("b.jpg").await;
    assert!(r.told().contains("without being kept"));
    assert_eq!(r.unsaved(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_vanished_with_work_on_it_is_told() {
    let mut r = rig("vanished", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    *r.desk.open.lock().unwrap() = Some(vec![]);
    r.edit(&a).await;
    assert!(r.told().starts_with("One open photo was closed"));
}

#[tokio::test(start_paused = true)]
async fn the_photos_that_vanished_with_work_are_counted_beside_those_that_stay() {
    for (open, edited, left, lost) in [
        (3, 1, 2, vec![1]),
        (2, 1, 1, vec![1]),
        (3, 3, 2, vec![1]),
        (3, 2, 1, vec![2]),
        // No more than had work on them.
        (4, 1, 1, vec![1]),
        (3, 2, 3, vec![]),
    ] {
        let mut r = rig("vanishedone", Allow::default());
        let mut ids = Vec::new();
        for _ in 0..open {
            ids.push(r.open("a.jpg").await);
        }
        let (last, before) = ids[..edited].split_last().unwrap();
        for id in before {
            r.edit(id).await;
        }
        *r.desk.open.lock().unwrap() = Some(vec!["a.jpg".to_string(); left]);
        r.edit(last).await;
        assert_eq!(r.lost(), lost, "{open} {edited} {left}");
    }
}

#[tokio::test(start_paused = true)]
async fn it_knows_which_work_is_in_no_file() {
    let mut r = rig("unsaved", Allow::default());
    let a = r.open("a.jpg").await;
    assert_eq!(r.unsaved(), 0);
    // An edit that fails may have been done in part.
    r.desk.next(Step::Refused);
    r.edit(&a).await;
    assert_eq!(r.unsaved(), 1);
    r.desk.next(Step::After(Duration::ZERO));
    let save = |f: &str| json!({ "file_path": f, "document": a });
    // A flat file has no layers in it.
    r.ask("export_photo", save("x.jpg")).await;
    assert_eq!(r.unsaved(), 1);
    r.ask("export_photo", save("x.psd")).await;
    assert_eq!(r.unsaved(), 0);
    r.edit(&a).await;
    assert_eq!(r.unsaved(), 1);
    r.ask("close_photo", json!({ "document": a })).await;
    assert_eq!(r.unsaved(), 0);
    assert_eq!(r.told(), "");
}

#[tokio::test(start_paused = true)]
async fn closing_a_photo_by_a_call_never_throws_away_its_edits() {
    let mut r = rig("close", Allow::default());
    let close = |d: &str| json!({ "document": d });
    // Edited and in no file: kept first, from the photo that is meant.
    let _a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    r.edit(&b).await;
    let answer = r.ask("close_photo", close(&b)).await;
    assert_ne!(answer["result"]["isError"], true, "{answer}");
    assert_eq!(r.desk.kept(), ["pc:1"]);
    assert_eq!(*r.stage.saved.lock().unwrap(), ["b (unfinished).psd"]);
    let after = r.edit(&b).await.to_string();
    assert!(after.contains("b (unfinished).psd"), "{after}");
    // Nothing to keep: never edited, or saved since, flat or not.
    let b = r.open("b.jpg").await;
    r.ask("close_photo", close(&b)).await;
    let b = r.open("b.jpg").await;
    r.edit(&b).await;
    r.ask(
        "export_photo",
        json!({ "file_path": "x.jpg", "document": b }),
    )
    .await;
    r.ask("close_photo", close(&b)).await;
    assert_eq!(r.desk.kept().len(), 1);
    // It cannot be kept: it stays open, and still counts.
    let b = r.open("b.jpg").await;
    r.edit(&b).await;
    r.desk.unkeepable.lock().unwrap().push("pc:1".into());
    let answer = r.ask("close_photo", close(&b)).await;
    assert_eq!(answer["result"]["isError"], true);
    assert_eq!(r.desk.verbs().last().unwrap(), "add_adjustment");
    assert_eq!((r.unsaved(), r.lost().len()), (1, 0));
}

#[tokio::test(start_paused = true)]
async fn with_save_switched_off_the_person_hears_of_a_photo_closed_with_edits() {
    let mut r = rig(
        "close-off",
        Allow {
            save: false,
            ..Allow::default()
        },
    );
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    r.ask("close_photo", json!({ "document": a })).await;
    assert_eq!(r.lost(), [1]);
    assert!(r.told().contains("Save is switched off"), "{}", r.told());
    assert!(r.desk.kept().is_empty());
}

#[tokio::test(start_paused = true)]
async fn stopping_a_close_while_it_keeps_the_photo_leaves_it_open() {
    let mut r = rig("close-stop", Allow::default());
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    *r.desk.keep_takes.lock().unwrap() = Duration::from_secs(20);
    let id = r.send("close_photo", json!({ "document": a }));
    tokio::time::sleep(Duration::from_secs(5)).await;
    r.session.cancel(&id);
    assert_eq!(r.answer().await["code"], "canceled");
    assert!(!r.desk.verbs().contains(&"close_photo".to_string()));
    assert_eq!(r.unsaved(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_stopped_edit_counts_as_work() {
    let mut r = rig("stopped", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk.next(Step::After(Duration::from_secs(10)));
    let id = r.send("crop", json!({ "document": a }));
    r.a_moment().await;
    r.session.cancel(&id);
    let answer = r.answer().await;
    assert_eq!(answer["code"], "canceled");
    assert!(answer["message"].as_str().unwrap().contains("still open"));
    assert_eq!(r.unsaved(), 1);
}

#[tokio::test(start_paused = true)]
async fn one_app_closing_its_photo_does_not_move_the_edits_of_another() {
    let mut r = rig("two", Allow::default());
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    r.ask("close_photo", json!({ "document": a })).await;
    let answer = r.edit(&b).await;
    assert_eq!(answer["result"]["structuredContent"]["document"], b);
    let seen = r.desk.seen.lock().unwrap().last().unwrap().1.clone();
    assert_eq!(seen["document"], "pc:0");
    assert!(r.finish(true).await.unwrap().contains("b (unfinished)"));
}

#[tokio::test(start_paused = true)]
async fn what_waits_never_starts_once_it_is_stopped_or_over() {
    let two = async |tag: &str| {
        let mut r = rig(tag, Allow::default());
        let a = r.open("a.jpg").await;
        r.desk.next(Step::After(Duration::from_secs(3)));
        r.send("crop", json!({ "document": a }));
        r.a_moment().await;
        let id = r.send("fill", json!({ "document": a }));
        (r, id)
    };
    // The AI app stops the one that waits.
    let (mut r, id) = two("wait-stop").await;
    r.session.cancel(&id);
    assert_eq!(r.answer().await["t"], "result");
    assert_eq!(r.answer().await["code"], "canceled");
    assert!(!r.desk.verbs().contains(&"fill".into()));
    // The line is lost: the one that runs goes on, and nobody is told on the next connection.
    let (mut r, _) = two("wait-line").await;
    r.session.down();
    r.session.up(2);
    tokio::time::sleep(MINUTE).await;
    assert!(!r.desk.verbs().contains(&"fill".into()));
    assert_eq!(
        *r.stage.outcomes.lock().unwrap(),
        [Outcome::Done, Outcome::Done]
    );
    assert!(r.answers.try_recv().is_err());
    assert_eq!(r.ask("status", json!({})).await["t"], "result");
    // It is turned off.
    let (mut r, _) = two("wait-off").await;
    r.finish(true).await;
    assert!(!r.desk.verbs().contains(&"fill".into()));
}

#[tokio::test(start_paused = true)]
async fn a_call_stopped_while_the_editor_starts_never_reaches_it() {
    for off in [false, true] {
        let mut r = rig(if off { "start-off" } else { "start" }, Allow::default());
        r.desk.stop();
        *r.stage.start_takes.lock().unwrap() = Duration::from_secs(40);
        let file = r.session.shared.folders[0].join("a.jpg");
        let id = r.send("open_photo", json!({ "file_path": file }));
        tokio::time::sleep(Duration::from_secs(5)).await;
        let began = Instant::now();
        if off {
            r.finish(true).await;
        } else {
            r.session.cancel(&id);
            assert_eq!(r.answer().await["code"], "canceled");
        }
        assert!(began.elapsed() < Duration::from_secs(1));
        tokio::time::sleep(MINUTE).await;
        assert!(r.stage.desks.lock().unwrap().is_empty());
        assert!(r.desk.verbs().is_empty());
    }
}

#[tokio::test(start_paused = true)]
async fn a_call_whose_line_drops_while_the_editor_starts_never_reaches_it() {
    let mut r = rig("start-down", Allow::default());
    r.desk.stop();
    *r.stage.start_takes.lock().unwrap() = Duration::from_secs(40);
    let file = r.session.shared.folders[0].join("a.jpg");
    r.send("open_photo", json!({ "file_path": file }));
    tokio::time::sleep(Duration::from_secs(5)).await;
    r.session.down();
    r.session.up(2);
    tokio::time::sleep(MINUTE).await;
    let desk = r.stage.desks.lock().unwrap()[0].clone();
    assert!(desk.verbs().is_empty());
    // The next one, on the new line, is done.
    r.open("b.jpg").await;
    assert_eq!(desk.verbs(), ["open_photo"]);
}

#[tokio::test(start_paused = true)]
async fn more_than_can_wait_are_told_so() {
    let mut r = rig("busy", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk.next(Step::After(MINUTE));
    r.send("crop", json!({ "document": a }));
    r.a_moment().await;
    for _ in 0..5 {
        r.send("preview", json!({ "document": a }));
    }
    let last = r.send("preview", json!({ "document": a }));
    let answer = r.answer().await;
    assert_eq!(
        (&answer["id"], &answer["code"]),
        (&json!(last), &json!("busy"))
    );
}

#[test]
fn the_person_hears_what_became_of_their_open_photos() {
    let one = ["a (unfinished).psd".to_string()];
    let two = [one[0].clone(), "b (unfinished).psd".to_string()];
    assert_eq!(kept_text(&[], 0, true), None);
    let text = kept_text(&two, 0, true).unwrap();
    assert!(text.starts_with("The 2 photos"), "{text}");
    let some = kept_text(&one, 1, true).unwrap();
    assert!(
        some.ends_with("One open photo could not be kept."),
        "{some}"
    );
    let none = kept_text(&[], 2, false).unwrap();
    let why = "2 open photos were closed without being kept, because Save is switched off.";
    assert_eq!(none, why);
}

const PHONE: &str = "0011223344aabbcc";

/// Someone who lets photo files in and out.
const BOTH_WAYS: Allow = Allow {
    preview: true,
    edit: true,
    save: true,
    receive: true,
    send: true,
};

impl Rig {
    /// Puts a photo in the account, and says where it goes on this computer.
    fn on_the_phone(&self) -> PathBuf {
        let dir = self.session.shared.output.join("From my account");
        std::fs::create_dir_all(&dir).unwrap();
        let file = local_path(&dir.to_string_lossy())
            .unwrap()
            .join("beach.jpg");
        std::fs::write(&file, "x").unwrap();
        self.stage
            .account
            .lock()
            .unwrap()
            .insert(PHONE.into(), file.clone());
        file
    }
    async fn open_from_phone(&mut self) -> Value {
        self.ask(
            "open_photo",
            json!({ "file_path": format!("upload:{PHONE}") }),
        )
        .await
    }
    async fn export(&mut self, name: &str, more: Value) -> Value {
        let mut args = json!({ "file_path": name });
        args.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        self.ask("export_photo", args).await
    }
    fn sent(&self) -> Vec<String> {
        self.stage
            .sent
            .lock()
            .unwrap()
            .iter()
            .map(|f| f.file_name().unwrap().to_string_lossy().into_owned())
            .collect()
    }
}

#[tokio::test(start_paused = true)]
async fn a_photo_from_the_phone_is_copied_here_then_opened_by_its_path() {
    let mut r = rig("phone-open", BOTH_WAYS);
    let file = r.on_the_phone();
    let a = r.open_from_phone().await;
    assert_eq!(a["t"], "result", "{a}");
    assert_ne!(a["result"]["isError"], true);
    let seen = r.desk.seen.lock().unwrap()[0].clone();
    assert_eq!(seen.0, "open_photo");
    assert_eq!(seen.1["file_path"], json!(file));
    assert_eq!(*r.stage.fetched.lock().unwrap(), [PHONE]);
}

#[tokio::test(start_paused = true)]
async fn photo_files_come_and_go_only_when_the_person_has_said_so() {
    assert!(!Allow::default().receive && !Allow::default().send);
    // What was chosen before there were these two switches says nothing about them.
    let old: Allow =
        serde_json::from_value(json!({ "preview": true, "edit": true, "save": true })).unwrap();
    assert_eq!(old, Allow::default());

    let mut r = rig("phone-off", Allow::default());
    r.on_the_phone();
    let a = r.open_from_phone().await;
    assert_eq!(a["result"]["isError"], true);
    assert!(a.to_string().contains("switched off"));
    assert!(r.stage.fetched.lock().unwrap().is_empty());
    assert!(r.desk.seen.lock().unwrap().is_empty());

    r.open("a.jpg").await;
    let a = r.export("x.jpg", json!({ "send_to_account": true })).await;
    assert_ne!(
        a["result"]["isError"], true,
        "it is saved here all the same"
    );
    assert!(a.to_string().contains("on this computer only"));
    assert!(a["result"]["structuredContent"]["sent_to_account"].is_null());
    assert!(r.sent().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_cannot_be_copied_opens_nothing_and_says_why() {
    let mut r = rig("phone-gone", BOTH_WAYS);
    let a = r.open_from_phone().await;
    assert!(a.to_string().contains("not in the account any more"));
    r.on_the_phone();
    *r.stage.fetch_takes.lock().unwrap() = 10 * MINUTE;
    let a = r.open_from_phone().await;
    assert!(a.to_string().contains("took too long"));
    assert!(r.desk.seen.lock().unwrap().is_empty());
    assert_eq!(
        *r.stage.outcomes.lock().unwrap(),
        [Outcome::Failed, Outcome::Failed]
    );
}

#[tokio::test(start_paused = true)]
async fn a_copied_photo_is_held_to_the_shared_folders_like_any_other() {
    let mut r = rig("phone-rules", BOTH_WAYS);
    let outside = local_path(&r.root.to_string_lossy()).unwrap().join("d.jpg");
    std::fs::write(&outside, "x").unwrap();
    r.stage
        .account
        .lock()
        .unwrap()
        .insert(PHONE.into(), outside);
    let a = r.open_from_phone().await;
    assert_eq!(a["result"]["isError"], true);
    assert!(r.desk.seen.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn turning_it_off_ends_the_copying() {
    let mut r = rig("phone-quit", BOTH_WAYS);
    r.on_the_phone();
    *r.stage.fetch_takes.lock().unwrap() = MINUTE;
    r.send(
        "open_photo",
        json!({ "file_path": format!("upload:{PHONE}") }),
    );
    tokio::time::sleep(Duration::from_secs(1)).await;
    r.quit.send_replace(true);
    let a = r.answer().await;
    assert_eq!(
        (a["t"].as_str(), a["code"].as_str()),
        (Some("error"), Some("canceled"))
    );
    assert!(r.stage.fetched.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_finished_photo_goes_back_where_it_came_from_and_no_other_does() {
    let mut r = rig("phone-back", BOTH_WAYS);
    r.on_the_phone();
    r.open("a.jpg").await;
    let a = r.export("mine.jpg", json!({})).await;
    assert!(a["result"]["structuredContent"]["sent_to_account"].is_null());
    assert!(r.sent().is_empty());
    // Asked for, it goes, and the engine hears nothing of that.
    r.export("asked.jpg", json!({ "send_to_account": true }))
        .await;
    assert_eq!(r.sent(), ["asked.jpg"]);
    let seen = r.desk.seen.lock().unwrap().last().unwrap().clone();
    assert!(seen.1.get("send_to_account").is_none());

    r.open_from_phone().await;
    let phone = format!("pc:{}", r.session.photos.lock().unwrap().open.ids()[1]);
    let a = r
        .export("beach-edited.jpg", json!({ "document": phone }))
        .await;
    assert_eq!(
        a["result"]["structuredContent"]["sent_to_account"],
        format!("storage:{}", "f".repeat(32))
    );
    assert_eq!(r.sent(), ["asked.jpg", "beach-edited.jpg"]);
    // The account hears which photo it was made from, so the two stand together there.
    assert_eq!(
        *r.stage.sent_from.lock().unwrap(),
        [None, Some(PHONE.to_string())]
    );
    // Layers stay here.
    let a = r.export("beach.psd", json!({ "document": phone })).await;
    assert!(a.to_string().contains("on this computer only"));
    assert_eq!(r.sent().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn nothing_goes_to_the_account_when_the_save_failed() {
    let mut r = rig("phone-fail", BOTH_WAYS);
    r.on_the_phone();
    r.open_from_phone().await;
    r.desk.next(Step::Refused);
    let a = r.export("x.jpg", json!({ "send_to_account": true })).await;
    assert_eq!(a["result"]["isError"], true);
    assert!(r.sent().is_empty());
}

#[tokio::test(start_paused = true)]
async fn kept_work_on_a_photo_from_the_phone_still_knows_where_it_came_from() {
    let mut r = rig("phone-kept", BOTH_WAYS);
    r.on_the_phone();
    r.open_from_phone().await;
    let id = format!("pc:{}", r.session.photos.lock().unwrap().open.ids()[0]);
    r.edit(&id).await;
    r.ask("close_photo", json!({ "document": id })).await;
    let kept = r.session.shared.output.join("beach (unfinished).psd");
    assert_eq!(r.stage.origin(&kept).as_deref(), Some(PHONE));
    r.ask("open_photo", json!({ "file_path": kept })).await;
    r.export("again.jpg", json!({})).await;
    assert_eq!(r.sent(), ["again.jpg"]);
}

// ---------------------------------------------------------------------------------------------
// In the Photoshop that the person has open
// ---------------------------------------------------------------------------------------------

fn in_photoshop(tag: &str, open_too: bool) -> (Rig, Arc<Shop>) {
    let shop = Arc::new(Shop::default());
    let r = rig_on(tag, BOTH_WAYS, Some(shop.clone()), open_too);
    (r, shop)
}

impl Rig {
    /// The number AI apps know a photo in Photoshop by, once a call has seen it.
    async fn number(&mut self, document: &str) -> Option<String> {
        self.ask("status", json!({})).await;
        let names = self.session.photos.lock().unwrap().open.names();
        let one = names.iter().find(|n| n.0 == document)?;
        Some(format!("pc:{}", one.1))
    }
    /// What the engine was last asked, and about which photo.
    fn last(&self) -> (String, Value) {
        let seen = self.desk.seen.lock().unwrap().last().unwrap().clone();
        (seen.0, seen.1["document"].clone())
    }
}

#[tokio::test(start_paused = true)]
async fn in_photoshop_an_edit_lands_on_its_photo_whatever_the_person_does() {
    let (mut r, shop) = in_photoshop("ps-aim", true);
    let theirs = shop.open("C:/x/tax.psd");
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    let answer = r.edit(&b).await;
    assert_eq!(answer["result"]["structuredContent"]["document"], b);
    assert_eq!(r.last().1, "ps:13");
    // The person closes one: the numbers of the others stay.
    shop.close(&theirs);
    r.edit(&a).await;
    assert_eq!(r.last().1, "ps:12");
    // Photoshop was started again, and uses that id for the person's photo, which even has the same name.
    shop.again(&[(12, "a.jpg")]);
    let n = r.desk.verbs().len();
    let answer = r.edit(&a).await;
    assert_eq!(answer["result"]["isError"], true, "{answer}");
    assert_eq!(r.desk.verbs().len(), n);
}

#[tokio::test(start_paused = true)]
async fn the_persons_own_photo_gets_a_checkpoint_before_its_first_edit_and_is_never_closed() {
    let (mut r, shop) = in_photoshop("ps-theirs", true);
    let theirs = shop.open("C:/x/tax.psd");
    let id = r.number(&theirs).await.unwrap();
    r.ask("preview", json!({ "document": id })).await;
    r.ask("layer_style", json!({ "document": id, "op": "list" }))
        .await;
    assert!(shop.marks.lock().unwrap().is_empty(), "looking needs none");
    r.edit(&id).await;
    r.edit(&id).await;
    assert_eq!(*shop.marks.lock().unwrap(), std::slice::from_ref(&theirs));
    let answer = r.ask("close_photo", json!({ "document": id })).await;
    assert_eq!(answer["result"]["isError"], true);
    assert!(!r.desk.verbs().contains(&"close_photo".to_string()));
    assert!(r.desk.kept().is_empty());
    // One that was opened here needs none, and can be closed.
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    r.ask("close_photo", json!({ "document": a })).await;
    assert_eq!(shop.marks.lock().unwrap().len(), 1);
    assert_eq!(r.desk.kept(), ["ps:12"], "its edits were in no file");
    assert_eq!(shop.open.lock().unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn without_a_checkpoint_the_persons_own_photo_is_not_edited() {
    let (mut r, shop) = in_photoshop("ps-nomark", true);
    let theirs = shop.open("C:/x/tax.psd");
    let id = r.number(&theirs).await.unwrap();
    r.desk.unkeepable.lock().unwrap().push(theirs);
    for _ in 0..2 {
        let answer = r.edit(&id).await;
        assert!(answer.to_string().contains("was not edited"), "{answer}");
    }
    assert!(!r.desk.verbs().contains(&"add_adjustment".to_string()));
    assert_eq!(shop.marks.lock().unwrap().len(), 2);
    assert_eq!(r.unsaved(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_photoshop_that_does_not_answer_gets_no_edit_and_loses_no_photo() {
    let (mut r, shop) = in_photoshop("ps-busy", true);
    let a = r.open("a.jpg").await;
    r.edit(&a).await;
    let n = r.desk.verbs().len();
    shop.busy(true);
    for args in [
        json!({ "document": a, "type": "invert" }),
        json!({ "type": "invert" }),
    ] {
        let answer = r.ask("add_adjustment", args).await;
        assert!(answer.to_string().contains("dialog open"), "{answer}");
    }
    assert_eq!(r.desk.verbs().len(), n);
    // What only asks goes through, and says it itself.
    assert_eq!(r.ask("status", json!({})).await["t"], "result");
    shop.busy(false);
    assert_ne!(r.edit(&a).await["result"]["isError"], true);
    assert!(r.desk.alive() && r.told().is_empty() && r.lost().is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_photos_in_photoshop_outlive_the_engine() {
    let (mut r, shop) = in_photoshop("ps-engine", true);
    shop.open("C:/x/tax.psd");
    let a = r.open("a.jpg").await;
    r.desk.next(Step::Never);
    let answer = r.edit(&a).await;
    let text = answer["message"].as_str().unwrap();
    assert!(text.contains("may still finish"), "{text}");
    assert!(!text.contains("closed") && !text.contains("gone"), "{text}");
    assert!(!r.desk.alive());
    // The next one is told which photos are ours, and goes on with the same number.
    r.edit(&a).await;
    let ours = Ours {
        run: "400".into(),
        documents: vec!["ps:12".into()],
    };
    assert_eq!(*r.stage.ours.lock().unwrap(), [ours]);
    let desk = r.stage.desks.lock().unwrap()[0].clone();
    assert_eq!(desk.verbs(), ["add_adjustment"]);
    assert!(r.told().is_empty() && r.lost().is_empty());
}

#[tokio::test(start_paused = true)]
async fn turning_it_off_leaves_photoshop_as_it_is() {
    let (mut r, shop) = in_photoshop("ps-off", true);
    let theirs = shop.open("C:/x/tax.psd");
    r.on_the_phone();
    r.open_from_phone().await;
    let phone = r.number("ps:12").await.unwrap();
    r.edit(&phone).await;
    let said = r.finish(true).await.unwrap();
    assert!(said.contains("still open in Photoshop"), "{said}");
    assert!(r.desk.kept().is_empty() && r.lost().is_empty());
    assert_eq!(shop.open.lock().unwrap().len(), 2);
    // Turned on again, an app goes on with the same photo, which still knows where it came from.
    let shared = r.session.shared.clone();
    on_again(&mut r, shared.clone());
    let a = r.export("done.jpg", json!({ "document": phone })).await;
    assert_ne!(a["result"]["isError"], true, "{a}");
    assert_eq!(r.sent(), ["done.jpg"]);
    let other = r.number(&theirs).await.unwrap();
    r.finish(true).await;
    // Held to ours by then, the other one is gone for it.
    let own = Shared {
        open_too: false,
        ..shared.clone()
    };
    shop.close(&theirs);
    on_again(&mut r, own);
    assert_eq!(r.session.photos.lock().unwrap().ours().documents, ["ps:12"]);
    assert_eq!(r.edit(&other).await["result"]["isError"], true);
    r.finish(true).await;
    // With the other editor, none of it holds.
    let craft = Shared {
        editor: EditorApp::Photocraft,
        ..shared
    };
    assert_eq!(r.session.leaves().go_on(&craft).ours(), Ours::default());
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_the_person_closes_in_photoshop_is_told_only_when_it_was_not_saved() {
    let (mut r, shop) = in_photoshop("ps-closed", true);
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    r.edit(&a).await;
    r.export("x.jpg", json!({ "document": a })).await;
    shop.close("ps:11");
    r.edit(&b).await;
    assert_eq!(r.told(), "");
    shop.close("ps:12");
    assert!(r.number("ps:12").await.is_none());
    assert!(r.told().contains("not open in Photoshop any more"));
    assert_eq!(r.unsaved(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_was_open_already_stays_the_persons() {
    let (mut r, shop) = in_photoshop("ps-already", true);
    let theirs = shop.open("C:/x/tax.psd");
    r.number(&theirs).await.unwrap();
    let said = |document: &str, more: Value| json!({ "structuredContent": { "document": document, "already_open": more, "run": "400" } });
    let ours = |r: &Rig| r.session.photos.lock().unwrap().ours().documents;
    // Said to be, or not said: it was there before the call.
    for more in [json!(true), json!(false), Value::Null] {
        let (_, id) = r
            .session
            .settle_by_answer("open_photo", &said(&theirs, more), None);
        assert!(id.is_some() && ours(&r).is_empty());
    }
    r.session
        .settle_by_answer("open_photo", &said("ps:40", json!(true)), None);
    assert!(ours(&r).is_empty());
    r.session
        .settle_by_answer("open_photo", &said("ps:41", Value::Null), None);
    assert_eq!(ours(&r), ["ps:41"]);
}

#[tokio::test(start_paused = true)]
async fn a_checkpoint_does_not_outlive_photoshop_nor_a_stretch_of_remote_control() {
    let (mut r, shop) = in_photoshop("ps-marks", true);
    let theirs = shop.open("C:/x/tax.psd");
    let id = r.number(&theirs).await.unwrap();
    r.edit(&id).await;
    shop.again(&[(11, "C:/x/tax.psd")]);
    let again = r.number(&theirs).await.unwrap();
    assert_ne!(again, id);
    r.edit(&again).await;
    r.edit(&again).await;
    assert_eq!(shop.marks.lock().unwrap().len(), 2);
    // The same photo, the next day.
    r.finish(true).await;
    let shared = r.session.shared.clone();
    on_again(&mut r, shared);
    r.edit(&again).await;
    assert_eq!(shop.marks.lock().unwrap().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn what_the_person_did_by_hand_is_kept_when_an_app_closes_the_photo() {
    let (mut r, shop) = in_photoshop("ps-hand", true);
    // Never edited from here, and edited and exported: Photoshop says there is more in both.
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    r.edit(&b).await;
    r.export("done.jpg", json!({ "document": b })).await;
    for photo in [&a, &b] {
        let answer = r.ask("close_photo", json!({ "document": photo })).await;
        assert_ne!(answer["result"]["isError"], true, "{answer}");
    }
    assert_eq!(r.desk.kept(), ["ps:11", "ps:12"]);
    assert!(shop.open.lock().unwrap().is_empty());
    // With everything saved there is nothing to keep.
    let c = r.open("a.jpg").await;
    shop.clean.lock().unwrap().push("ps:13".into());
    r.ask("close_photo", json!({ "document": c })).await;
    assert!(r.desk.kept().len() == 2 && shop.open.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_photo_in_photoshop_that_cannot_be_kept_stays_open() {
    let shop = Arc::new(Shop::default());
    let no_save = Allow {
        save: false,
        ..BOTH_WAYS
    };
    let mut r = rig_on("ps-nosave", no_save, Some(shop.clone()), true);
    let a = r.open("a.jpg").await;
    let answer = r.ask("close_photo", json!({ "document": a })).await;
    assert!(
        answer.to_string().contains("Save is switched off"),
        "{answer}"
    );
    assert!(!r.desk.verbs().contains(&"close_photo".to_string()));
    shop.clean.lock().unwrap().push("ps:11".into());
    let answer = r.ask("close_photo", json!({ "document": a })).await;
    assert_ne!(answer["result"]["isError"], true, "{answer}");

    let (mut r, shop) = in_photoshop("ps-nokeep", true);
    let a = r.open("a.jpg").await;
    r.desk.unkeepable.lock().unwrap().push("ps:11".into());
    let answer = r.ask("close_photo", json!({ "document": a })).await;
    assert!(answer.to_string().contains("stays open"), "{answer}");
    assert_eq!(shop.open.lock().unwrap().len(), 1);
    assert!(r.lost().is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_edit_that_names_no_photo_never_reaches_the_persons() {
    let (mut r, shop) = in_photoshop("ps-unnamed", true);
    shop.open("C:/x/tax.psd");
    let a = r.open("a.jpg").await;
    r.ask("close_photo", json!({ "document": a })).await;
    let n = r.desk.verbs().len();
    let answer = r.ask("add_adjustment", json!({ "type": "invert" })).await;
    assert!(
        answer.to_string().contains("opened by the person"),
        "{answer}"
    );
    assert_eq!(r.desk.verbs().len(), n);
    // Asking what is open is about none.
    for (what, asked) in [("documents", true), ("layers", false)] {
        let answer = r.ask("inspect", json!({ "what": what })).await;
        assert_eq!(answer["result"]["isError"] != true, asked, "{answer}");
    }
    assert!(shop.marks.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_photo_that_is_left_out_is_not_named_and_no_answer_says_which_photoshop_it_is() {
    let (mut r, shop) = in_photoshop("ps-names", false);
    let a = r.open("a.jpg").await;
    let answer = r.ask("status", json!({})).await;
    let said = &answer["result"]["structuredContent"];
    assert_eq!(said["documents"][0]["document"], a);
    assert!(said.get("run").is_none(), "{answer}");
    // It turns up between the look at what is open and the answer.
    r.desk.next(Step::After(Duration::from_secs(1)));
    r.send("status", json!({}));
    r.a_moment().await;
    shop.open("C:/x/tax.psd");
    let answer = r.answer().await;
    assert_eq!(answer["result"]["isError"], true);
    assert!(!answer.to_string().contains("tax"), "{answer}");
}

#[tokio::test(start_paused = true)]
async fn a_photoshop_too_slow_for_the_call_is_not_asked_for_it() {
    let (mut r, shop) = in_photoshop("ps-slow", true);
    let a = r.open("a.jpg").await;
    let n = r.desk.verbs().len();
    // A grant here lasts three minutes.
    for (slow, made) in [(175_001, false), (175_000, true)] {
        *shop.slow.lock().unwrap() = Duration::from_millis(slow);
        let answer = r.edit(&a).await;
        assert_eq!(!answer.to_string().contains("nothing was done"), made);
        assert_eq!(r.desk.verbs().len() > n, made, "{answer}");
    }
}

#[test]
fn an_engine_that_stops_in_photoshop_leaves_the_photos_open() {
    let text = ended_text(&CallEnd::Gone, EditorApp::Photoshop);
    assert!(text.contains("may have been done") && text.contains("still open"));
    assert!(!ended_text(&CallEnd::Gone, EditorApp::Photocraft).contains("still open"));
}

#[tokio::test(start_paused = true)]
async fn a_layout_shows_only_photos_that_are_open_here_and_is_ours_to_go_on_with() {
    let (mut r, shop) = in_photoshop("ps-layout", false);
    shop.open("C:/x/tax.psd");
    let a = r.open("a.jpg").await;
    let page = |op: &str, photos: Value| json!({ "op": op, "html": "<p>Hi</p>", "width": 100, "height": 100, "photos": photos });
    r.ask("make_graphic", page("preview", json!({ "p1": a })))
        .await;
    assert_eq!(
        r.desk.seen.lock().unwrap().last().unwrap().1["photos"],
        json!({ "p1": "ps:12" })
    );
    assert_eq!(r.unsaved(), 0, "a picture of a layout is no work");
    // One that is closed, or never was: nothing is made.
    let n = r.desk.verbs().len();
    let answer = r
        .ask(
            "make_graphic",
            page("build", json!({ "p1": a, "p2": "pc:1" })),
        )
        .await;
    assert!(answer.to_string().contains("not open here"), "{answer}");
    assert_eq!(r.desk.verbs().len(), n);

    let answer = r
        .ask("make_graphic", page("build", json!({ "p1": a })))
        .await;
    let made = answer["result"]["structuredContent"]["document"].clone();
    let made = made.as_str().unwrap().to_string();
    assert!(made.starts_with("pc:") && made != a, "{answer}");
    assert_eq!(r.unsaved(), 1);
    assert!(shop.marks.lock().unwrap().is_empty());
    r.edit(&made).await;
    assert_eq!(r.last().1, "ps:13");
    // Closed before it was saved, it is kept with its layers.
    r.ask("close_photo", json!({ "document": made })).await;
    assert_eq!(r.desk.kept(), ["ps:13"]);
}

#[tokio::test(start_paused = true)]
async fn a_layout_never_shows_a_photo_that_may_be_another_by_now() {
    for all in [true, false] {
        let (mut r, shop) = in_photoshop("ps-layout-id", all);
        let a = r.open("a.jpg").await;
        let page = |photos: Value| json!({ "op": "preview", "html": "<p>Hi</p>", "width": 100, "height": 100, "photos": photos });
        let n = r.desk.verbs().len();
        // Photoshop does not say what is open.
        shop.busy(true);
        let answer = r.ask("make_graphic", page(json!({ "p1": a }))).await;
        assert!(answer.to_string().contains("dialog open"), "{answer}");
        assert_eq!(r.desk.verbs().len(), n);
        // One that shows no photo is about none.
        r.ask("make_graphic", page(json!({}))).await;
        assert_eq!(r.desk.verbs().len(), n + 1);
        shop.busy(false);
        // Started again, it uses the same id for another photo.
        shop.again(&[(11, "C:/x/tax.psd")]);
        let answer = r.ask("make_graphic", page(json!({ "p1": a }))).await;
        assert!(answer.to_string().contains("not open here"), "{answer}");
        assert_eq!(r.desk.verbs().len(), n + 1);
    }
}

#[tokio::test(start_paused = true)]
async fn a_design_that_is_not_finished_is_never_ours_and_is_said() {
    let page = json!({ "op": "build", "html": "<p>Hi</p>", "width": 100, "height": 100 });
    // Refused: nothing is known of a new document, and nobody is told of one.
    let (mut r, shop) = in_photoshop("ps-layout-no", false);
    r.desk.next(Step::Refused);
    r.ask("make_graphic", page.clone()).await;
    assert_eq!(r.unsaved(), 0);
    assert!(r.told().is_empty());
    drop(shop);
    // Over its time.
    let (mut r, _shop) = in_photoshop("ps-layout-late", false);
    r.desk.next(Step::Never);
    let answer = r.ask("make_graphic", page.clone()).await;
    let text = answer["message"].as_str().unwrap();
    assert!(
        text.contains("half finished") && !text.contains("this one"),
        "{text}"
    );
    assert_eq!(r.unsaved(), 0);
    assert!(r.session.photos.lock().unwrap().ours().documents.is_empty());
    assert_eq!(r.told().matches("cut short").count(), 1);
    // Turned off meanwhile, it gets the time that work gets.
    let (mut r, shop) = in_photoshop("ps-layout-off", false);
    r.desk
        .next(Step::After(OFF_WITH_WORK - Duration::from_secs(1)));
    r.send("make_graphic", page);
    r.a_moment().await;
    r.finish(true).await;
    assert_eq!(shop.open.lock().unwrap().len(), 1);
    assert!(r.told().contains("cut short"), "{}", r.told());
}

#[tokio::test(start_paused = true)]
async fn a_design_that_was_cut_short_says_why_first() {
    let long: &'static str = "No room is left. ".repeat(30).leak();
    for (step, why) in [
        (
            Step::Fails("The page is not valid HTML."),
            "The page is not valid HTML. The design",
        ),
        (
            Step::Fails("The page is not valid HTML"),
            "The page is not valid HTML. The design",
        ),
        (Step::Fails(long), "No room is left. No room"),
        (Step::Breaks, "The editing engine stopped. The design"),
    ] {
        let (mut r, _shop) = in_photoshop("ps-layout-why", false);
        r.desk.next(step);
        let page = json!({ "op": "build", "html": "<p>Hi</p>", "width": 100, "height": 100 });
        let answer = r.ask("make_graphic", page).await;
        let text = answer["message"].as_str().unwrap();
        assert!(text.starts_with(why), "{text}");
        assert!(text.ends_with(HALF_BUILT), "{text}");
        // Connect passes on the first 600 characters.
        assert!(text.chars().count() <= 600, "{text}");
    }
}

fn step(tool: &str, args: Value) -> Value {
    json!({ "tool": tool, "args": args })
}

#[tokio::test(start_paused = true)]
async fn each_step_is_a_call_of_its_own_held_to_all_that_a_call_is_held_to() {
    let mut r = rig("steps", Allow::default());
    let file = r.session.shared.folders[0].join("a.jpg");
    let outside = r.root.join("Private.jpg");
    std::fs::write(&outside, "x").unwrap();
    let a = r
        .ask(
            "run_steps",
            json!({ "steps": [
                step("open_photo", json!({ "file_path": file })),
                step("crop", json!({ "aspect": "4:5" })),
                step("export_photo", json!({ "file_path": "a-done.jpg" })),
                step("place_image", json!({ "file_path": outside })),
                step("crop", json!({ "aspect": "1:1" })),
            ] }),
        )
        .await;
    // The engine is never handed the list, only the steps, and none after the one that was refused.
    assert_eq!(r.desk.verbs(), ["open_photo", "crop", "export_photo"]);
    let said = a["result"]["content"][0]["text"].as_str().unwrap();
    assert!(said.starts_with("3 of 5 steps were done."), "{said}");
    assert!(said.contains("FAILED 4. place_image"), "{said}");
    assert_eq!(a["result"]["isError"], true);
    let told = &a["result"]["structuredContent"];
    assert_eq!(
        (&told["completed"], &told["failed"]),
        (&json!(3), &json!(1))
    );
    let id = r.session.photos.lock().unwrap().open.ids()[0];
    assert_eq!(told["steps"][0]["document"], format!("pc:{id}"));
    // The new file's name was made a path in the output folder, as for a call by itself.
    let seen = r.desk.seen.lock().unwrap();
    let to = r.session.shared.output.join("a-done.jpg");
    assert_eq!(seen[2].1["file_path"], json!(to));
}

#[tokio::test(start_paused = true)]
async fn a_step_that_names_no_photo_works_on_the_one_a_step_before_it_opened() {
    let mut r = rig("stepsdoc", Allow::default());
    r.open("b.jpg").await;
    let file = r.session.shared.folders[0].join("a.jpg");
    let list = json!({ "steps": [
        step("open_photo", json!({ "file_path": file })),
        step("crop", json!({ "aspect": "4:5" })),
        step("close_photo", json!({})),
        step("crop", json!({ "aspect": "1:1" })),
    ] });
    let a = r.ask("run_steps", list).await;
    assert_ne!(a["result"]["isError"], true, "{a}");
    let seen = r.desk.seen.lock().unwrap().clone();
    let on: Vec<_> = seen.iter().map(|s| s.1["document"].clone()).collect();
    // Once that one is closed, the only photo there is meant, as ever.
    assert_eq!(
        on[2..],
        [json!("pc:1"), json!("pc:1"), json!("pc:0")],
        "{seen:?}"
    );
    // With two open and none of them from this list, the app has to say.
    r.open("a.jpg").await;
    let list = json!({ "steps": [step("crop", json!({ "aspect": "1:1" }))] });
    let a = r.ask("run_steps", list).await;
    assert!(a.to_string().contains("More than one photo"), "{a}");
}

#[tokio::test(start_paused = true)]
async fn steps_go_on_after_a_failed_one_only_when_asked_and_never_past_a_failed_open() {
    let mut r = rig("stepson", Allow::default());
    let a = r.open("a.jpg").await;
    let bad = step(
        "export_photo",
        json!({ "file_path": "no/such.jpg", "document": a }),
    );
    let crop = step("crop", json!({ "aspect": "4:5", "document": a }));
    let list = |s: Value| json!({ "steps": s, "on_error": "continue" });
    let said = r.ask("run_steps", list(json!([bad, crop]))).await;
    assert_ne!(said["result"]["isError"], true, "{said}");
    assert_eq!(r.desk.verbs(), ["open_photo", "crop"]);
    let gone = step("open_photo", json!({ "file_path": "C:/nowhere.jpg" }));
    let said = r.ask("run_steps", list(json!([gone, crop]))).await;
    assert_eq!(said["result"]["isError"], true, "{said}");
    assert_eq!(r.desk.verbs(), ["open_photo", "crop"]);
}

#[tokio::test(start_paused = true)]
async fn a_list_that_did_nothing_is_no_success_also_when_it_went_on() {
    let mut r = rig("stepsnone", Allow::default());
    let a = r.open("a.jpg").await;
    let bad = step(
        "export_photo",
        json!({ "file_path": "no/such.jpg", "document": a }),
    );
    let crop = step("crop", json!({ "aspect": "4:5", "document": a }));
    for (steps, failed) in [
        (json!([bad]), true),
        (json!([bad, bad]), true),
        (json!([bad, crop]), false),
        (json!([crop, bad]), false),
    ] {
        let list = json!({ "steps": steps, "on_error": "continue" });
        let said = r.ask("run_steps", list).await;
        assert_eq!(said["result"]["isError"], failed, "{said}");
    }
}

#[tokio::test(start_paused = true)]
async fn steps_in_full_come_with_the_fields_of_each_answer() {
    let mut r = rig("stepsfull", Allow::default());
    let a = r.open("a.jpg").await;
    let crop = step("crop", json!({ "aspect": "4:5", "document": a }));
    let list = |how: &str| json!({ "steps": [crop, crop, crop], "return": how });
    let fields = |said: &Value| {
        let steps = said["result"]["structuredContent"]["steps"].as_array();
        let each = steps
            .unwrap()
            .iter()
            .map(|s| s["structuredContent"].clone());
        each.collect::<Vec<_>>()
    };
    *r.desk.more.lock().unwrap() = 10;
    let said = r.ask("run_steps", list("summary")).await;
    assert_eq!(fields(&said), vec![Value::Null; 3]);
    let said = r.ask("run_steps", list("full")).await;
    // With the number that the app knows the photo by, as in the answer to a call by itself.
    let one = json!({ "document": a, "more": "x".repeat(10) });
    assert_eq!(fields(&said), vec![one; 3]);
    assert!(!said.to_string().contains("too large"), "{said}");

    // Connect drops all the fields of an answer when there are more than 200,000 characters of them.
    *r.desk.more.lock().unwrap() = 80_000;
    let said = r.ask("run_steps", list("full")).await;
    let told = &said["result"]["structuredContent"];
    assert!(told.to_string().len() < 200_000);
    assert_eq!(told["completed"], 3);
    assert_eq!(fields(&said), vec![Value::Null; 3]);
    assert!(said.to_string().contains("too large to send"), "{said}");
}

#[tokio::test(start_paused = true)]
async fn steps_stop_when_the_person_stops_them_and_what_was_done_is_told() {
    let mut r = rig("stepsstop", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk.next(Step::After(Duration::from_secs(1)));
    let crop = step("crop", json!({ "aspect": "4:5", "document": a }));
    let id = r.send("run_steps", json!({ "steps": [crop, crop, crop] }));
    r.a_moment().await;
    r.a_moment().await;
    r.session.cancel(&id);
    let said = r.answer().await;
    assert_eq!(
        (&said["t"], &said["code"]),
        (&json!("error"), &json!("canceled"))
    );
    let why = said["message"].as_str().unwrap();
    assert!(why.contains("ok 1. crop"), "{why}");
    assert_eq!(r.desk.verbs().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn what_was_done_is_told_whole_when_a_long_list_is_stopped() {
    let mut r = rig("stepslong", Allow::default());
    let a = r.open("a.jpg").await;
    r.desk.next(Step::After(Duration::from_secs(1)));
    let look = step("get_histogram", json!({ "document": a }));
    let id = r.send("run_steps", json!({ "steps": vec![look; 25] }));
    tokio::time::sleep(Duration::from_millis(23_500)).await;
    r.session.cancel(&id);
    let said = r.answer().await;
    let why = said["message"].as_str().unwrap();
    // Connect passes on the first 600 characters.
    let first: String = why.chars().take(600).collect();
    assert!(
        first.contains("23 of 25") && first.contains("ok 1. get"),
        "{why}"
    );
    // The step that was running is told of before the rest.
    let last = first.lines().nth(1).unwrap();
    assert!(last.starts_with("FAILED 24. get"), "{why}");
    assert!(last.contains("may have been done"), "{why}");
}

#[tokio::test(start_paused = true)]
async fn a_step_whose_answer_never_came_ends_the_list_and_is_no_success() {
    for at_the_end in [true, false] {
        let mut r = rig(&format!("stepsgone{at_the_end}"), Allow::default());
        let a = r.open("a.jpg").await;
        r.desk.next(Step::Never);
        let crop = step("crop", json!({ "aspect": "4:5", "document": a }));
        let n = if at_the_end { 1 } else { 2 };
        let list = json!({ "steps": vec![crop; n], "on_error": "continue" });
        let said = r.ask("run_steps", list).await;
        assert_eq!(said["result"]["isError"], true, "{said}");
        let text = said["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("FAILED 1. crop"), "{text}");
        assert!(text.contains("may have been done"), "{text}");
        assert_eq!(r.desk.verbs(), ["open_photo", "crop"]);
    }
}

#[tokio::test(start_paused = true)]
async fn photos_a_batch_or_a_set_left_open_in_photoshop_are_told_of() {
    let batch = |op: &str| json!({ "op": op, "output_folder": "small" });
    for (verb, args, text) in [
        (
            "batch",
            batch("run"),
            "A photo it was working on may still be open",
        ),
        ("batch", batch("preview"), ""),
        (
            "edit_set",
            json!({ "op": "refit", "set": "ab12" }),
            "first photo has the edits",
        ),
        ("edit_set", json!({ "op": "status", "set": "ab12" }), ""),
    ] {
        for stops in [true, false] {
            let (mut r, _) = in_photoshop(
                &format!("cut{verb}{}{stops}", args["op"].as_str().unwrap()),
                false,
            );
            let mut args = args.clone();
            if verb == "batch" {
                let file = r.session.shared.folders[0].join("a.jpg");
                args["input_files"] = json!([file]);
            }
            r.desk.next(Step::Never);
            let id = r.send(verb, args.clone());
            r.a_moment().await;
            if stops {
                r.session.cancel(&id);
            }
            let said = r.answer().await;
            assert_eq!(said["t"], "error", "{said}");
            for told in [said["message"].as_str().unwrap(), &r.told()] {
                assert_eq!(
                    told.contains("may still be open"),
                    !text.is_empty(),
                    "{verb} {told}"
                );
                assert!(told.contains(text), "{verb} {told}");
            }
            // One that ends as it should says nothing of it.
            let (mut r, _) = in_photoshop(
                &format!("whole{verb}{}{stops}", args["op"].as_str().unwrap()),
                false,
            );
            if verb == "batch" {
                let file = r.session.shared.folders[0].join("a.jpg");
                args["input_files"] = json!([file]);
            }
            let said = r.ask(verb, args).await;
            assert_eq!(said["t"], "result", "{said}");
            assert!(!r.told().contains("may still be open"));
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_step_does_not_begin_with_too_little_time_left_to_end() {
    let mut r = rig("stepstime", Allow::default());
    let a = r.open("a.jpg").await;
    // Of the 180 s of a call.
    r.desk.next(Step::After(Duration::from_secs(55)));
    let crop = step("crop", json!({ "aspect": "4:5", "document": a }));
    let said = r
        .ask("run_steps", json!({ "steps": [crop, crop, crop, crop] }))
        .await;
    assert_eq!(r.desk.verbs().len(), 3);
    assert!(r.desk.alive());
    assert_eq!(said["result"]["structuredContent"]["completed"], 2);
    assert_eq!(said["result"]["structuredContent"]["stopped"], true);
    assert!(said.to_string().contains("another call"), "{said}");
}

#[tokio::test(start_paused = true)]
async fn the_hero_of_a_set_is_ours_to_go_on_with_and_a_plan_is_no_work_to_keep() {
    let (mut shop, _) = in_photoshop("setshop", false);
    for r in [&mut rig("setpc", Allow::default()), &mut shop] {
        let folder = &r.session.shared.folders[0];
        let sources = [folder.join("a.jpg"), folder.join("b.jpg")];
        let start = json!({ "op": "start", "mindset": "romantic", "sources": sources });
        let a = r.ask("edit_set", start).await;
        let hero = a["result"]["structuredContent"]["document"].clone();
        assert!(hero.as_str().is_some_and(|d| d.starts_with("pc:")), "{a}");
        let plan = json!({ "op": "review", "document": hero });
        let a = r.ask("plan_edit", plan).await;
        assert_ne!(a["result"]["isError"], true, "{a}");
        assert_eq!(r.unsaved(), 0);
        r.edit(hero.as_str().unwrap()).await;
        assert_eq!(r.unsaved(), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn photos_compared_in_a_plan_are_ones_that_are_open_here() {
    let mut r = rig("compare", Allow::default());
    let a = r.open("a.jpg").await;
    let b = r.open("b.jpg").await;
    let review = |d: [&str; 2]| json!({ "op": "review", "documents": d });
    r.ask("plan_edit", review([&b, &a])).await;
    let args = r.desk.seen.lock().unwrap().last().unwrap().1.clone();
    assert_eq!(args["documents"], json!(["pc:1", "pc:0"]));
    assert!(args.get("document").is_none());
    let n = r.desk.verbs().len();
    let said = r.ask("plan_edit", review([&a, "pc:0"])).await;
    assert_eq!(said["result"]["isError"], true, "{said}");
    assert_eq!(r.desk.verbs().len(), n);
    let find = json!({ "op": "find", "request": "warm and soft" });
    let said = r.ask("plan_edit", find).await;
    assert_ne!(said["result"]["isError"], true, "{said}");
}

#[tokio::test(start_paused = true)]
async fn a_thing_is_cut_out_only_of_a_photo_that_is_open_here_and_into_one_that_is_named() {
    let mut r = rig("cutout", Allow::default());
    let a = r.open("a.jpg").await;
    let file = r.session.shared.folders[0].join("a.jpg");
    let last = |r: &Rig| r.desk.seen.lock().unwrap().last().unwrap().1.clone();
    // Only the photo the thing comes from may be open, so a file goes into none that is not named.
    for more in [
        json!({ "op": "cut_out" }),
        json!({ "label": "dog" }),
        json!({ "region": { "x": 1, "y": 2, "width": 3, "height": 4 } }),
    ] {
        let mut args = more.clone();
        args["file_path"] = json!(file);
        let n = r.desk.verbs().len();
        let said = r.ask("place_image", args.clone()).await;
        assert_eq!(said["result"]["isError"], true, "{more}");
        assert!(said.to_string().contains("which open photo"), "{said}");
        assert_eq!(r.desk.verbs().len(), n);
        args["document"] = json!(a);
        r.ask("place_image", args).await;
        assert_eq!(last(&r)["document"], "pc:0");
    }
    // A picture that is only placed goes on the one that is open, as ever.
    r.ask("place_image", json!({ "op": "file", "file_path": file }))
        .await;
    assert_eq!(last(&r)["document"], "pc:0");
    let b = r.open("b.jpg").await;
    let cut = |from: &str, into: &str| json!({ "op": "cut_out", "label": "dog", "from_document": from, "document": into });
    r.ask("place_image", cut(&b, &a)).await;
    assert_eq!(
        (&last(&r)["from_document"], &last(&r)["document"]),
        (&json!("pc:1"), &json!("pc:0"))
    );
    // As a step too.
    let list = json!({ "steps": [step("place_image", cut(&b, &a))] });
    r.ask("run_steps", list).await;
    assert_eq!(
        (&last(&r)["from_document"], &last(&r)["document"]),
        (&json!("pc:1"), &json!("pc:0"))
    );
    // Closed, or never open here: the editor is not asked.
    r.ask("close_photo", json!({ "document": b })).await;
    let closed = b;
    // After a step that opened a photo, that one is meant.
    let list = json!({ "steps": [
        step("open_photo", json!({ "file_path": r.session.shared.folders[0].join("b.jpg") })),
        step("place_image", json!({ "op": "cut_out", "label": "dog", "file_path": file })),
    ] });
    let said = r.ask("run_steps", list).await;
    assert_ne!(said["result"]["isError"], true, "{said}");
    assert_eq!(last(&r)["document"], "pc:1");
    let n = r.desk.verbs().len();
    for from in [closed.as_str(), "pc:999999"] {
        let said = r.ask("place_image", cut(from, &a)).await;
        assert!(said.to_string().contains("is not open here"), "{said}");
        let list = json!({ "steps": [step("place_image", cut(from, &a))] });
        let said = r.ask("run_steps", list).await;
        assert!(said.to_string().contains("is not open here"), "{said}");
    }
    assert_eq!(r.desk.verbs().len(), n);
}

#[tokio::test(start_paused = true)]
async fn a_new_design_is_planned_without_the_photos_that_are_open() {
    let (mut shared, all) = in_photoshop("designall", true);
    let (mut own, ours) = in_photoshop("designown", false);
    for shop in [&all, &ours] {
        shop.open("C:/x/tax.psd");
    }
    let design = json!({ "op": "plan", "job": "design" });
    for r in [
        &mut rig("designpc", Allow::default()),
        &mut shared,
        &mut own,
    ] {
        // None, one and several of them.
        for name in ["a.jpg", "b.jpg", ""] {
            let said = r.ask("plan_edit", design.clone()).await;
            assert_ne!(said["result"]["isError"], true, "{said}");
            assert_eq!(r.last(), ("plan_edit".into(), Value::Null));
            if !name.is_empty() {
                r.open(name).await;
            }
        }
        // Not the photo that a step before it opened, either.
        let file = r.session.shared.folders[0].join("a.jpg");
        let steps = [
            step("open_photo", json!({ "file_path": file })),
            step("plan_edit", design.clone()),
        ];
        r.ask("run_steps", json!({ "steps": steps })).await;
        assert_eq!(r.last(), ("plan_edit".into(), Value::Null));
        let photo = json!({ "op": "plan", "job": "food" });
        let said = r.ask("plan_edit", photo).await;
        assert_eq!(said["result"]["isError"], true, "{said}");
    }
    for shop in [&all, &ours] {
        assert!(shop.marks.lock().unwrap().is_empty());
    }
}

#[tokio::test(start_paused = true)]
async fn a_font_from_words_takes_no_photo_and_one_from_a_photo_only_reads_it() {
    let (mut shop, desk) = in_photoshop("fontshop", true);
    let theirs = desk.open("C:/x/sign.psd");
    let words = json!({ "op": "draw", "styles": [{ "start": "marker" }] });
    for r in [&mut rig("fontpc", Allow::default()), &mut shop] {
        let id = r.open("a.jpg").await;
        // Not the photo that is open, nor the one that a step before it opened.
        let said = r.ask("make_font", words.clone()).await;
        assert_ne!(said["result"]["isError"], true, "{said}");
        assert_eq!(r.last(), ("make_font".into(), Value::Null));
        let file = r.session.shared.folders[0].join("b.jpg");
        let steps = [
            step("open_photo", json!({ "file_path": file })),
            step("make_font", words.clone()),
        ];
        r.ask("run_steps", json!({ "steps": steps })).await;
        assert_eq!(r.last(), ("make_font".into(), Value::Null));
        let photo = json!({ "op": "draw", "document": id, "whose": "mine" });
        let said = r.ask("make_font", photo).await;
        assert_ne!(said["result"]["isError"], true, "{said}");
        assert_eq!(r.unsaved(), 0);
    }
    // The person's own photo, open there before.
    let id = shop.number(&theirs).await.unwrap();
    let photo = json!({ "op": "draw", "document": id, "whose": "mine" });
    let said = shop.ask("make_font", photo.clone()).await;
    assert_ne!(said["result"]["isError"], true, "{said}");
    assert_eq!(shop.last(), ("make_font".into(), json!(theirs)));
    assert!(desk.marks.lock().unwrap().is_empty());
    // A dialog in Photoshop is in the way of reading a photo there, and of nothing else.
    desk.busy.store(true, Ordering::SeqCst);
    let said = shop.ask("make_font", photo).await;
    assert_eq!(said["result"]["isError"], true, "{said}");
    let said = shop.ask("make_font", words).await;
    assert_ne!(said["result"]["isError"], true, "{said}");
}

#[tokio::test(start_paused = true)]
async fn a_font_is_not_begun_in_steps_without_the_time_it_may_take() {
    // A call has 180 seconds here, and a font wants four fifths of them.
    for (first, begun) in [(36_000, true), (36_001, false)] {
        let mut r = rig("fontsteps", Allow::default());
        let id = r.open("a.jpg").await;
        *r.desk.step.lock().unwrap() = Step::After(Duration::from_millis(first));
        let steps = [
            step("crop", json!({ "aspect": "4:5", "document": id })),
            step("make_font", json!({ "op": "draw", "words": "Moon" })),
        ];
        let said = r.ask("run_steps", json!({ "steps": steps })).await;
        assert_eq!(r.last().0 == "make_font", begun, "{said}");
        assert_eq!(said.to_string().contains("in another call"), !begun);
        // The photo is still open, in the same engine.
        assert!(r.stage.lost.lock().unwrap().is_empty());
        assert_eq!(r.session.photos.lock().unwrap().open.ids().len(), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn the_person_sees_which_font_a_step_saved() {
    let mut r = rig("fontname", Allow::default());
    let save = json!({ "op": "save", "font": "f1:B", "name": "Paper Moon" });
    let steps = [
        step("make_font", json!({ "op": "list" })),
        step("make_font", save),
    ];
    r.ask("run_steps", json!({ "steps": steps })).await;
    let last = r.stage.abouts.lock().unwrap().last().cloned();
    assert_eq!(last.unwrap(), "make_font, make_font save Paper Moon");
}

#[tokio::test(start_paused = true)]
async fn the_folder_for_a_batch_is_made_in_the_output_folder() {
    let mut r = rig("batchdir", Allow::default());
    let shared = r.session.shared.clone();
    let args = json!({ "op": "run", "source_folder": shared.folders[0], "output_folder": "small" });
    r.ask("batch", args).await;
    assert!(shared.output.join("small").is_dir());
    let seen = r.desk.seen.lock().unwrap();
    assert_eq!(
        seen[0].1["output_folder"],
        json!(shared.output.join("small"))
    );
    assert_eq!(seen[0].1["input_files"].as_array().unwrap().len(), 2);
}
