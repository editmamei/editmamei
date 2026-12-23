//! An engine of its own for remote calls: PhotoCraft alone, held to the shared folders, and separate from the app's
//! chat, so neither sees the other's documents. Only `policy::decide` hands it calls.

use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::oneshot;

use super::policy::Shared;
use crate::engine::{kill_tree, read_line_lossy};
use crate::util::no_window;

const START_TIMEOUT: Duration = Duration::from_secs(60);

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

pub struct Engine {
    child: Mutex<Option<Child>>,
    stdin: Mutex<ChildStdin>,
    waiting: Waiting,
    alive: Arc<AtomicBool>,
    next: AtomicU64,
    version: OnceLock<String>,
}

pub enum CallEnd {
    Done(Value),
    /// The engine stopped, or the call ran out of time: part of it may have been done.
    Failed(String),
    Stopped,
}

/// What stands between two folders in the engine's list of them.
pub const ROOTS_SEPARATOR: &str = if cfg!(windows) { ";" } else { ":" };

const GUARD: &str = "EDITMAMEI_REMOTE_CONTROL";

/// The engine's environment: PhotoCraft only, and where it may read and write.
pub fn env(shared: &Shared, in_window: bool) -> Vec<(&'static str, OsString)> {
    let mut roots = OsString::new();
    for f in shared.folders.iter().chain([&shared.output]) {
        if !roots.is_empty() {
            roots.push(ROOTS_SEPARATOR);
        }
        roots.push(f);
    }
    vec![
        ("EDITMAMEI_EDITOR", "photocraft".into()),
        (
            "EDITMAMEI_PHOTOCRAFT",
            if in_window { "auto" } else { "headless" }.into(),
        ),
        ("EDITMAMEI_PHOTOCRAFT_READ_ROOTS", roots),
        (
            "EDITMAMEI_PHOTOCRAFT_WRITE_ROOT",
            shared.output.clone().into_os_string(),
        ),
        // The engine's own check of every call, beside `policy::decide`.
        (GUARD, shared.allow.words().into()),
    ]
}

impl Engine {
    /// Starts it and waits until it answers with PhotoCraft connected.
    pub async fn start(
        launcher: &Path,
        base: Vec<(&'static str, OsString)>,
        shared: &Shared,
        in_window: bool,
    ) -> Result<Arc<Self>, String> {
        const NO: &str = "The editing engine could not start. Restart the app.";
        let mut cmd = Command::new(launcher);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .envs(base)
            .envs(env(shared, in_window));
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
            stdin: Mutex::new(stdin),
            waiting: waiting.clone(),
            alive: alive.clone(),
            next: AtomicU64::new(1),
            version: OnceLock::new(),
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
        if let Err(e) = me.hello().await {
            me.stop();
            return Err(e);
        }
        Ok(me)
    }

    pub fn version(&self) -> &str {
        self.version.get().map_or("", String::as_str)
    }

    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Ends it and everything it started. Safe to call twice.
    pub fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Some(c) = self.child.lock().unwrap().take() {
            std::thread::spawn(move || kill_tree(c));
        }
    }

    /// As `stop`, but done when it returns: the app is closing.
    pub fn stop_now(&self) {
        if let Some(c) = self.child.lock().unwrap().take() {
            kill_tree(c);
        }
    }

    fn write(&self, m: &Value) -> Result<(), String> {
        let mut line = m.to_string();
        line.push('\n');
        let mut pipe = self.stdin.lock().unwrap();
        pipe.write_all(line.as_bytes())
            .and_then(|_| pipe.flush())
            .map_err(|_| "The editing engine stopped answering.".to_string())
    }

    fn ask(&self, method: &str, params: Value) -> Result<oneshot::Receiver<Value>, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        self.write(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        // The reader may have ended before the wait was entered.
        if !self.alive() {
            self.waiting.lock().unwrap().remove(&id);
        }
        Ok(rx)
    }

    async fn answer(&self, method: &str, params: Value) -> Result<Value, String> {
        let rx = self.ask(method, params)?;
        match tokio::time::timeout(START_TIMEOUT, rx).await {
            Ok(Ok(mut m)) if m.get("result").is_some() => Ok(m["result"].take()),
            Ok(_) => Err("The editing engine stopped while starting. Restart the app.".into()),
            Err(_) => Err("The editing engine took too long to start. Try again.".into()),
        }
    }

    async fn hello(&self) -> Result<(), String> {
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
        let editors = status["structuredContent"]["editors"].as_array();
        let loaded = |name: &str| {
            editors.is_some_and(|a| a.iter().any(|e| e["editor"] == name && e["loaded"] == true))
        };
        // The pin to PhotoCraft is what keeps a remote call out of the other editors: an engine that does not know it
        // is not used at all.
        if loaded("photoshop") || loaded("gimp") {
            return Err(
                "This engine cannot be held to PhotoCraft. Update Editmamei Desktop.".into(),
            );
        }
        // Asked for something no remote call may do, it has to say no by itself. One that does not know how is not used.
        let refused = self
            .answer("tools/call", json!({"name":"run_steps","arguments":{}}))
            .await?;
        if refused["structuredContent"]["code"] != "remote_refused" {
            return Err(
                "This engine does not check remote calls. Update Editmamei Desktop.".into(),
            );
        }
        if !loaded("photocraft") {
            return Err("PhotoCraft was not found on this computer. Install it, then turn on Remote control again.".into());
        }
        Ok(())
    }

    /// Runs one call the policy has passed. Ends early when `stop` resolves.
    pub async fn call(
        &self,
        verb: &str,
        args: Map<String, Value>,
        ms: u64,
        stop: impl Future<Output = ()>,
    ) -> CallEnd {
        const GONE: &str =
            "The editing engine stopped. The next call starts it again; open the photo again then.";
        let mut rx = match self.ask("tools/call", json!({"name":verb,"arguments":args})) {
            Ok(rx) => rx,
            Err(_) => {
                self.stop();
                return CallEnd::Failed(GONE.into());
            }
        };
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
            Err(_) => CallEnd::Failed(GONE.into()),
        };
        let end = tokio::select! {
            r = &mut rx => return done(r),
            _ = stop => CallEnd::Stopped,
            _ = tokio::time::sleep(Duration::from_millis(ms)) => CallEnd::Failed("It took too long and was stopped. Open the photo again.".into()),
        };
        // A canceled MCP request gets no answer, so there is no telling when it ended. Its engine goes instead, and nothing
        // is left editing behind the person's back.
        self.stop();
        end
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.stop();
    }
}
