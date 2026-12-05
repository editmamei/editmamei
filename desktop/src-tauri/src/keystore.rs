//! The system keychain, touched as little as possible. On a Mac every keychain read can ask the person for permission
//! (and asks again after each update, since the build is not signed with a fixed identity), so:
//!
//! - each secret is read from the keychain at most once while the app runs, then kept in memory;
//! - reads happen one at a time, so the person never gets a pile of dialogs at once;
//! - whether a key is saved is answered from a small list of account names (no secrets) kept beside the settings,
//!   so showing "key saved" never opens the keychain. An account missing from the list (saved by an older version)
//!   is read once to fill it in.
//!
//! Linux has no keychain everywhere: a desktop without a Secret Service (GNOME Keyring, KWallet), a bare window manager
//! or a headless box. There, secrets are saved to `keys.json` in the app's settings folder, readable by this user only
//! (owner decision 2026-12-04: keys must outlast the session). A secret saved to a working keychain is removed from the
//! file, so whatever the file still holds is the newer value (see `WithFile`).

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
    /// Held across each keychain call, so dialogs come one at a time. Answers already in memory never wait on it.
    keychain: Mutex<()>,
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
            keychain: Mutex::new(()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_keychain(&self) -> std::sync::MutexGuard<'_, ()> {
        self.keychain.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records whether an account has a saved secret. A cleared one leaves the list, so it never grows with them.
    fn note(&self, st: &mut State, account: &str, saved: bool) {
        let index = st
            .index
            .get_or_insert_with(|| load_index(self.index_path.as_deref()));
        let changed = if saved {
            index.insert(account.to_string(), true) != Some(true)
        } else {
            index.remove(account).is_some()
        };
        if changed {
            save_index(self.index_path.as_deref(), index);
        }
    }

    /// The secret, from memory after the first read this run.
    pub fn read(&self, account: &str) -> Result<Option<String>, String> {
        if let Some(v) = self.lock().secrets.get(account) {
            return Ok(v.clone());
        }
        let _one_at_a_time = self.lock_keychain();
        // Another caller may have read it while this one waited.
        if let Some(v) = self.lock().secrets.get(account) {
            return Ok(v.clone());
        }
        let v = self.backend.get(account)?;
        let mut st = self.lock();
        st.unanswered.remove(account);
        st.secrets.insert(account.to_string(), v.clone());
        self.note(&mut st, account, v.is_some());
        Ok(v)
    }

    pub fn write(&self, account: &str, secret: &str) -> Result<(), String> {
        let _one_at_a_time = self.lock_keychain();
        self.backend.set(account, secret)?;
        let mut st = self.lock();
        st.unanswered.remove(account);
        st.secrets
            .insert(account.to_string(), Some(secret.to_string()));
        self.note(&mut st, account, true);
        Ok(())
    }

    pub fn delete(&self, account: &str) -> Result<(), String> {
        let _one_at_a_time = self.lock_keychain();
        self.backend.delete(account)?;
        let mut st = self.lock();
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

/// Secrets in a JSON file only this user can read: the keychain's stand-in where there is none (see the module notes).
pub struct FileSecrets {
    path: PathBuf,
}

const MAX_SECRETS_BYTES: u64 = 256 * 1024;

impl FileSecrets {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    fn load(&self) -> Result<Map<String, Value>, String> {
        match std::fs::metadata(&self.path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
            Err(_) => return Err("The saved keys could not be read.".into()),
            Ok(m) if m.len() > MAX_SECRETS_BYTES => {
                return Err("The saved keys file is too large.".into());
            }
            Ok(_) => {}
        }
        let text = std::fs::read_to_string(&self.path)
            .map_err(|_| "The saved keys could not be read.".to_string())?;
        match serde_json::from_str(&text) {
            Ok(Value::Object(map)) => Ok(map),
            _ => Err("The saved keys file is damaged.".into()),
        }
    }

    /// Written whole to a new file (this user only) and renamed over the old one, so a crash never leaves half a file.
    fn store(&self, map: &Map<String, Value>) -> Result<(), String> {
        let fail = || "The key could not be saved.".to_string();
        if map.is_empty() {
            return match std::fs::remove_file(&self.path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(fail()),
            };
        }
        let bytes = serde_json::to_vec_pretty(&Value::Object(map.clone())).map_err(|_| fail())?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|_| fail())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let _ = std::fs::remove_file(&tmp);
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            o.mode(0o600);
        }
        let written = o.open(&tmp).and_then(|mut f| {
            use std::io::Write;
            f.write_all(&bytes)?;
            f.sync_all()
        });
        if written.is_err() || std::fs::rename(&tmp, &self.path).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return Err(fail());
        }
        Ok(())
    }
}

/// What the file says about an account.
#[derive(Debug, PartialEq)]
enum Entry {
    Missing,
    /// Cleared on a run that could not reach the keychain: the keychain may still hold an older key, which must not
    /// come back.
    Cleared,
    Secret(String),
}

impl FileSecrets {
    fn entry(&self, account: &str) -> Result<Entry, String> {
        Ok(match self.load()?.get(account) {
            None => Entry::Missing,
            Some(Value::String(s)) => Entry::Secret(s.clone()),
            Some(_) => Entry::Cleared,
        })
    }

    /// How many keys the file holds (cleared marks are not keys). A file that cannot be read holds none that are used.
    fn secret_count(&self) -> usize {
        self.load()
            .map(|m| m.values().filter(|v| v.is_string()).count())
            .unwrap_or(0)
    }

    fn mark_cleared(&self, account: &str) -> Result<(), String> {
        let mut map = self.load()?;
        map.insert(account.to_string(), Value::Null);
        self.store(&map)
    }
}

impl Backend for FileSecrets {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self
            .load()?
            .get(account)
            .and_then(|v| v.as_str())
            .map(str::to_string))
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        let mut map = self.load()?;
        map.insert(account.to_string(), Value::String(secret.to_string()));
        self.store(&map)
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        let mut map = self.load()?;
        if map.remove(account).is_some() {
            self.store(&map)?;
        }
        Ok(())
    }
}

/// The keychain where it works; where it does not (no Secret Service on this Linux, or a locked one), the file. With no
/// file (Windows, macOS) it is the keychain alone, errors and all.
///
/// What the file says about an account always wins: a save that reaches the keychain takes the account out of the file,
/// so anything still in the file was written later than what the keychain holds. A key cleared while the keychain could
/// not be reached is marked cleared in the file, so an older copy in the keychain never comes back; the clear is
/// finished in the keychain on a later read that can reach it.
pub struct WithFile<K: Backend> {
    keychain: K,
    file: Option<FileSecrets>,
}

impl<K: Backend> WithFile<K> {
    pub fn new(keychain: K, file: Option<FileSecrets>) -> Self {
        Self { keychain, file }
    }
}

impl<K: Backend> Backend for WithFile<K> {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        let Some(file) = &self.file else {
            return self.keychain.get(account);
        };
        match file.entry(account) {
            Ok(Entry::Secret(v)) => Ok(Some(v)),
            Ok(Entry::Cleared) => {
                if self.keychain.delete(account).is_ok() {
                    let _ = file.delete(account);
                }
                Ok(None)
            }
            Ok(Entry::Missing) => self.keychain.get(account),
            // A file that cannot be read holds nothing newer that can be trusted; the keychain may still answer.
            Err(e) => match self.keychain.get(account) {
                Ok(Some(v)) => Ok(Some(v)),
                _ => Err(e),
            },
        }
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        let Some(file) = &self.file else {
            return self.keychain.set(account, secret);
        };
        if self.keychain.set(account, secret).is_err() {
            return file.set(account, secret);
        }
        // In the keychain now. An entry left in the file would win over it, so it must go; a file that cannot be read
        // is never read in its place.
        match file.entry(account) {
            Ok(Entry::Missing) | Err(_) => Ok(()),
            Ok(_) => file.delete(account),
        }
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        let Some(file) = &self.file else {
            return self.keychain.delete(account);
        };
        match self.keychain.delete(account) {
            Ok(()) => file.delete(account),
            Err(_) => file.mark_cleared(account),
        }
    }
}

type AppBackend = WithFile<Keyring>;

static INDEX_PATH: OnceLock<PathBuf> = OnceLock::new();
static STORE: OnceLock<KeyStore<AppBackend>> = OnceLock::new();

/// Sets where the saved-key list lives. Called once at startup, before any key is used. On Linux the keychain's
/// stand-in file goes beside it.
pub fn init(index_path: PathBuf) {
    let _ = INDEX_PATH.set(index_path);
}

/// The app's key store.
pub fn store() -> &'static KeyStore<AppBackend> {
    STORE.get_or_init(|| {
        let index = INDEX_PATH.get().cloned();
        let file = if cfg!(target_os = "linux") {
            index
                .as_ref()
                .map(|p| FileSecrets::new(p.with_file_name("keys.json")))
        } else {
            None
        };
        KeyStore::new(WithFile::new(Keyring, file), index)
    })
}

/// The keychain's stand-in file, when keys are in it: on Linux a key goes there when the keychain refused it (no Secret
/// Service, a locked keyring, a dismissed prompt). None on every other system, and when the file holds no key.
pub fn keys_file_in_use() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let path = INDEX_PATH.get()?.with_file_name("keys.json");
    (FileSecrets::new(path.clone()).secret_count() > 0).then_some(path)
}

/// For Settings: the file's path when keys were saved there instead of the system keychain, so the person is told.
#[tauri::command]
pub async fn keys_in_file() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| keys_file_in_use().map(|p| p.display().to_string()))
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn the_file_counts_only_keys_it_holds() {
        let path = tmp_file("count");
        let file = FileSecrets::new(path.clone());
        assert_eq!(file.secret_count(), 0, "no file");
        file.set("provider:a", "sk-1").unwrap();
        file.set("provider:b", "sk-2").unwrap();
        file.mark_cleared("provider:c").unwrap();
        assert_eq!(file.secret_count(), 2, "a cleared mark is not a key");
        file.delete("provider:a").unwrap();
        file.delete("provider:b").unwrap();
        assert_eq!(file.secret_count(), 0);
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(file.secret_count(), 0, "a damaged file");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_key_the_keychain_refuses_lands_in_the_file_and_leaves_it_once_saved_again() {
        let path = tmp_file("fallback-told");
        let k = Fake::default();
        k.refuse_changes.store(true, Ordering::SeqCst);
        let s = KeyStore::new(
            WithFile::new(&k, Some(FileSecrets::new(path.clone()))),
            None,
        );
        s.write("provider:x", "sk-1").unwrap();
        assert_eq!(FileSecrets::new(path.clone()).secret_count(), 1);
        k.refuse_changes.store(false, Ordering::SeqCst);
        s.write("provider:x", "sk-1").unwrap();
        assert_eq!(FileSecrets::new(path.clone()).secret_count(), 0);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[derive(Default)]
    struct Fake {
        data: Mutex<HashMap<String, String>>,
        gets: AtomicUsize,
        refuse: std::sync::atomic::AtomicBool,
        refuse_changes: std::sync::atomic::AtomicBool,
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
            if self.refuse_changes.load(Ordering::SeqCst) {
                return Err("refused".into());
            }
            self.data.lock().unwrap().insert(a.into(), s.into());
            Ok(())
        }
        fn delete(&self, a: &str) -> Result<(), String> {
            if self.refuse_changes.load(Ordering::SeqCst) {
                return Err("refused".into());
            }
            self.data.lock().unwrap().remove(a);
            Ok(())
        }
    }

    fn tmp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("em-keyfile-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("keys.json")
    }

    #[test]
    fn with_no_keychain_keys_are_saved_to_the_file_and_outlast_the_run() {
        let path = tmp_file("no-keychain");
        let none = Fake::default();
        none.refuse.store(true, Ordering::SeqCst);
        none.refuse_changes.store(true, Ordering::SeqCst);
        {
            let s = KeyStore::new(
                WithFile::new(&none, Some(FileSecrets::new(path.clone()))),
                None,
            );
            s.write("provider:x", "sk-1").unwrap();
            assert_eq!(s.read("provider:x").unwrap().as_deref(), Some("sk-1"));
        }
        // A new run, still no keychain: the key is still there.
        let s = KeyStore::new(
            WithFile::new(&none, Some(FileSecrets::new(path.clone()))),
            None,
        );
        assert_eq!(s.read("provider:x").unwrap().as_deref(), Some("sk-1"));
        s.delete("provider:x").unwrap();
        assert_eq!(s.read("provider:x").unwrap(), None);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("sk-1"), "the key is gone from the file");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_key_saved_while_the_keychain_was_away_wins_over_the_keychains_older_one() {
        let path = tmp_file("newer-in-file");
        let kc = Fake::default();
        let b = WithFile::new(&kc, Some(FileSecrets::new(path.clone())));
        b.set("provider:x", "sk-old").unwrap();
        // A run where the keychain is locked: the new key goes to the file.
        kc.refuse.store(true, Ordering::SeqCst);
        kc.refuse_changes.store(true, Ordering::SeqCst);
        b.set("provider:x", "sk-new").unwrap();
        // The keychain is back, still holding the old key.
        kc.refuse.store(false, Ordering::SeqCst);
        kc.refuse_changes.store(false, Ordering::SeqCst);
        assert_eq!(b.get("provider:x").unwrap().as_deref(), Some("sk-new"));
        // Saving again with the keychain working takes it out of the file.
        b.set("provider:x", "sk-newer").unwrap();
        assert!(!path.exists());
        assert_eq!(b.get("provider:x").unwrap().as_deref(), Some("sk-newer"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_key_cleared_while_the_keychain_was_away_never_comes_back() {
        let path = tmp_file("cleared-away");
        let kc = Fake::default();
        let b = WithFile::new(&kc, Some(FileSecrets::new(path.clone())));
        b.set("provider:x", "sk-old").unwrap();
        kc.refuse.store(true, Ordering::SeqCst);
        kc.refuse_changes.store(true, Ordering::SeqCst);
        b.delete("provider:x").unwrap();
        assert_eq!(b.get("provider:x").unwrap(), None);
        // The keychain is back with the old key in it: still cleared, and the clear is finished there.
        kc.refuse.store(false, Ordering::SeqCst);
        kc.refuse_changes.store(false, Ordering::SeqCst);
        assert_eq!(b.get("provider:x").unwrap(), None);
        assert!(kc.data.lock().unwrap().get("provider:x").is_none());
        assert!(
            !path.exists(),
            "the mark goes once the keychain is cleared too"
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_readable_by_this_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let path = tmp_file("mode");
        let f = FileSecrets::new(path.clone());
        f.set("a", "b").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_save_that_reaches_the_keychain_takes_the_key_out_of_the_file() {
        let path = tmp_file("keychain-first");
        let file = FileSecrets::new(path.clone());
        file.set("provider:x", "old-from-file").unwrap();
        let kc = Fake::default();
        let b = WithFile::new(&kc, Some(FileSecrets::new(path.clone())));
        // Not in the keychain yet: the file answers.
        assert_eq!(
            b.get("provider:x").unwrap().as_deref(),
            Some("old-from-file")
        );
        b.set("provider:x", "new").unwrap();
        assert_eq!(
            kc.data
                .lock()
                .unwrap()
                .get("provider:x")
                .map(String::as_str),
            Some("new")
        );
        assert!(!path.exists(), "no copy is left in the file");
        assert_eq!(b.get("provider:x").unwrap().as_deref(), Some("new"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn without_a_file_the_keychain_errors_reach_the_caller() {
        let kc = Fake::default();
        kc.refuse_changes.store(true, Ordering::SeqCst);
        let b: WithFile<&Fake> = WithFile::new(&kc, None);
        assert!(b.set("a", "b").is_err());
    }

    #[test]
    fn a_damaged_file_is_an_error_not_an_empty_store() {
        let path = tmp_file("damaged");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "not json").unwrap();
        let f = FileSecrets::new(path.clone());
        assert!(f.get("a").is_err());
        assert!(
            f.set("a", "b").is_err(),
            "a damaged file is never overwritten"
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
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
        assert!(!text.contains("anthropic"), "a cleared key leaves the list");
        // A new run: the list answers for a saved key without asking the keychain.
        let s = KeyStore::new(&fake, Some(path.clone()));
        assert!(s.is_set("provider:x"));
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
    fn a_failed_save_or_clear_changes_nothing() {
        let path = tmp_index("failed");
        let fake = Fake::default();
        let s = KeyStore::new(&fake, Some(path.clone()));
        s.write("a", "old").unwrap();
        fake.refuse_changes.store(true, Ordering::SeqCst);
        assert!(s.write("a", "new").is_err());
        assert!(s.delete("a").is_err());
        assert_eq!(s.read("a").unwrap().as_deref(), Some("old"));
        assert!(s.is_set("a"));
        assert!(KeyStore::new(&fake, Some(path.clone())).is_set("a"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 0);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_cleared_key_is_gone_from_memory_and_the_list() {
        let path = tmp_index("cleared");
        let fake = Fake::default();
        let s = KeyStore::new(&fake, Some(path.clone()));
        s.write("a", "k").unwrap();
        assert_eq!(s.read("a").unwrap().as_deref(), Some("k"));
        s.delete("a").unwrap();
        assert_eq!(s.read("a").unwrap(), None);
        assert!(!s.is_set("a"));
        assert_eq!(fake.gets.load(Ordering::SeqCst), 0);
        assert!(!std::fs::read_to_string(&path).unwrap().contains("\"a\""));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn accounts_for_different_addresses_never_share_a_secret() {
        let fake = Fake::default();
        let s = KeyStore::new(&fake, None);
        s.write("provider:p1:https://a.example/v1", "ka").unwrap();
        assert_eq!(s.read("provider:p1:https://b.example/v1").unwrap(), None);
        assert_eq!(
            s.read("provider:p1:https://a.example/v1")
                .unwrap()
                .as_deref(),
            Some("ka")
        );
    }

    #[test]
    fn a_list_that_says_saved_is_corrected_when_the_key_is_missing() {
        let path = tmp_index("stale");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"{"a": true}"#).unwrap();
        let fake = Fake::default();
        let s = KeyStore::new(&fake, Some(path.clone()));
        assert!(s.is_set("a"));
        assert_eq!(s.read("a").unwrap(), None);
        assert!(!s.is_set("a"));
        assert!(!KeyStore::new(&fake, Some(path.clone())).is_set("a"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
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
