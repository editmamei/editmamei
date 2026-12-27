//! An engine of its own for remote calls, held to the shared folders and to one editor: a PhotoCraft of its own, out of
//! sight, or the Photoshop that the person has open. It is separate from the app's chat. Only `policy::decide` hands it
//! calls.

use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::oneshot;

use super::documents::{Found, Listed, Ours};
use super::policy::{EditorApp, Shared};
use super::session::Editor;
use crate::engine::{kill_tree, read_line_lossy};
use crate::util::no_window;

const START_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a stopped step has to end by itself, before the editor is closed and the open photos with it.
pub const LAST_CHANCE: Duration = Duration::from_secs(20);
/// Messages that may wait for the engine to read them.
const MAX_UNREAD: usize = 16;

pub struct Limits {
    pub run: Duration,
    pub stop: Duration,
    /// Once remote control is turned off: the line is closed already, and this is only so the photo can be kept.
    pub off: Duration,
}

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

pub struct Engine {
    child: Mutex<Option<Child>>,
    /// To the thread that writes to it: an engine that reads nothing holds up that thread and nothing else.
    to: SyncSender<String>,
    waiting: Waiting,
    alive: Arc<AtomicBool>,
    next: AtomicU64,
    version: OnceLock<String>,
    editor: EditorApp,
}

pub enum CallEnd {
    Done(Value),
    /// The engine's own answer.
    Failed(String),
    /// The engine stopped: part of the call may have been done.
    Gone,
    /// It ran out of time, and its engine was ended.
    TooLong,
    /// `kept`: it ended by itself in time, so the photos are still open.
    Stopped {
        kept: bool,
    },
}

/// What stands between two folders in the engine's list of them.
pub const ROOTS_SEPARATOR: &str = if cfg!(windows) { ";" } else { ":" };

const GUARD: &str = "EDITMAMEI_REMOTE_CONTROL";

/// The engine's environment: one editor only, and where it may read and write. `ours`: what Photoshop calls the photos that
/// were opened there through remote control by an engine before this one.
pub fn env(shared: &Shared, ours: &Ours) -> Vec<(&'static str, OsString)> {
    let mut roots = OsString::new();
    for f in shared.folders.iter().chain([&shared.output]) {
        if !roots.is_empty() {
            roots.push(ROOTS_SEPARATOR);
        }
        roots.push(f);
    }
    let documents = if shared.open_too { "all" } else { "own" };
    let mut vars: Vec<(&'static str, OsString)> = match shared.editor {
        // A PhotoCraft of its own, out of sight: never the one the person has open.
        EditorApp::Photocraft => vec![("EDITMAMEI_PHOTOCRAFT", "headless".into())],
        EditorApp::Photoshop => vec![
            ("EDITMAMEI_PHOTOCRAFT", "off".into()),
            ("EDITMAMEI_REMOTE_DOCUMENTS", documents.into()),
            ("EDITMAMEI_REMOTE_OPENED", ours.documents.join(",").into()),
            ("EDITMAMEI_REMOTE_RUN", ours.run.clone().into()),
        ],
    };
    vars.extend([
        ("EDITMAMEI_EDITOR", shared.editor.id().into()),
        ("EDITMAMEI_PHOTOCRAFT_READ_ROOTS", roots),
        (
            "EDITMAMEI_PHOTOCRAFT_WRITE_ROOT",
            shared.output.clone().into_os_string(),
        ),
        // The engine's own check of every call, beside `policy::decide`.
        (GUARD, shared.allow.words().into()),
    ]);
    vars
}

/// Passes messages on until the engine, or this side, is gone.
fn writer(mut pipe: impl Write + Send + 'static) -> SyncSender<String> {
    let (to, lines) = sync_channel::<String>(MAX_UNREAD);
    std::thread::spawn(move || {
        for line in lines {
            if pipe
                .write_all(line.as_bytes())
                .and_then(|_| pipe.flush())
                .is_err()
            {
                return;
            }
        }
    });
    to
}

impl Engine {
    /// Starts it and waits until it answers with its editor there. Photoshop may be closed: the first photo opens it.
    pub async fn start(
        launcher: &Path,
        base: Vec<(&'static str, OsString)>,
        shared: &Shared,
        ours: &Ours,
    ) -> Result<Arc<Self>, String> {
        const NO: &str = "The editing engine could not start. Restart the app.";
        let mut cmd = Command::new(launcher);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .envs(base)
            .envs(env(shared, ours));
        no_window(&mut cmd);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|_| NO.to_string())?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            kill_tree(child);
            return Err(NO.into());
        };
        let waiting: Waiting = Arc::default();
        let alive = Arc::new(AtomicBool::new(true));
        let me = Arc::new(Self {
            child: Mutex::new(Some(child)),
            to: writer(stdin),
            waiting: waiting.clone(),
            alive: alive.clone(),
            next: AtomicU64::new(1),
            version: OnceLock::new(),
            editor: shared.editor,
        });
        let weak = Arc::downgrade(&me);
        std::thread::spawn(move || {
            let mut out = BufReader::new(stdout);
            while let Some(line) = read_line_lossy(&mut out) {
                let Ok(m) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if m.get("method").is_some() {
                    // The engine asks for nothing this side offers.
                    if let (Some(id), Some(me)) = (m.get("id"), weak.upgrade()) {
                        let _ = me.write(&json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}));
                    }
                } else if let Some(id) = m.get("id").and_then(Value::as_u64)
                    && let Some(tx) = waiting.lock().unwrap().remove(&id)
                {
                    let _ = tx.send(m);
                }
            }
            alive.store(false, Ordering::SeqCst);
            // Dropping them ends every wait.
            waiting.lock().unwrap().clear();
        });
        if let Err(e) = me.hello(shared.editor).await {
            me.stop();
            return Err(e);
        }
        Ok(me)
    }

    pub fn version(&self) -> &str {
        self.version.get().map_or("", String::as_str)
    }

    /// As `stop`, but done when it returns: the app is closing.
    pub fn stop_now(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Some(c) = self.child.lock().unwrap().take() {
            kill_tree(c);
        }
    }

    fn write(&self, m: &Value) -> Result<(), String> {
        let mut line = m.to_string();
        line.push('\n');
        self.to
            .try_send(line)
            .map_err(|_| "The editing engine stopped answering.".to_string())
    }

    fn ask(&self, method: &str, params: Value) -> Result<oneshot::Receiver<Value>, String> {
        self.ask_as(method, params).map(|(_, rx)| rx)
    }

    /// As `ask`, with the number the question went out under.
    fn ask_as(
        &self,
        method: &str,
        params: Value,
    ) -> Result<(u64, oneshot::Receiver<Value>), String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        self.write(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        // The reader may have ended before the wait was entered.
        if !self.alive() {
            self.waiting.lock().unwrap().remove(&id);
        }
        Ok((id, rx))
    }

    async fn answer(&self, method: &str, params: Value) -> Result<Value, String> {
        let rx = self.ask(method, params)?;
        match tokio::time::timeout(START_TIMEOUT, rx).await {
            Ok(Ok(mut m)) if m.get("result").is_some() => Ok(m["result"].take()),
            Ok(_) => Err("The editing engine stopped while starting. Restart the app.".into()),
            Err(_) => Err("The editing engine took too long to start. Try again.".into()),
        }
    }

    async fn hello(&self, editor: EditorApp) -> Result<(), String> {
        let init = self
            .answer(
                "initialize",
                json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"editmamei-desktop-remote","version":env!("CARGO_PKG_VERSION")}}),
            )
            .await?;
        self.write(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        let version = init["serverInfo"]["version"].as_str().unwrap_or("");
        let _ = self.version.set(version.chars().take(40).collect());
        let status = self
            .answer("tools/call", json!({"name":"status","arguments":{}}))
            .await?;
        // The pin to one editor is what keeps a remote call out of the others: an engine that does not know it is not
        // used at all.
        let there = the_editor(&status, editor)?;
        // Asked for something no remote call may do, it has to say no by itself. One that does not know how is not used.
        let refused = self
            .answer("tools/call", json!({"name":"run_steps","arguments":{}}))
            .await?;
        if refused["structuredContent"]["code"] != "remote_refused" {
            return Err(
                "This engine does not check remote calls. Update Editmamei Desktop.".into(),
            );
        }
        // The person's Photoshop may have photos open that nobody named: an engine that would take the active one is not
        // used. This call only looks, whatever becomes of it.
        if editor == EditorApp::Photoshop {
            let refused = self
                .answer("tools/call", json!({"name":"get_histogram","arguments":{}}))
                .await?;
            if refused["structuredContent"]["code"] != "remote_refused" {
                return Err(
                    "This engine does not tell your open photos apart. Update Editmamei Desktop."
                        .into(),
                );
            }
        }
        if !there {
            return Err(format!(
                "{} was not found on this computer. Install it, then turn on Remote control again.",
                editor.name()
            ));
        }
        Ok(())
    }

    /// A call of this app's own, not an AI app's: what is open, or a photo to keep. None when it did not work.
    async fn own(&self, verb: &str, args: Value, within: Duration) -> Option<Value> {
        let rx = self
            .ask("tools/call", json!({"name":verb,"arguments":args}))
            .ok()?;
        let mut m = tokio::time::timeout(within, rx).await.ok()?.ok()?;
        let r = m.get_mut("result")?.take();
        (r["isError"] != true).then_some(r)
    }
}

impl Editor for Engine {
    fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Ends it and everything it started. Safe to call twice.
    fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Some(c) = self.child.lock().unwrap().take() {
            std::thread::spawn(move || kill_tree(c));
        }
    }

    async fn keep(&self, document: &str, file: &Path, within: Duration) -> bool {
        let args = json!({ "file_path": file, "document": document });
        self.own("export_photo", args, within).await.is_some()
    }

    async fn mark(&self, document: &str, within: Duration) -> bool {
        let args = json!({ "op": "checkpoint", "document": document });
        self.own("history", args, within).await.is_some()
    }

    async fn documents(&self, within: Duration) -> Option<Listed> {
        let (verb, args) = match self.editor {
            EditorApp::Photocraft => ("status", json!({})),
            EditorApp::Photoshop => ("inspect", json!({ "what": "documents" })),
        };
        listed(&self.own(verb, args, within).await?, self.editor)
    }

    /// Runs one call the policy has passed. Ends early when `stop` resolves, and soon after `quit` does.
    async fn call(
        &self,
        verb: &str,
        args: Map<String, Value>,
        ms: u64,
        off: Duration,
        stop: impl Future<Output = ()> + Send,
        quit: impl Future<Output = ()> + Send,
    ) -> CallEnd {
        let (id, mut rx) = match self.ask_as("tools/call", json!({"name":verb,"arguments":args})) {
            Ok(asked) => asked,
            Err(_) => {
                self.stop();
                return CallEnd::Gone;
            }
        };
        let limits = Limits {
            run: Duration::from_millis(ms),
            stop: LAST_CHANCE,
            off,
        };
        // One that goes through several photos ends before the next one, and closes the one it has open.
        let say_stop = || {
            let _ = self.write(&stop_message(id));
        };
        let (end, over) = ended(&mut rx, stop, quit, say_stop, limits).await;
        // A canceled MCP request gets no answer, so there is no telling when it ended. Its engine goes instead, and nothing
        // is left editing behind the person's back.
        if !over {
            self.stop();
        }
        end
    }
}

/// Whether the one editor this engine is held to is on this computer. An engine with another one in it is refused.
fn the_editor(status: &Value, editor: EditorApp) -> Result<bool, String> {
    let mut there = false;
    let editors = status["structuredContent"]["editors"].as_array();
    for e in editors
        .into_iter()
        .flatten()
        .filter(|e| e["loaded"] == true)
    {
        if e["editor"] != editor.id() {
            return Err(format!(
                "This engine cannot be held to {}. Update Editmamei Desktop.",
                editor.name()
            ));
        }
        there = e["not_running"] != "absent";
    }
    Ok(there)
}

/// The open photos in an answer. None when Photoshop did not say, which is not the same as nothing open.
fn listed(answer: &Value, editor: EditorApp) -> Option<Listed> {
    let found = &answer["structuredContent"];
    let silent = found["unreachable"]
        .as_array()
        .is_none_or(|u| !u.is_empty());
    if editor == EditorApp::Photoshop && silent {
        return None;
    }
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    let one = |d: &Value| Found {
        document: text(&d["document"]),
        name: text(&d["name"]),
        unsaved: d["unsaved"] != false,
    };
    Some(Listed {
        run: text(&found["run"]),
        photos: found["documents"].as_array()?.iter().map(one).collect(),
    })
}

/// Tells the engine that this call is to end. An engine that does not know the message leaves it alone.
fn stop_message(id: u64) -> Value {
    json!({"jsonrpc":"2.0","method":"notifications/editmamei/stop","params":{"requestId":id}})
}

/// How a call ended, and whether the engine is done with it. `say_stop` runs once, as soon as it is stopped or turned off.
pub async fn ended(
    rx: &mut oneshot::Receiver<Value>,
    stop: impl Future<Output = ()>,
    quit: impl Future<Output = ()>,
    say_stop: impl FnOnce(),
    limits: Limits,
) -> (CallEnd, bool) {
    let done = |r: Result<Value, oneshot::error::RecvError>| match r {
        Ok(mut m) if m.get("result").is_some_and(Value::is_object) => {
            CallEnd::Done(m["result"].take())
        }
        Ok(m) => CallEnd::Failed(
            m["error"]["message"]
                .as_str()
                .unwrap_or("The editing engine gave no answer.")
                .chars()
                .take(500)
                .collect(),
        ),
        Err(_) => CallEnd::Gone,
    };
    /// The step may still end by itself, for this long.
    async fn last(rx: &mut oneshot::Receiver<Value>, chance: Duration) -> (CallEnd, bool) {
        match tokio::time::timeout(chance, rx).await {
            Ok(r) => (CallEnd::Stopped { kept: r.is_ok() }, true),
            Err(_) => (CallEnd::Stopped { kept: false }, false),
        }
    }
    tokio::pin!(quit);
    tokio::select! {
        r = &mut *rx => (done(r), true),
        _ = &mut quit => {
            say_stop();
            last(rx, limits.off).await
        }
        _ = stop => {
            say_stop();
            tokio::select! {
                r = &mut *rx => (CallEnd::Stopped { kept: r.is_ok() }, true),
                _ = &mut quit => last(rx, limits.off).await,
                _ = tokio::time::sleep(limits.stop) => (CallEnd::Stopped { kept: false }, false),
            }
        }
        _ = tokio::time::sleep(limits.run) => (CallEnd::TooLong, false),
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::{pending, ready};

    const SOON: Duration = Duration::from_millis(20);
    const LONG: Duration = Duration::from_secs(20);

    fn limits(run: Duration, stop: Duration, off: Duration) -> Limits {
        Limits { run, stop, off }
    }

    /// A pipe nobody reads from.
    struct Stuck(std::sync::mpsc::Receiver<()>);
    impl Write for Stuck {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            let _ = self.0.recv();
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn an_engine_that_reads_nothing_holds_nobody_up() {
        let (free, stuck) = std::sync::mpsc::channel();
        let to = writer(Stuck(stuck));
        let began = std::time::Instant::now();
        let taken = (0..200).take_while(|_| to.try_send("x".repeat(100_000)).is_ok());
        assert!((MAX_UNREAD..=MAX_UNREAD + 1).contains(&taken.count()));
        assert!(began.elapsed() < Duration::from_secs(5));
        drop(free);
    }

    #[tokio::test]
    async fn a_stopped_step_that_ends_by_itself_keeps_the_photos_open() {
        let (tx, mut rx) = oneshot::channel();
        tokio::spawn(async move {
            tokio::time::sleep(SOON).await;
            let _ = tx.send(json!({"result": {}}));
        });
        let (end, over) = ended(
            &mut rx,
            ready(()),
            pending(),
            || (),
            limits(LONG, LONG, LONG),
        )
        .await;
        assert!(over && matches!(end, CallEnd::Stopped { kept: true }));
    }

    #[tokio::test]
    async fn the_engine_is_told_at_once_that_a_step_is_to_end() {
        for quits in [false, true] {
            let (tx, mut rx) = oneshot::channel();
            // It ends only because it was told.
            let told = move || {
                let _ = tx.send(json!({"result": {}}));
            };
            let stop = tokio::time::sleep(if quits { LONG } else { SOON });
            let quit = tokio::time::sleep(if quits { SOON } else { LONG });
            let (end, over) = ended(&mut rx, stop, quit, told, limits(LONG, LONG, LONG)).await;
            assert!(over && matches!(end, CallEnd::Stopped { kept: true }));
        }
        let mut told = false;
        let (tx, mut rx) = oneshot::channel();
        let _ = tx.send(json!({"result": {}}));
        let say = || told = true;
        let (end, _) = ended(&mut rx, pending(), pending(), say, limits(LONG, LONG, LONG)).await;
        assert!(matches!(end, CallEnd::Done(_)) && !told);
        let m = stop_message(7);
        assert_eq!(m["method"], "notifications/editmamei/stop");
        assert_eq!(m["params"]["requestId"], 7);
        assert!(m.get("id").is_none());
    }

    #[tokio::test]
    async fn a_call_that_is_stopped_is_named_to_the_engine() {
        let (to, lines) = sync_channel::<String>(MAX_UNREAD);
        let waiting: Waiting = Arc::default();
        let engine = Engine {
            child: Mutex::new(None),
            to,
            waiting: waiting.clone(),
            alive: Arc::new(AtomicBool::new(true)),
            next: AtomicU64::new(41),
            version: OnceLock::new(),
            editor: EditorApp::Photocraft,
        };
        // Answers the call only once it is told to stop that very one.
        let other_side = std::thread::spawn(move || {
            let read = || serde_json::from_str::<Value>(&lines.recv().unwrap()).unwrap();
            let (call, stop) = (read(), read());
            assert_eq!(call["method"], "tools/call");
            assert_eq!(stop["method"], "notifications/editmamei/stop");
            assert_eq!(stop["params"]["requestId"], call["id"]);
            let id = call["id"].as_u64().unwrap();
            let tx = waiting.lock().unwrap().remove(&id).unwrap();
            let _ = tx.send(json!({"result": {}}));
        });
        let stop = tokio::time::sleep(SOON);
        let end = engine
            .call("batch", Map::new(), 20_000, LONG, stop, pending())
            .await;
        assert!(matches!(end, CallEnd::Stopped { kept: true }));
        assert!(engine.alive());
        other_side.join().unwrap();
    }

    #[tokio::test]
    async fn a_stopped_step_that_does_not_end_has_its_engine_closed() {
        let (_tx, mut rx) = oneshot::channel();
        let (end, over) = ended(
            &mut rx,
            ready(()),
            pending(),
            || (),
            limits(LONG, SOON, LONG),
        )
        .await;
        assert!(!over && matches!(end, CallEnd::Stopped { kept: false }));
    }

    #[tokio::test]
    async fn turning_it_off_waits_only_a_moment_even_after_a_stop() {
        let began = std::time::Instant::now();
        let (_tx, mut rx) = oneshot::channel();
        let (end, over) = ended(
            &mut rx,
            pending(),
            ready(()),
            || (),
            limits(LONG, LONG, SOON),
        )
        .await;
        assert!(!over && matches!(end, CallEnd::Stopped { kept: false }));
        let quit = tokio::time::sleep(SOON);
        let (end, over) = ended(&mut rx, ready(()), quit, || (), limits(LONG, LONG, SOON)).await;
        assert!(!over && matches!(end, CallEnd::Stopped { kept: false }));
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn a_step_that_ends_while_it_is_turned_off_keeps_the_photos_open() {
        let (tx, mut rx) = oneshot::channel();
        tokio::spawn(async move {
            tokio::time::sleep(SOON).await;
            let _ = tx.send(json!({"result": {}}));
        });
        let (end, over) = ended(
            &mut rx,
            pending(),
            ready(()),
            || (),
            limits(LONG, LONG, LONG),
        )
        .await;
        assert!(over && matches!(end, CallEnd::Stopped { kept: true }));
    }

    #[tokio::test]
    async fn a_step_past_its_time_has_its_engine_closed() {
        let (_tx, mut rx) = oneshot::channel();
        let (end, over) = ended(
            &mut rx,
            pending(),
            pending(),
            || (),
            limits(SOON, LONG, LONG),
        )
        .await;
        assert!(!over && matches!(end, CallEnd::TooLong));
    }

    #[test]
    fn an_engine_is_held_to_the_editor_that_was_chosen() {
        let vars = |editor, open_too| -> HashMap<&'static str, OsString> {
            let shared = Shared {
                editor,
                open_too,
                ..Shared::default()
            };
            let ours = Ours {
                run: "400".into(),
                documents: vec!["ps:12".into(), "ps:15".into()],
            };
            env(&shared, &ours).into_iter().collect()
        };
        let craft = vars(EditorApp::Photocraft, true);
        assert_eq!(craft["EDITMAMEI_EDITOR"], "photocraft");
        assert_eq!(craft["EDITMAMEI_PHOTOCRAFT"], "headless");
        assert!(!craft.contains_key("EDITMAMEI_REMOTE_DOCUMENTS"));
        let shop = vars(EditorApp::Photoshop, false);
        assert_eq!(shop["EDITMAMEI_EDITOR"], "photoshop");
        assert_eq!(shop["EDITMAMEI_PHOTOCRAFT"], "off");
        assert_eq!(shop["EDITMAMEI_REMOTE_DOCUMENTS"], "own");
        assert_eq!(shop["EDITMAMEI_REMOTE_OPENED"], "ps:12,ps:15");
        assert_eq!(shop["EDITMAMEI_REMOTE_RUN"], "400");
        assert!(shop.contains_key(GUARD));
        let all = vars(EditorApp::Photoshop, true);
        assert_eq!(all["EDITMAMEI_REMOTE_DOCUMENTS"], "all");

        let status = |editors: Value| json!({ "structuredContent": { "editors": editors } });
        let has = |name: &str, loaded: bool| json!({ "editor": name, "loaded": loaded });
        let only = status(json!([has("photoshop", true), has("gimp", false)]));
        assert_eq!(the_editor(&only, EditorApp::Photoshop), Ok(true));
        assert!(the_editor(&only, EditorApp::Photocraft).is_err());
        let both = status(json!([has("photoshop", true), has("photocraft", true)]));
        assert!(the_editor(&both, EditorApp::Photoshop).is_err());
        assert!(the_editor(&both, EditorApp::Photocraft).is_err());
        let none = status(json!([has("photoshop", false)]));
        assert_eq!(the_editor(&none, EditorApp::Photoshop), Ok(false));
        let state =
            |s: &str| status(json!([{ "editor": "photoshop", "loaded": true, "not_running": s }]));
        assert_eq!(the_editor(&state("closed"), EditorApp::Photoshop), Ok(true));
        assert_eq!(
            the_editor(&state("absent"), EditorApp::Photoshop),
            Ok(false)
        );
    }

    #[test]
    fn a_photoshop_that_does_not_answer_is_not_one_with_nothing_open() {
        let said = |unreachable: Value| {
            // One that does not say whether it is saved counts as one that is not.
            let two = json!([
                { "document": "ps:12", "name": "a.jpg", "unsaved": false },
                { "document": "ps:15", "name": "b.jpg" }
            ]);
            json!({ "structuredContent": { "documents": two, "unreachable": unreachable, "run": "400" } })
        };
        let one = |document: &str, name: &str, unsaved| Found {
            document: document.into(),
            name: name.into(),
            unsaved,
        };
        let two = Listed {
            run: "400".into(),
            photos: vec![one("ps:12", "a.jpg", false), one("ps:15", "b.jpg", true)],
        };
        assert_eq!(listed(&said(json!([])), EditorApp::Photoshop), Some(two));
        for silent in [json!(["Photoshop: busy"]), Value::Null] {
            assert_eq!(listed(&said(silent), EditorApp::Photoshop), None);
        }
    }
}
