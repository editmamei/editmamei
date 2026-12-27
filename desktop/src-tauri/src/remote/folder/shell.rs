//! The folder as Windows has it (Cloud Files): every photo is a file with its real size and date, and its bytes come when a
//! program opens it. Windows draws the marks for "in the cloud" and "on this computer", and offers "Always keep on this
//! device" and "Free up space", which only set a wish on the file: `Shell::wishes` does them.

use cloud_filter::error::{CResult, CloudErrorKind};
use cloud_filter::filter::{Request, SyncFilter, info, ticket};
use cloud_filter::metadata::Metadata;
use cloud_filter::placeholder::{
    ConvertOptions, PinOptions, PinState, Placeholder, PlaceholderInfo, UpdateOptions,
};
use cloud_filter::placeholder_create_info::PlaceholderCreateInfo;
use cloud_filter::root::{
    Connection, HydrationPolicy, HydrationType, PopulationType, SecurityId, Session, SyncRootId,
    SyncRootIdBuilder, SyncRootInfo,
};
use cloud_filter::utility::{FileTime, WriteAt};
use std::collections::{BTreeMap, HashSet};
use std::fs::{File as Open, Metadata as Meta, OpenOptions};
use std::io::Read;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows_sys::Win32::Storage::FileSystem as fs;

use super::bin::{Went, recycle};
use super::hash::Parts;
use super::line::{READ, path_in};
use super::plan::{Cloud, Dir, Disk, File, Id, Place, Why};
use super::sync::Here;
use crate::remote::{is_in, photos::MAX_BYTES, policy};

/// The name Windows and the person see beside the folder.
const NAME: &str = "Editmamei Photos";
const PROVIDER: &str = "EditmameiPhotos";
/// File Explorer's own list of cloud folders.
const ROOTS: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager";
/// Marks that Windows puts on files whose bytes are not all here. "Offline" is none of them: any program can set that one.
const RECALL: u32 = fs::FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | fs::FILE_ATTRIBUTE_RECALL_ON_OPEN;
const HIDDEN: u32 = fs::FILE_ATTRIBUTE_HIDDEN | fs::FILE_ATTRIBUTE_SYSTEM;
/// How a file or a folder says which photo or album it is.
const PHOTO: &str = "p:";
const ALBUM: &str = "a:";
/// Folders in folders are looked at this far down.
const DEEPEST: usize = 12;
/// What is given to Windows at once: whole blocks of 4 KiB.
const PIECE: usize = 1024 * 1024;
/// How long what a file that is here said of itself is good for. A program can write to one and put its date back, and then
/// nothing in the folder's list differs.
const SAID: Duration = Duration::from_secs(5 * 60);

/// How long nobody has touched the keyboard or the mouse.
pub fn idle() -> Duration {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut last = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: it is given a struct of the size it says, and only writes to it.
    let ticks = unsafe {
        if GetLastInputInfo(&mut last) == 0 {
            return Duration::MAX;
        }
        GetTickCount()
    };
    // Both start over after 49 days.
    Duration::from_millis(ticks.wrapping_sub(last.dwTime).into())
}

fn said<T, E: std::fmt::Display>(r: Result<T, E>, what: &str) -> Result<T, String> {
    r.map_err(|e| format!("{what} ({e})"))
}

/// Where a photo's bytes come from: its id, its size, and what takes each piece until it has enough.
pub type Fetch =
    Arc<dyn Fn(&str, u64, &mut dyn FnMut(&[u8]) -> bool) -> bool + Send + std::marker::Sync>;

/// Called when someone did something in the folder.
pub type Nudge = Box<dyn Fn() + Send + std::marker::Sync>;

/// Photos that the account has.
type Stored = Arc<Mutex<Option<HashSet<Id>>>>;

type Recycle = Box<dyn Fn(&Path) -> Result<Went, String>>;

struct Filter {
    fetch: Fetch,
    nudge: Nudge,
    stored: Stored,
}

fn photo_of(blob: &[u8]) -> Option<&str> {
    std::str::from_utf8(blob).ok()?.strip_prefix(PHOTO)
}

impl SyncFilter for Filter {
    fn fetch_data(
        &self,
        request: Request,
        ticket: ticket::FetchData,
        info: info::FetchData,
    ) -> CResult<()> {
        let id = photo_of(request.file_blob()).ok_or(CloudErrorKind::InvalidRequest)?;
        let (range, size) = (info.required_file_range(), request.file_size());
        // The account sends whole photos: what comes before the wanted range is passed over.
        let (mut at, mut wrote) = (0, range.start);
        let mut held: Vec<u8> = Vec::with_capacity(PIECE);
        let write = |held: &mut Vec<u8>, wrote: &mut u64| {
            let ok = ticket.write_at(held, *wrote).is_ok();
            *wrote += held.len() as u64;
            held.clear();
            ok
        };
        let mut ok = true;
        let came = (self.fetch)(id, size, &mut |mut b| {
            let skip = range.start.saturating_sub(at).min(b.len() as u64) as usize;
            at += b.len() as u64;
            b = &b[skip..];
            while !b.is_empty() && ok && wrote < range.end {
                let some = b.len().min(PIECE - held.len());
                held.extend_from_slice(&b[..some]);
                b = &b[some..];
                if held.len() == PIECE {
                    // Refused when nobody waits for it any more.
                    ok = write(&mut held, &mut wrote);
                }
            }
            ok && wrote < range.end
        });
        if came && ok && !held.is_empty() {
            ok = write(&mut held, &mut wrote);
        }
        if came && ok && wrote >= range.end {
            Ok(())
        } else {
            Err(CloudErrorKind::NetworkUnavailable)
        }
    }

    // The person may do anything here. What it means for the account is decided when the folder is next looked at.
    fn delete(&self, _: Request, ticket: ticket::Delete, _: info::Delete) -> CResult<()> {
        (self.nudge)();
        ticket.pass().map_err(|_| CloudErrorKind::Unsuccessful)
    }

    fn rename(&self, _: Request, ticket: ticket::Rename, _: info::Rename) -> CResult<()> {
        (self.nudge)();
        ticket.pass().map_err(|_| CloudErrorKind::Unsuccessful)
    }

    // Windows does this by itself too, when a disk gets full.
    fn dehydrate(&self, r: Request, ticket: ticket::Dehydrate, _: info::Dehydrate) -> CResult<()> {
        // What the account does not have is only here.
        let has = |id| (self.stored.lock().unwrap().as_ref()).is_some_and(|s| s.contains(id));
        if !photo_of(r.file_blob()).is_some_and(has) {
            return Err(CloudErrorKind::AccessDenied);
        }
        ticket.pass().map_err(|_| CloudErrorKind::Unsuccessful)
    }
}

/// What was read of a file when it was last opened to look: good for as long as nothing the folder says of it differs, and
/// for `SAID` at most when its bytes are here.
#[derive(Clone)]
struct Seen {
    as_it_was: (u64, u64, u32),
    when: Instant,
    id: Option<String>,
    clean: bool,
}

enum Wish {
    /// The person wants it kept here.
    Bring,
    /// The person wants it only in the account.
    Free,
    /// The account does not have it.
    Hold,
}

pub struct Shell {
    root: PathBuf,
    /// The folder itself, not another one that has its name now.
    is: (u32, u64),
    seen: BTreeMap<PathBuf, Seen>,
    /// `SAID`.
    good_for: Duration,
    /// Files that are being brought here because the person wants them kept.
    coming: Arc<Mutex<HashSet<PathBuf>>>,
    wished: Vec<(PathBuf, Wish)>,
    /// Only of these may the bytes leave this computer. None: the account was not asked yet.
    stored: Stored,
    connection: Option<Connection<Filter>>,
    /// The Recycle Bin.
    recycle: Recycle,
}

fn blob(kind: &str, id: &str) -> Vec<u8> {
    format!("{kind}{id}").into_bytes()
}

/// Size and date as the open file has them.
pub fn state(file: &Open) -> Option<(u64, u64)> {
    let m = file.metadata().ok()?;
    Some((m.file_size(), m.last_write_time()))
}

/// Opens a file so that nobody can write to it for as long as it is open, to read it and to mark it. Not to write to it
/// either: that would fail for one that is read-only, or that another program has open to show it.
fn hold(path: &Path) -> Result<Open, String> {
    // Whoever may only change what is in a file has no right to change its access.
    let open = |right| {
        let mut o = OpenOptions::new();
        o.access_mode(fs::FILE_GENERIC_READ | right)
            .share_mode(READ);
        o.open(path)
    };
    said(
        open(fs::WRITE_DAC).or_else(|_| open(fs::FILE_WRITE_DATA)),
        "The file is in use.",
    )
}

/// What its bytes are, when it is (bytes, written).
fn hash(file: &mut Open, was: (u64, u64)) -> Option<String> {
    let mut parts = Parts::default();
    let mut piece = vec![0; PIECE];
    loop {
        match file.read(&mut piece).ok()? {
            0 => break,
            n => parts.add(&piece[..n]),
        }
    }
    (state(file)? == was).then(|| parts.done())
}

/// Which file or folder on the disk this is, whatever its name.
pub fn which(path: &Path) -> Option<(u32, u64)> {
    let mut o = OpenOptions::new();
    o.access_mode(0)
        .share_mode(7)
        .custom_flags(fs::FILE_FLAG_BACKUP_SEMANTICS);
    let f = o.open(path).ok()?;
    let mut i = fs::BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is open, and `i` is the structure the call fills in.
    let ok = unsafe { fs::GetFileInformationByHandle(f.as_raw_handle() as _, &mut i) };
    (ok != 0).then_some((
        i.dwVolumeSerialNumber,
        u64::from(i.nFileIndexHigh) << 32 | u64::from(i.nFileIndexLow),
    ))
}

/// Whether it goes to nobody: a link, one of the system's or a program's own.
fn is_hidden(name: &str, m: &Meta) -> bool {
    m.file_type().is_symlink()
        || m.file_attributes() & HIDDEN != 0
        || name.starts_with("~$")
        || name.starts_with('.')
}

/// The same for a folder and what is in it. The system's mark alone hides none: Windows also gives it to folders with an icon of
/// their own.
fn is_hidden_dir(name: &str, m: &Meta) -> bool {
    m.file_attributes() & fs::FILE_ATTRIBUTE_HIDDEN != 0 || name.starts_with('.')
}

/// Why it cannot go to the account, by its name and size alone.
fn not_kept(path: &Path, m: &Meta) -> Option<Why> {
    let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase());
    if !policy::opens(&ext.unwrap_or_default()) {
        return Some(Why::Kind);
    }
    (m.file_size() > MAX_BYTES).then_some(Why::TooLarge)
}

/// The files of an ordinary folder, and of the folders in it, that would go to the account if it became the photo folder.
/// All of them or an error: nothing goes there that the person was not asked about.
pub fn photos_in(root: &Path) -> std::io::Result<Vec<(PathBuf, u64)>> {
    fn read(dir: &Path, deep: bool, out: &mut Vec<(PathBuf, u64)>) -> std::io::Result<()> {
        for e in std::fs::read_dir(dir)? {
            let e = e?;
            let (path, m) = (e.path(), e.metadata()?);
            // A name that is not text cannot go to the account.
            let Ok(name) = e.file_name().into_string() else {
                continue;
            };
            if m.is_dir() && !m.file_type().is_symlink() {
                if !deep && is_hidden_dir(&name, &m) {
                    // Nothing of it goes, and it has to be readable all the same: the sync looks into it.
                    read(&path, true, &mut Vec::new())?;
                } else if !deep {
                    read(&path, true, out)?;
                }
            } else if !is_hidden(&name, &m) && not_kept(&path, &m).is_none() && m.file_size() > 0 {
                out.push((path, m.file_size()));
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    read(root, false, &mut out)?;
    out.sort();
    Ok(out)
}

/// Another cloud program whose folder this is, or is in, or has in it: Windows gives a folder to one alone. Its name as File
/// Explorer shows it. `who`: which registration is this app's own.
pub fn holder(root: &Path, who: &str) -> Result<Option<String>, String> {
    let own = root_id(who)?.to_os_string().to_string_lossy().into_owned();
    let Some(user) = own.split('!').nth(1) else {
        return Ok(None);
    };
    let Ok(all) = windows_registry::LOCAL_MACHINE.open(ROOTS) else {
        return Ok(None);
    };
    for id in all.keys().into_iter().flatten().filter(|id| *id != own) {
        let path = all
            .open(format!(r"{id}\UserSyncRoots"))
            .and_then(|k| k.get_string(user));
        // One that is not there any more holds nothing.
        let Some(path) = path.ok().and_then(|p| std::fs::canonicalize(p).ok()) else {
            continue;
        };
        let Ok(real) = std::fs::canonicalize(root) else {
            continue;
        };
        if !is_in(&real, &path) && !is_in(&path, &real) {
            continue;
        }
        let provider = id.split('!').next().unwrap_or_default();
        if provider == PROVIDER {
            return Ok(Some("Another copy of Editmamei Desktop".into()));
        }
        let shown = all
            .open(&id)
            .and_then(|k| k.get_string("DisplayNameResource"));
        // Some give the place of a text in one of their files instead of a name.
        let shown = shown.ok().filter(|n| !n.is_empty() && !n.starts_with('@'));
        return Ok(Some(shown.unwrap_or_else(|| provider.to_string())));
    }
    Ok(None)
}

/// Before this app itself reads a file: brings the photo here, when it is one of the folder's and only in the account.
/// Whether all of it is here now.
pub fn bring(file: &Path) -> bool {
    let away = || std::fs::metadata(file).is_ok_and(|m| m.file_attributes() & RECALL != 0);
    if !away() {
        return true;
    }
    if let Ok(mut p) = Placeholder::open(file)
        && let Ok(Some(i)) = p.info()
        && photo_of(i.blob()).is_some()
    {
        let _ = p.hydrate(..);
    }
    !away()
}

/// Renames without ever writing over what is there.
fn move_new(from: &Path, to: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    let (a, b) = (wide(from), wide(to));
    // SAFETY: both are paths that end in a zero.
    let ok = unsafe { fs::MoveFileExW(a.as_ptr(), b.as_ptr(), 0) };
    if ok == 0 {
        Err("It could not be renamed.".into())
    } else {
        Ok(())
    }
}

/// The date as a disk counts: steps of 100 nanoseconds since 1601. One that no camera means is today.
fn disk_time(ms: i64) -> u64 {
    const EPOCH: i64 = 11_644_473_600_000;
    let ok = (-2_208_988_800_000..4_102_444_800_000).contains(&ms);
    let now = || {
        let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        d.unwrap_or_default().as_millis() as i64
    };
    ((if ok { ms } else { now() }) + EPOCH) as u64 * 10_000
}

fn root_id(who: &str) -> Result<SyncRootId, String> {
    let user = said(
        SecurityId::current_user(),
        "Windows did not say who is signed in.",
    )?;
    Ok(SyncRootIdBuilder::new(PROVIDER)
        .user_security_id(user)
        .account_name(who)
        .build())
}

impl Shell {
    /// Whether Windows knows this folder as ours. `who`: which account it is for. File Explorer's own list is read, because
    /// Windows' question for it says no for any folder inside a hidden one.
    pub fn is_ours(root: &Path, who: &str) -> bool {
        let Ok(id) = root_id(who).map(|i| i.to_os_string().to_string_lossy().into_owned()) else {
            return false;
        };
        let Some(user) = id.split('!').nth(1) else {
            return false;
        };
        let key = windows_registry::LOCAL_MACHINE.open(format!(r"{ROOTS}\{id}\UserSyncRoots"));
        let path = key.and_then(|k| k.get_string(user));
        path.is_ok_and(|p| which(Path::new(&p)).is_some_and(|w| Some(w) == which(root)))
    }

    /// Windows shows it as a cloud folder from now on, also after a restart.
    pub fn register(root: &Path, who: &str) -> Result<(), String> {
        const NO: &str = "Windows could not make this a cloud folder. Choose one on a drive of this computer that is in no other cloud folder.";
        let exe = said(std::env::current_exe(), "The app's own path is unknown.")?;
        let info = SyncRootInfo::default()
            .with_display_name(NAME)
            .with_hydration_type(HydrationType::Full)
            .with_hydration_policy(HydrationPolicy::AutoDehydrationAllowed)
            .with_allow_pinning(true)
            .with_population_type(PopulationType::AlwaysFull)
            .with_icon(format!("{},0", exe.display()))
            .with_version(env!("CARGO_PKG_VERSION"))
            .with_path(root);
        said(
            said(info, NO).and_then(|i| said(root_id(who)?.register(i), NO)),
            "",
        )
        .map_err(|e| e.trim().to_string())
    }

    /// It is an ordinary folder again. Photos that were only in the account leave it; what was on the disk stays.
    pub fn unregister(who: &str) -> Result<(), String> {
        said(
            root_id(who)?.unregister(),
            "Windows did not let the folder go.",
        )
    }

    pub fn new(root: &Path) -> Result<Self, String> {
        Ok(Self {
            root: root.into(),
            is: which(root).ok_or(super::GONE)?,
            seen: BTreeMap::new(),
            good_for: SAID,
            coming: Arc::default(),
            wished: Vec::new(),
            stored: Arc::default(),
            connection: None,
            recycle: Box::new(recycle),
        })
    }

    /// From here on Windows asks `fetch` for the bytes of a photo that a program opens.
    pub fn connect(&mut self, fetch: Fetch, nudge: Nudge) -> Result<(), String> {
        let stored = self.stored.clone();
        let filter = Filter {
            fetch,
            nudge,
            stored,
        };
        // Windows would bring a whole photo each time this app opens a file only to look at its marks. Where the app
        // itself wants the bytes it asks for them first (`bring`).
        let c = Session::new()
            .block_implicit_hydration()
            .connect(&self.root, filter);
        self.connection = Some(said(c, "Windows did not connect the folder.")?);
        Ok(())
    }

    fn path(&self, at: &Place) -> PathBuf {
        path_in(&self.root, at)
    }

    /// What a file or a folder says it is, and whether nobody wrote to it since. Read again only when something differs.
    fn says(&mut self, path: &Path, m: &Meta, kind: &str) -> (Option<String>, bool) {
        let as_it_was = (m.file_size(), m.last_write_time(), m.file_attributes());
        if let Some(s) = self
            .seen
            .get(path)
            .filter(|s| s.as_it_was == as_it_was && s.clean)
            .filter(|s| as_it_was.2 & RECALL != 0 || m.is_dir() || s.when.elapsed() < self.good_for)
        {
            return (s.id.clone(), s.clean);
        }
        let info = Placeholder::open(path)
            .and_then(|p| p.info())
            .ok()
            .flatten();
        let id = info.as_ref().and_then(|i| {
            let text = std::str::from_utf8(i.blob()).ok()?;
            text.strip_prefix(kind).map(str::to_string)
        });
        let clean = info.is_some_and(|i| i.is_in_sync());
        let seen = Seen {
            as_it_was,
            when: Instant::now(),
            id: id.clone(),
            clean,
        };
        self.seen.insert(path.into(), seen);
        (id, clean)
    }

    fn read_dir(
        &mut self,
        dir: Option<&str>,
        depth: usize,
        out: &mut Disk,
        paths: &mut HashSet<PathBuf>,
    ) -> Result<(), String> {
        let here = dir.map_or(self.root.clone(), |d| self.root.join(d));
        let list = std::fs::read_dir(&here).map_err(|_| "The photo folder could not be read.")?;
        for e in list {
            let e = e.map_err(|_| "The photo folder could not be read.")?;
            // A name that is not text cannot go to the account, and nothing else of it matters.
            let Ok(name) = e.file_name().into_string() else {
                continue;
            };
            let Ok(m) = e.metadata() else {
                // Gone between the two.
                continue;
            };
            let (path, attrs) = (e.path(), m.file_attributes());
            paths.insert(path.clone());
            // A link leads out of the folder: it is not followed.
            let link = m.file_type().is_symlink();
            if m.is_dir() && !link {
                let file = dir.map_or(name.clone(), |d| format!("{d}\\{name}"));
                let id = self.says(&path, &m, ALBUM).0;
                let hidden = is_hidden_dir(&name, &m);
                if depth < DEEPEST {
                    self.read_dir(Some(&file), depth + 1, out, paths)?;
                }
                out.dirs.push(Dir {
                    file,
                    deep: depth > 0,
                    id,
                    hidden,
                });
                continue;
            }
            let (id, clean) = if link {
                (None, false)
            } else {
                self.says(&path, &m, PHOTO)
            };
            out.files.push(File {
                at: Place::new(dir, &name),
                deep: depth > 1,
                bytes: m.file_size(),
                written: m.last_write_time(),
                id,
                here: attrs & RECALL == 0,
                clean,
                steady: false,
                not: not_kept(&path, &m),
                hidden: is_hidden(&name, &m),
            });
        }
        Ok(())
    }

    /// The folder is not there, or it is another one with its name.
    pub fn is_gone(&self) -> bool {
        which(&self.root) != Some(self.is)
    }

    fn wishes_in(&self, disk: &Disk) -> Vec<(PathBuf, Wish)> {
        let stored = self.stored.lock().unwrap();
        let Some(stored) = &*stored else {
            return Vec::new();
        };
        let wish = |f: &File| {
            let path = self.path(&f.at);
            let attrs = self.seen.get(&path)?.as_it_was.2;
            let pinned = attrs & fs::FILE_ATTRIBUTE_PINNED != 0;
            let wish = if !stored.contains(f.id.as_ref()?) {
                (f.here && !pinned).then_some(Wish::Hold)
            } else if pinned {
                (!f.here).then_some(Wish::Bring)
            } else {
                (attrs & fs::FILE_ATTRIBUTE_UNPINNED != 0 && f.here).then_some(Wish::Free)
            };
            wish.map(|w| (path, w))
        };
        disk.files
            .iter()
            .filter(|f| f.clean)
            .filter_map(wish)
            .collect()
    }

    /// Does what the person wished for files in their menu when last looked: keeps them here, or frees their space. And
    /// holds what is only here. Whether something is still to do.
    pub fn wishes(&mut self) -> bool {
        let mut more = false;
        for (path, wish) in std::mem::take(&mut self.wished) {
            match wish {
                Wish::Bring => {
                    more = true;
                    let mut coming = self.coming.lock().unwrap();
                    // A few at a time.
                    if coming.len() < 3 && coming.insert(path.clone()) {
                        let all = self.coming.clone();
                        std::thread::spawn(move || {
                            let _ = Placeholder::open(&path).and_then(|mut p| p.hydrate(..));
                            all.lock().unwrap().remove(&path);
                        });
                    }
                }
                Wish::Free => {
                    // Windows refuses it for a file that was written to, and for one that is open.
                    let done = Placeholder::options()
                        .write_access()
                        .exclusive()
                        .open(&path)
                        .and_then(|mut p| {
                            p.update(
                                UpdateOptions::default().update_if_in_sync().dehydrate(),
                                None,
                            )?;
                            // Else it would go again each time it is opened.
                            p.mark_pin(PinState::Unspecified, PinOptions::default())
                                .map(|_| ())
                        });
                    more |= done.is_err();
                }
                // Windows frees no file that has this mark, also while the app does not run and cannot be asked. One that
                // is in use gets it at a later look.
                Wish::Hold => {
                    let _ = Placeholder::options()
                        .write_access()
                        .open(&path)
                        .and_then(|mut p| {
                            p.mark_pin(PinState::Pinned, PinOptions::default())
                                .map(|_| ())
                        });
                }
            }
        }
        more
    }

    /// Marks a file or a folder as this photo or album, the same as in the account.
    fn mark(mut p: Placeholder, kind: &str, id: &str) -> Result<(), String> {
        const NO: &str = "It could not be marked.";
        let b = blob(kind, id);
        let done = if said(p.info(), NO)?.is_some() {
            p.update(UpdateOptions::default().blob(&b).mark_in_sync(), None)
                .map(|_| ())
        } else {
            p.convert_to_placeholder(ConvertOptions::default().blob(b).mark_in_sync(), None)
                .map(|_| ())
        };
        said(done, NO)
    }
}

impl Here for Shell {
    fn stored(&mut self, cloud: &Cloud) {
        *self.stored.lock().unwrap() = Some(cloud.photos.keys().cloned().collect());
    }

    fn look(&mut self) -> Result<Disk, String> {
        // A folder that was deleted, moved or made anew holds no wish to delete every photo in it.
        if self.is_gone() {
            return Err(super::GONE.into());
        }
        let (mut out, mut paths) = (Disk::default(), HashSet::new());
        self.read_dir(None, 0, &mut out, &mut paths)?;
        self.seen.retain(|p, _| paths.contains(p));
        self.wished = self.wishes_in(&out);
        Ok(out)
    }

    fn make_dir(&mut self, album: &str, file: &str) -> Result<(), String> {
        let path = self.root.join(file);
        match std::fs::create_dir(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => {
                return Err("The folder of an album could not be made.".into());
            }
            _ => {}
        }
        self.seen.remove(&path);
        let dir = Placeholder::options().write_access().open(&path);
        Self::mark(said(dir, "The folder is in use.")?, ALBUM, album)
    }

    fn rename_dir(&mut self, from: &str, to: &str) -> Result<(), String> {
        move_new(&self.root.join(from), &self.root.join(to))
    }

    fn remove_dir(&mut self, file: &str) -> bool {
        std::fs::remove_dir(self.root.join(file)).is_ok()
    }

    fn create(&mut self, id: &str, at: &Place, bytes: u64, taken: i64) -> Result<u64, String> {
        let written = disk_time(taken);
        let time = FileTime::from(written);
        let parent = at
            .dir
            .as_ref()
            .map_or(self.root.clone(), |d| self.root.join(d));
        let meta = Metadata::file()
            .size(bytes)
            .created(time)
            .written(time)
            .changed(time)
            .accessed(time);
        let made = PlaceholderCreateInfo::new(&at.file)
            .metadata(meta)
            .mark_in_sync()
            .blob(blob(PHOTO, id))
            .create(&parent);
        said(made, "The file could not be made.")?;
        Ok(written)
    }

    fn rename(&mut self, from: &Place, to: &Place) -> Result<(), String> {
        move_new(&self.path(from), &self.path(to))
    }

    fn remove(&mut self, at: &Place, was: (u64, u64)) -> Result<bool, String> {
        let path = self.path(at);
        let m = std::fs::symlink_metadata(&path).map_err(|_| "It is gone.")?;
        if (m.file_size(), m.last_write_time()) != was {
            return Err("The file has changed.".into());
        }
        if m.file_attributes() & RECALL != 0 {
            let p = said(
                Placeholder::open(&path).and_then(|p| p.info()),
                "The file is in use.",
            )?;
            // Nothing was written to it, and what is here of it is a part of what the account had.
            let empty = |i: &PlaceholderInfo| {
                i.modified_data_size() == 0 && (i.on_disk_data_size() as u64) < m.file_size()
            };
            if !p.as_ref().is_some_and(empty) {
                return Ok(false);
            }
            return said(
                std::fs::remove_file(&path),
                "The file could not be removed.",
            )
            .map(|()| true);
        }
        // Its bytes are here: only while they are still the photo's.
        self.seen.remove(&path);
        if !self.says(&path, &m, PHOTO).1 {
            return Err("The file has changed.".into());
        }
        // It can be the only one there is: the account may have lost it, and it may have been the person's own file.
        Ok((self.recycle)(&path)? != Went::NoBin)
    }

    fn bind(
        &mut self,
        id: &str,
        at: &Place,
        was: (u64, u64),
        want: Option<&str>,
    ) -> Result<bool, String> {
        const CHANGED: &str = "The file has changed.";
        let path = self.path(at);
        self.seen.remove(&path);
        let mut file = hold(&path)?;
        if state(&file) != Some(was) {
            return Err(CHANGED.into());
        }
        if let Some(want) = want
            && hash(&mut file, was).ok_or(CHANGED)? != want
        {
            return Ok(false);
        }
        Self::mark(Placeholder::from(file), PHOTO, id).map(|()| true)
    }

    fn hash(&mut self, at: &Place, was: (u64, u64)) -> Option<String> {
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(READ)
            .open(self.path(at))
            .ok()?;
        hash(&mut file, was)
    }

    fn hash_if_clean(&mut self, at: &Place, was: (u64, u64)) -> Option<String> {
        let p = Placeholder::from(hold(&self.path(at)).ok()?);
        // Nobody can write to it from here on.
        let clean = p.info().ok()??.is_in_sync();
        let mut file = Open::try_from(p).ok()?;
        clean.then(|| hash(&mut file, was))?
    }
}

#[cfg(test)]
#[path = "shell_tests.rs"]
mod tests;
