//! The system keychain, touched as little as possible. On a Mac every keychain read can ask the person for permission
//! (and asks again after each update, since the build is not signed with a fixed identity), so:
//!
//! - each secret is read from the keychain at most once while the app runs, then kept in memory;
//! - reads happen one at a time, so the person never gets a pile of dialogs at once;
//! - whether a key is saved is answered from a small list of account names (no secrets) kept beside the settings,
//!   so showing "key saved" never opens the keychain. An account missing from the list (saved by an older version)
//!   is read once to fill it in.

use crate::util::KEY_SERVICE;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// Where secrets live. The app uses the system keychain; tests count calls on a stand-in.
pub trait Backend: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

pub struct Keyring;

fn entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEY_SERVICE, account)
        .map_err(|_| "The system keychain is not available.".to_string())
}

impl Backend for Keyring {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        match entry(account)?.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("The system keychain could not be read.".into()),
        }
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        entry(account)?
            .set_password(secret)
            .map_err(|_| "The system keychain could not be written.".to_string())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        match entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("The system keychain could not be changed.".into()),
        }
    }
}

#[derive(Default)]
struct State {
    /// What the keychain holds for an account, once read or written this run.
    secrets: HashMap<String, Option<String>>,
    /// Accounts whose "is it saved" read failed this run (refused or locked): not asked again until the person
    /// saves, clears or uses that key.
    unanswered: HashSet<String>,
    /// The saved-key list, once loaded.
    index: Option<HashMap<String, bool>>,
}

pub struct KeyStore<B: Backend> {
    backend: B,
    index_path: Option<PathBuf>,
    state: Mutex<State>,
}

const MAX_INDEX_BYTES: u64 = 64 * 1024;

fn load_index(path: Option<&Path>) -> HashMap<String, bool> {
    let Some(path) = path else {
        return HashMap::new();
    };
    if std::fs::metadata(path).map_or(true, |m| m.len() > MAX_INDEX_BYTES) {
        return HashMap::new();
    }
    let Ok(Value::Object(map)) = std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .ok_or(())
    else {
        return HashMap::new();
    };
    map.into_iter()
        .filter_map(|(k, v)| v.as_bool().map(|b| (k, b)))
        .collect()
}

/// Best effort: a list that cannot be written only means a later keychain read.
fn save_index(path: Option<&Path>, index: &HashMap<String, bool>) {
    let Some(path) = path else { return };
    let mut keys: Vec<_> = index.iter().collect();
    keys.sort();
    let map: Map<String, Value> = keys
        .into_iter()
        .map(|(k, v)| (k.clone(), Value::Bool(*v)))
        .collect();
    let Ok(bytes) = serde_json::to_vec_pretty(&Value::Object(map)) else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, bytes).is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

impl<B: Backend> KeyStore<B> {
    pub fn new(backend: B, index_path: Option<PathBuf>) -> Self {
        Self {
            backend,
            index_path,
            state: Mutex::new(State::default()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn note(&self, st: &mut State, account: &str, saved: bool) {
        let index = st
            .index
            .get_or_insert_with(|| load_index(self.index_path.as_deref()));
        if index.get(account) != Some(&saved) {
            index.insert(account.to_string(), saved);
            save_index(self.index_path.as_deref(), index);
        }
    }

    /// The secret, from memory after the first read this run.
    pub fn read(&self, account: &str) -> Result<Option<String>, String> {
        let mut st = self.lock();
        if let Some(v) = st.secrets.get(account) {
            return Ok(v.clone());
        }
        // Held across the read: one keychain dialog at a time.
        let v = self.backend.get(account)?;
        st.unanswered.remove(account);
        st.secrets.insert(account.to_string(), v.clone());
        self.note(&mut st, account, v.is_some());
        Ok(v)
    }

    pub fn write(&self, account: &str, secret: &str) -> Result<(), String> {
        let mut st = self.lock();
        self.backend.set(account, secret)?;
        st.unanswered.remove(account);
        st.secrets
            .insert(account.to_string(), Some(secret.to_string()));
        self.note(&mut st, account, true);
        Ok(())
    }

    pub fn delete(&self, account: &str) -> Result<(), String> {
        let mut st = self.lock();
        self.backend.delete(account)?;
        st.unanswered.remove(account);
        st.secrets.insert(account.to_string(), None);
        self.note(&mut st, account, false);
        Ok(())
    }

    /// Whether a secret is saved, without opening the keychain when the answer is already known.
    pub fn is_set(&self, account: &str) -> bool {
        {
            let mut st = self.lock();
            if let Some(v) = st.secrets.get(account) {
                return v.is_some();
            }
            if st.unanswered.contains(account) {
                return false;
            }
            let index = st
                .index
                .get_or_insert_with(|| load_index(self.index_path.as_deref()));
            if let Some(saved) = index.get(account) {
                return *saved;
            }
        }
        match self.read(account) {
            Ok(v) => v.is_some(),
            Err(_) => {
                self.lock().unanswered.insert(account.to_string());
                false
            }
        }
    }
}

static INDEX_PATH: OnceLock<PathBuf> = OnceLock::new();
static STORE: OnceLock<KeyStore<Keyring>> = OnceLock::new();

/// Sets where the saved-key list lives. Called once at startup, before any key is used.
pub fn init(index_path: PathBuf) {
    let _ = INDEX_PATH.set(index_path);
}

/// The app's key store.
pub fn store() -> &'static KeyStore<Keyring> {
    STORE.get_or_init(|| KeyStore::new(Keyring, INDEX_PATH.get().cloned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Default)]
    struct Fake {
        data: Mutex<HashMap<String, String>>,
        gets: AtomicUsize,
        refuse: std::sync::atomic::AtomicBool,
    }
    impl Backend for &Fake {
        fn get(&self, a: &str) -> Result<Option<String>, String> {
            self.gets.fetch_add(1, Ordering::SeqCst);
            if self.refuse.load(Ordering::SeqCst) {
                return Err("refused".into());
            }
            Ok(self.data.lock().unwrap().get(a).cloned())
        }
        fn set(&self, a: &str, s: &str) -> Result<(), String> {
            self.data.lock().unwrap().insert(a.into(), s.into());
            Ok(())
        }
        fn delete(&self, a: &str) -> Result<(), String> {
            self.data.lock().unwrap().remove(a);
            Ok(())
        }
    }

    fn tmp_index(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("em-keystore-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("keys-index.json")
    }

    #[test]
    fn reads_each_secret_once_per_run() {
        let fake = Fake::default();
        fake.data.lock().unwrap().insert("a".into(), "k1".into());
        let s = KeyStore::new(&fake, None);
        for _ in 0..5 {
            assert_eq!(s.read("a").unwrap().as_deref(), Some("k1"));
            assert!(s.is_set("a"));
        }
        assert!(!s.is_set("b"));
        assert!(!s.is_set("b"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn showing_whether_a_key_is_saved_never_opens_the_keychain_once_listed() {
        let path = tmp_index("listed");
        let fake = Fake::default();
        {
            let s = KeyStore::new(&fake, Some(path.clone()));
            s.write("provider:x", "secret").unwrap();
            s.write("anthropic", "k").unwrap();
            s.delete("anthropic").unwrap();
        }
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("secret"), "the list holds no secrets");
        // A new run: the list answers, the keychain is not asked.
        let s = KeyStore::new(&fake, Some(path.clone()));
        assert!(s.is_set("provider:x"));
        assert!(!s.is_set("anthropic"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 0);
        // Using the key reads it once.
        assert_eq!(s.read("provider:x").unwrap().as_deref(), Some("secret"));
        assert_eq!(s.read("provider:x").unwrap().as_deref(), Some("secret"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_key_saved_by_an_older_version_is_read_once_to_fill_the_list() {
        let path = tmp_index("older");
        let fake = Fake::default();
        fake.data.lock().unwrap().insert("old".into(), "k".into());
        assert!(KeyStore::new(&fake, Some(path.clone())).is_set("old"));
        assert!(KeyStore::new(&fake, Some(path.clone())).is_set("old"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_refused_check_is_not_asked_again_until_the_key_is_used() {
        let fake = Fake::default();
        fake.refuse.store(true, Ordering::SeqCst);
        let s = KeyStore::new(&fake, None);
        assert!(!s.is_set("a"));
        assert!(!s.is_set("a"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 1);
        // Sending asks again (the person may allow it now).
        assert!(s.read("a").is_err());
        assert_eq!(fake.gets.load(Ordering::SeqCst), 2);
        fake.refuse.store(false, Ordering::SeqCst);
        s.write("a", "k").unwrap();
        assert!(s.is_set("a"));
    }

    #[test]
    fn a_damaged_list_is_ignored() {
        let path = tmp_index("damaged");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "not json").unwrap();
        let fake = Fake::default();
        let s = KeyStore::new(&fake, Some(path.clone()));
        assert!(!s.is_set("a"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
