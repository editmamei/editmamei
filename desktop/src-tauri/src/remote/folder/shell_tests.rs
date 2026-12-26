//! With Windows itself: each test registers a cloud folder of its own in the temporary folder and takes it back, so they
//! run only when asked for (`cargo test --features remote -- --ignored shell`).

use super::*;
use crate::remote::folder::plan::{Base, Cloud, Id, Photo};
use crate::remote::folder::sync::{Done, Fail, Sending, Sync, There};
use sha2::{Digest, Sha256};
use std::process::Command;

const A: &str = "0000000000000000000000000000000a";
const B: &str = "0000000000000000000000000000000b";
const C: &str = "0000000000000000000000000000000c";
const ALBUM_1: &str = "000000000000000000000000000000a1";

fn bytes(seed: u8, n: usize) -> Vec<u8> {
    (0..n).map(|i| (i / 7) as u8 ^ seed).collect()
}

fn hash_of(b: &[u8]) -> String {
    let mut parts = Parts::default();
    parts.add(b);
    parts.done()
}

type Held = (Cloud, BTreeMap<Id, Vec<u8>>, u32);

/// An account in memory, and the folder it is sent files from.
#[derive(Clone, Default)]
struct Net(Arc<Mutex<Held>>, PathBuf);

impl Net {
    fn add(&self, id: &str, name: &str, b: Vec<u8>, albums: &[&str]) {
        let mut n = self.0.lock().unwrap();
        let p = Photo {
            name: name.into(),
            bytes: b.len() as u64,
            at: 1_700_000_000_000,
            original: None,
            hash: Some(hash_of(&b)),
            albums: albums.iter().map(|a| a.to_string()).collect(),
        };
        n.0.photos.insert(id.into(), p);
        n.1.insert(id.into(), b);
    }
    fn names(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .0
            .photos
            .values()
            .map(|p| p.name.clone())
            .collect()
    }
}

impl There for Net {
    fn look(&mut self, _: bool) -> Result<Option<Cloud>, Fail> {
        Ok(Some(Cloud {
            room: 1 << 30,
            ..self.0.lock().unwrap().0.clone()
        }))
    }
    fn send(&mut self, s: Sending) -> Result<Id, Fail> {
        let b = std::fs::read(path_in(&self.1, s.at)).unwrap();
        self.add(
            s.id,
            &s.at.file,
            b,
            &s.album.into_iter().collect::<Vec<_>>(),
        );
        self.0
            .lock()
            .unwrap()
            .0
            .photos
            .get_mut(s.id)
            .unwrap()
            .original = s.from.map(str::to_string);
        Ok(s.id.into())
    }
    fn rename(&mut self, id: &str, name: &str) -> Result<String, Fail> {
        self.0.lock().unwrap().0.photos.get_mut(id).unwrap().name = name.into();
        Ok(name.into())
    }
    fn rearrange(&mut self, id: &str, _: Option<&str>, to: Option<&str>) -> Result<(), Fail> {
        self.0.lock().unwrap().0.photos.get_mut(id).unwrap().albums =
            to.into_iter().map(str::to_string).collect();
        Ok(())
    }
    fn trash(&mut self, ids: &[Id]) -> Result<(), Fail> {
        ids.iter()
            .for_each(|i| drop(self.0.lock().unwrap().0.photos.remove(i)));
        Ok(())
    }
    fn new_album(&mut self, name: &str) -> Result<(Id, String), Fail> {
        let id = self.new_id()?;
        self.0
            .lock()
            .unwrap()
            .0
            .albums
            .insert(id.clone(), name.into());
        Ok((id, name.into()))
    }
    fn rename_album(&mut self, album: &str, name: &str) -> Result<String, Fail> {
        self.0
            .lock()
            .unwrap()
            .0
            .albums
            .insert(album.into(), name.into());
        Ok(name.into())
    }
    fn drop_album(&mut self, album: &str) -> Result<(), Fail> {
        self.0.lock().unwrap().0.albums.remove(album);
        Ok(())
    }
    fn new_id(&mut self) -> Result<Id, Fail> {
        let mut n = self.0.lock().unwrap();
        n.2 += 1;
        Ok(format!("{:032x}", 0xf000 + n.2))
    }
    fn hash(&mut self, id: &str, _: u64) -> Result<String, Fail> {
        let n = self.0.lock().unwrap();
        Ok(hash_of(n.1.get(id).ok_or(Fail::Changed)?))
    }
    fn stopped(&self) -> bool {
        false
    }
}

struct Rig {
    root: PathBuf,
    who: String,
    net: Net,
    shell: Shell,
    sync: Sync,
    /// Last, so that nothing is connected any more.
    _left: Left,
}

/// One at a time, as the app does it. On a computer that never had a cloud folder, Windows refuses all but one of those
/// that are registered at the same moment ("Element not found").
fn alone() -> std::sync::MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

fn register(root: &Path, who: &str) -> Result<(), String> {
    let _one = alone();
    Shell::register(root, who)
}

fn unregister(who: &str) -> Result<(), String> {
    let _one = alone();
    Shell::unregister(who)
}

/// Takes back what a test registered and made, whatever became of the test.
struct Left(PathBuf, String);

impl Drop for Left {
    fn drop(&mut self) {
        let gone = unregister(&self.1);
        let _ = std::fs::remove_dir_all(&self.0);
        if !std::thread::panicking() {
            gone.unwrap();
        }
    }
}

impl Rig {
    fn new(name: &str) -> Self {
        Self::over(name, |_| {})
    }
    /// `before` puts files in the folder while it is an ordinary one.
    fn over(name: &str, before: impl FnOnce(&Path)) -> Self {
        let who = format!("test-{name}-{}", std::process::id());
        let root = std::env::temp_dir().join(format!("editmamei-{who}"));
        std::fs::create_dir(&root).unwrap();
        let root = crate::files::local_path(&root.to_string_lossy()).unwrap();
        assert!(!Shell::is_ours(&root, &who));
        let _left = Left(root.clone(), who.clone());
        before(&root);
        register(&root, &who).unwrap();
        assert!(Shell::is_ours(&root, &who));
        let net = Net(Arc::default(), root.clone());
        let shell = Self::connected(&root, &net);
        Self {
            root,
            who,
            net,
            shell,
            sync: Sync::default(),
            _left,
        }
    }
    fn connected(root: &Path, net: &Net) -> Shell {
        let mut shell = Shell::new(root).unwrap();
        let from = net.clone();
        let fetch: Fetch = Arc::new(move |id, size, take| {
            let b = from
                .0
                .lock()
                .unwrap()
                .1
                .get(id)
                .cloned()
                .unwrap_or_default();
            assert_eq!(b.len() as u64, size);
            // As a network brings it: in pieces of no particular size.
            b.chunks(70_001).all(take) || true
        });
        shell.connect(fetch, Box::new(|| {})).unwrap();
        shell
    }
    fn round(&mut self) -> (Done, bool) {
        let d = self
            .sync
            .round(&mut self.shell, &mut self.net, true, &mut |_, _| {})
            .unwrap();
        (d, self.shell.wishes())
    }
    fn settle(&mut self) -> Done {
        for _ in 0..50 {
            let (d, more) = self.round();
            if !d.soon && !more {
                return d;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        panic!("it never settles: {:#?}", self.shell.look())
    }
    fn file(&mut self, dir: Option<&str>, name: &str) -> File {
        let at = Place::new(dir, name);
        let disk = self.shell.look().unwrap();
        let f = disk.files.iter().find(|f| f.at == at);
        f.unwrap_or_else(|| panic!("{} in {disk:#?}", at.text()))
            .clone()
    }
    /// As another program does it: what this one does itself Windows treats differently.
    fn other(&self, script: &str) -> String {
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", script])
            .current_dir(&self.root)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{script}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().into()
    }
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn a_photo_shows_with_its_size_and_date_and_comes_when_it_is_opened() {
    let mut r = Rig::new("open");
    let (a, b) = (bytes(1, 5_000_003), bytes(2, 4096));
    r.net
        .0
        .lock()
        .unwrap()
        .0
        .albums
        .insert(ALBUM_1.into(), "Coast".into());
    r.net.add(A, "beach.jpg", a.clone(), &[ALBUM_1]);
    r.net.add(B, "small.png", b.clone(), &[]);
    let c = bytes(3, 2_500_000);
    r.net.add(C, "third.jpg", c.clone(), &[]);
    r.settle();
    let f = r.file(Some("Coast"), "beach.jpg");
    assert_eq!(
        (f.bytes, f.here, f.clean, f.id.as_deref()),
        (a.len() as u64, false, true, Some(A))
    );
    assert_eq!(f.written, disk_time(1_700_000_000_000));
    // The whole file, as another program reads it.
    let sum = |b: &[u8]| {
        Sha256::digest(b)
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<String>()
    };
    assert_eq!(r.other("(Get-FileHash Coast\\beach.jpg).Hash"), sum(&a));
    assert_eq!(r.other("(Get-FileHash small.png).Hash"), sum(&b));
    let f = r.file(Some("Coast"), "beach.jpg");
    assert_eq!(
        (f.here, f.clean, f.written),
        (true, true, disk_time(1_700_000_000_000))
    );
    let at = Place::new(Some("Coast"), "beach.jpg");
    assert_eq!(r.shell.hash(&at, (f.bytes, f.written)), Some(hash_of(&a)));
    // And as this app reads one, for the chat. Looking at the folder brought none here.
    assert!(!r.file(None, "third.jpg").here);
    super::bring(&r.root.join("third.jpg"));
    assert!(std::fs::read(r.root.join("third.jpg")).unwrap() == c);
    // Opening it changed nothing in the account.
    r.settle();
    assert_eq!(r.net.names(), ["beach.jpg", "small.png", "third.jpg"]);
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn what_the_person_does_in_explorer_reaches_the_account() {
    let mut r = Rig::new("do");
    r.net
        .0
        .lock()
        .unwrap()
        .0
        .albums
        .insert(ALBUM_1.into(), "Coast".into());
    r.net.add(A, "a.jpg", bytes(1, 300_000), &[ALBUM_1]);
    r.net.add(B, "b.jpg", bytes(2, 200_000), &[]);
    r.settle();
    r.other("Rename-Item Coast\\a.jpg c.jpg; Move-Item b.jpg Coast\\b.jpg");
    r.settle();
    assert_eq!(r.net.names(), ["c.jpg", "b.jpg"]);
    // Neither had to be brought here for that.
    let (a, b) = (
        r.file(Some("Coast"), "c.jpg"),
        r.file(Some("Coast"), "b.jpg"),
    );
    assert_eq!(
        (a.here, a.clean, b.here, b.clean),
        (false, true, false, true)
    );
    // Saved again, by writing to it.
    r.other("Add-Content Coast\\c.jpg more -NoNewline");
    r.settle();
    let made = r
        .net
        .0
        .lock()
        .unwrap()
        .0
        .photos
        .values()
        .find(|p| p.original.is_some())
        .cloned()
        .unwrap();
    assert_eq!(
        (made.name.as_str(), made.bytes, made.original.as_deref()),
        ("c.jpg", 300_004, Some(A))
    );
    assert_eq!(
        r.file(Some("Coast"), "c (original).jpg").id.as_deref(),
        Some(A)
    );
    let f = r.file(Some("Coast"), "c.jpg");
    assert!(f.clean && f.here && f.id.as_deref() != Some(A));
    // A new file, a new folder, and one deleted.
    r.other("mkdir Trip | Out-Null; Copy-Item Coast\\c.jpg Trip\\d.jpg; Remove-Item Coast\\b.jpg");
    r.settle();
    let n = r.net.names();
    assert!(
        n.contains(&"d.jpg".into()) && !n.contains(&"b.jpg".into()),
        "{n:?}"
    );
    assert!(
        r.net
            .0
            .lock()
            .unwrap()
            .0
            .albums
            .values()
            .any(|a| a == "Trip")
    );
    // A file someone still writes to is left until they are done.
    let hold = OpenOptions::new()
        .append(true)
        .create(true)
        .share_mode(7)
        .open(r.root.join("e.jpg"))
        .unwrap();
    std::fs::write(r.root.join("e.jpg"), bytes(3, 5000)).unwrap();
    for _ in 0..4 {
        r.round();
    }
    assert!(!r.net.names().contains(&"e.jpg".into()));
    drop(hold);
    r.settle();
    assert!(r.net.names().contains(&"e.jpg".into()));
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn what_changes_in_the_account_changes_the_files() {
    let mut r = Rig::new("there");
    r.net
        .0
        .lock()
        .unwrap()
        .0
        .albums
        .insert(ALBUM_1.into(), "Coast".into());
    r.net.add(A, "a.jpg", bytes(1, 300_000), &[ALBUM_1]);
    r.net.add(B, "b.jpg", bytes(2, 200_000), &[ALBUM_1]);
    r.settle();
    {
        let mut n = r.net.0.lock().unwrap();
        n.0.albums.insert(ALBUM_1.into(), "Seaside".into());
        n.0.photos.get_mut(A).unwrap().name = "z.jpg".into();
        n.0.photos.remove(B);
    }
    r.settle();
    let disk = r.shell.look().unwrap();
    assert_eq!(
        disk.files.iter().map(|f| f.at.text()).collect::<Vec<_>>(),
        ["Seaside\\z.jpg"]
    );
    assert!(!disk.files[0].here && disk.files[0].clean);
    r.net.0.lock().unwrap().0.albums.clear();
    r.net
        .0
        .lock()
        .unwrap()
        .0
        .photos
        .get_mut(A)
        .unwrap()
        .albums
        .clear();
    r.settle();
    let disk = r.shell.look().unwrap();
    assert_eq!(
        (disk.files[0].at.text(), disk.dirs.len()),
        ("z.jpg".into(), 0)
    );
    // Nothing is ever written over.
    std::fs::write(r.root.join("y.jpg"), "mine").unwrap();
    let to = |s: &str| Place::new(None, s);
    assert!(r.shell.rename(&to("z.jpg"), &to("y.jpg")).is_err());
    assert_eq!(std::fs::read(r.root.join("y.jpg")).unwrap(), b"mine");
}

/// Takes a file of the tests out of the bin for good, and the note that Windows keeps of it.
fn from_bin(at: &Path) -> Vec<u8> {
    let b = std::fs::read(at).unwrap();
    let name = at.file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with("$R"), "{name}");
    std::fs::remove_file(at.with_file_name(name.replacen("$R", "$I", 1))).unwrap();
    std::fs::remove_file(at).unwrap();
    b
}

/// The files in the bin that were in this folder, as the notes of Windows say.
fn from_the_bin_of(root: &Path) -> Vec<PathBuf> {
    let probe = root.join("where.txt");
    std::fs::write(&probe, "where").unwrap();
    let at = place(recycle(&probe).unwrap());
    let bin = at.parent().unwrap().to_path_buf();
    from_bin(&at);
    let text: Vec<u8> = root
        .to_str()
        .unwrap()
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let all = std::fs::read_dir(bin).unwrap().flatten();
    all.filter_map(|e| {
        let name = e.file_name().into_string().ok()?;
        let note = std::fs::read(
            e.path()
                .with_file_name(name.strip_prefix("$R").map(|n| format!("$I{n}"))?),
        );
        note.ok()?
            .windows(text.len())
            .any(|w| w == text)
            .then(|| e.path())
    })
    .collect()
}

fn place(went: Went) -> PathBuf {
    match went {
        Went::In(at) => at,
        _ => panic!("{went:?}"),
    }
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn a_downloaded_photo_is_whole_in_the_recycle_bin_and_new_when_it_comes_back() {
    let mut r = Rig::new("bin");
    // As no other file in the bin.
    let own = |n: usize| {
        let mut b = bytes(1, n);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        b[..16].copy_from_slice(&now.unwrap().as_nanos().to_le_bytes());
        b
    };
    let (a, c) = (own(300_000), own(100_000));
    r.net.add(A, "a.jpg", a.clone(), &[]);
    let b = own(200_000);
    r.net.add(B, "b.jpg", b.clone(), &[]);
    r.net.add(C, "c.jpg", c.clone(), &[]);
    r.settle();
    // Whole, though a program says of it that it is not at hand.
    r.other("Get-FileHash a.jpg, c.jpg | Out-Null; attrib +o c.jpg");
    r.settle();
    assert!(!r.file(None, "b.jpg").here);
    let at = place(recycle(&r.root.join("a.jpg")).unwrap());
    let bin = at.parent().unwrap().to_path_buf();
    assert!(!r.root.join("a.jpg").exists());
    // Gone in the account: the one that is here goes to the bin, and of the other there is nothing.
    for id in [A, B, C] {
        r.net.0.lock().unwrap().0.photos.remove(id);
    }
    r.settle();
    assert!(r.shell.look().unwrap().files.is_empty());
    let in_bin = |b: &[u8]| {
        let mut all = from_the_bin_of(&r.root).into_iter();
        all.find(|p| std::fs::read(p).is_ok_and(|x| x == b))
    };
    let other = in_bin(&c).expect("the folder's own removal went to the bin");
    assert_eq!(in_bin(&b), None);
    // Brought back as Windows does it, it is a photo of its own.
    std::fs::rename(&other, r.root.join("c.jpg")).unwrap();
    let note = other.file_name().unwrap().to_str().unwrap();
    std::fs::remove_file(bin.join(note.replacen("$R", "$I", 1))).unwrap();
    r.settle();
    assert_eq!(r.net.names(), ["c.jpg"]);
    // It opens with no cloud folder there too.
    drop(r);
    assert!(from_bin(&at) == a);
}

/// Windows' settings of the Recycle Bin as this process sees them, and no other does. Made before anything of Windows' own
/// shell is used in it, which keeps the key that it finds first.
struct Bin {
    own: windows_registry::Key,
    _user: windows_registry::Key,
    name: String,
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegOverridePredefKey(key: *mut std::ffi::c_void, new: *mut std::ffi::c_void) -> u32;
}
const USER: *mut std::ffi::c_void = 0x8000_0001_u32 as i32 as isize as _;

impl Bin {
    fn new() -> Self {
        use std::os::windows::ffi::OsStrExt;
        use windows_registry::CURRENT_USER;
        let temp = std::env::temp_dir();
        let disk: Vec<u16> = temp.as_os_str().encode_wide().take(3).chain([0]).collect();
        let mut volume = [0u16; 64];
        // SAFETY: a drive that ends in a zero, and room of the size it is told.
        let ok = unsafe {
            fs::GetVolumeNameForVolumeMountPointW(disk.as_ptr(), volume.as_mut_ptr(), 64)
        };
        assert_ne!(ok, 0);
        let volume = String::from_utf16_lossy(&volume);
        let id = &volume[volume.find('{').unwrap()..=volume.find('}').unwrap()];
        let name = format!(r"Software\Editmamei test {}", std::process::id());
        let user = CURRENT_USER.create(&name).unwrap();
        let own = user
            .create(format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{id}"
            ))
            .unwrap();
        // SAFETY: the key is open for as long as it stands for the other.
        assert_eq!(unsafe { RegOverridePredefKey(USER, user.as_raw() as _) }, 0);
        let bin = Self {
            own,
            _user: user,
            name,
        };
        bin.set(false, 1000);
        bin
    }
    /// `size`: in MB.
    fn set(&self, off: bool, size: u32) {
        self.own.set_u32("NukeOnDelete", off.into()).unwrap();
        self.own.set_u32("MaxCapacity", size).unwrap();
    }
}

impl Drop for Bin {
    fn drop(&mut self) {
        // SAFETY: with no key it is the person's own again.
        unsafe { RegOverridePredefKey(USER, std::ptr::null_mut()) };
        windows_registry::CURRENT_USER
            .remove_tree(&self.name)
            .unwrap();
    }
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn a_bin_that_is_off_or_too_small_keeps_the_file() {
    const ME: &str = "remote::folder::shell::tests::a_bin_that_is_off_or_too_small_keeps_the_file";
    const CASE: &str = "EDITMAMEI_TEST_BIN";
    const MB: usize = 1024 * 1024;
    // The settings are seen by a whole process, so each case has one of its own.
    let Ok(case) = std::env::var(CASE) else {
        for case in ["1 100", "0 0", "0 2", "0 3", "0 4"] {
            let out = Command::new(std::env::current_exe().unwrap())
                .args(["--ignored", "--exact", ME, "--nocapture"])
                .env(CASE, case)
                .output()
                .unwrap();
            let text = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
            assert!(
                out.status.success() && text.contains("1 passed"),
                "{case}: {text}"
            );
        }
        return;
    };
    let (off, size) = case.split_once(' ').unwrap();
    let (off, size): (u32, u32) = (off.parse().unwrap(), size.parse().unwrap());
    let bin = Bin::new();
    let mut r = Rig::new("small");
    let b = bytes(1, 3 * MB);
    r.net.add(A, "a.jpg", b.clone(), &[]);
    r.settle();
    r.other("Get-FileHash a.jpg | Out-Null");
    r.settle();
    // One goes with the bin as it was: the person changes it while the app runs.
    let before = r.root.join("before.jpg");
    std::fs::write(&before, "before").unwrap();
    assert!(from_bin(&place(recycle(&before).unwrap())) == b"before");
    bin.set(off == 1, size);
    let file = r.root.join("a.jpg");
    if off == 0 && size as usize * MB > b.len() {
        assert!(from_bin(&place(recycle(&file).unwrap())) == b);
        return;
    }
    r.net.0.lock().unwrap().0.photos.remove(A);
    let d = r.settle();
    assert_eq!(d.left, [(Place::new(None, "a.jpg"), Why::NoBin)]);
    assert!(std::fs::read(&file).unwrap() == b);
    assert!(r.file(None, "a.jpg").clean && r.net.names().is_empty());
    // As it was again, and the person asks for it.
    bin.set(false, 1000);
    r.sync.again();
    r.settle();
    assert!(!file.exists());
    let all = from_the_bin_of(&r.root);
    let mine = all.iter().find(|p| std::fs::read(p).is_ok_and(|x| x == b));
    from_bin(mine.expect("it is in the bin"));
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn the_bytes_of_a_photo_that_is_gone_in_the_account_stay_here() {
    let mut r = Rig::new("only");
    let (a, b) = (bytes(1, 3_000_000), bytes(2, 3_000_000));
    r.net.add(A, "a.jpg", a.clone(), &[]);
    r.net.add(B, "b.jpg", b.clone(), &[]);
    r.settle();
    let get = "Get-FileHash a.jpg, b.jpg | Out-Null";
    r.other(get);
    // As Windows does it by itself, or another program: it asks first.
    let free = |r: &Rig, name: &str| {
        r.other(&format!(
            "Add-Type -Namespace N -Name C -MemberDefinition '
            [DllImport(\"cldapi.dll\")] public static extern int CfDehydratePlaceholder(IntPtr h, long at, long n, uint f, IntPtr o);
            [DllImport(\"kernel32.dll\", CharSet=CharSet.Unicode)] public static extern IntPtr CreateFileW(string p, uint a, uint s, IntPtr x, uint c, uint f, IntPtr t);
            [DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr h);'
            $h = [N.C]::CreateFileW(\"$PWD\\{name}\", 0x40000000, 7, 0, 3, 0, 0)
            [N.C]::CfDehydratePlaceholder($h, 0, -1, 0, 0) -eq 0
            [void][N.C]::CloseHandle($h)"
        ))
    };
    assert_eq!(free(&r, "a.jpg"), "True");
    assert!(!r.file(None, "a.jpg").here);
    r.other(get);
    let mut cloud = r.net.0.lock().unwrap().0.clone();
    cloud.photos.remove(A);
    r.shell.stored(&cloud);
    assert_eq!(free(&r, "a.jpg"), "False");
    // And as the person asks for it in the menu.
    r.other("attrib +u a.jpg; attrib +u b.jpg");
    r.shell.look().unwrap();
    assert!(!r.shell.wishes());
    assert!(r.file(None, "a.jpg").here && !r.file(None, "b.jpg").here);
    assert!(std::fs::read(r.root.join("a.jpg")).unwrap() == a);
}

#[test]
#[ignore = "uses the Recycle Bin"]
fn a_file_that_has_no_recycle_bin_stays() {
    let dir = std::env::temp_dir().join(format!("editmamei-no-bin-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let file = dir.join("a.jpg");
    std::fs::write(&file, "one").unwrap();
    // The same disk as another computer sees it.
    let text = file.to_str().unwrap();
    let far = PathBuf::from(format!(r"\\localhost\{}${}", &text[..1], &text[2..]));
    assert!(far.exists(), "{far:?}");
    assert_eq!(recycle(&far), Ok(Went::NoBin));
    assert_eq!(std::fs::read(&file).unwrap(), b"one");
    // One that a program holds stays for now.
    let held = OpenOptions::new()
        .read(true)
        .share_mode(READ)
        .open(&file)
        .unwrap();
    assert!(recycle(&file).is_err());
    drop(held);
    assert!(from_bin(&place(recycle(&file).unwrap())) == b"one");
    std::fs::remove_dir(&dir).unwrap();
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn an_edit_that_keeps_the_size_and_the_date_is_not_lost() {
    let mut r = Rig::new("date");
    r.net.add(A, "a.jpg", bytes(1, 300_000), &[]);
    r.net.add(B, "b.jpg", bytes(2, 200_000), &[]);
    r.settle();
    r.other("Get-FileHash a.jpg, b.jpg | Out-Null");
    r.settle();
    let edit = |r: &Rig, name: &str| {
        r.other(&format!(
            "$was = (Get-Item {name}).LastWriteTimeUtc
            $f = [IO.File]::Open(\"$PWD\\{name}\", 'Open', 'Write'); $f.WriteByte(250); $f.Close()
            (Get-Item {name}).LastWriteTimeUtc = $was"
        ))
    };
    let was = r.file(None, "a.jpg");
    edit(&r, "a.jpg");
    edit(&r, "b.jpg");
    let f = r.file(None, "a.jpg");
    assert_eq!((f.bytes, f.written, f.here), (was.bytes, was.written, true));
    // Gone in the account before anyone noticed: it does not go here.
    let at = Place::new(None, "a.jpg");
    assert!(r.shell.remove(&at, (f.bytes, f.written)).is_err());
    assert!(!r.file(None, "a.jpg").clean);
    // Noticed after a while without that.
    r.shell.good_for = Duration::ZERO;
    r.settle();
    let n = r.net.0.lock().unwrap().0.photos.clone();
    let made = |id: &str| n.values().any(|p| p.original.as_deref() == Some(id));
    assert!(n.len() == 4 && made(A) && made(B), "{n:#?}");
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn a_file_is_marked_again_while_it_is_shown_or_read_only_and_not_while_it_is_written() {
    let mut r = Rig::new("hold");
    r.net.add(A, "a.jpg", bytes(1, 300_000), &[]);
    r.net.add(B, "b.jpg", bytes(2, 200_000), &[]);
    r.net.add(C, "c.jpg", bytes(3, 100_000), &[]);
    // One that the account has no hash of.
    r.net.0.lock().unwrap().0.photos.get_mut(A).unwrap().hash = None;
    r.settle();
    r.other("Get-FileHash a.jpg, b.jpg, c.jpg | Out-Null");
    r.settle();
    assert_eq!(
        r.sync.base.photos[A].hash,
        Some(hash_of(&bytes(1, 300_000)))
    );
    r.other("Rename-Item a.jpg d.jpg; Rename-Item b.jpg e.jpg; attrib +r e.jpg; Rename-Item c.jpg f.jpg");
    let shown = |name: &str, mode: u32| {
        let mut o = OpenOptions::new();
        o.read(true)
            .share_mode(mode)
            .open(r.root.join(name))
            .unwrap()
    };
    // As a viewer that lets nobody write meanwhile.
    let viewer = shown("d.jpg", READ);
    let mut o = OpenOptions::new();
    let writer = o.append(true).share_mode(7).open(r.root.join("f.jpg"));
    let writer = writer.unwrap();
    for _ in 0..4 {
        r.round();
    }
    let [d, e, f] = ["d.jpg", "e.jpg", "f.jpg"].map(|n| r.file(None, n));
    assert!(d.clean && e.clean && !f.clean, "{d:?} {e:?} {f:?}");
    assert!(
        std::fs::metadata(r.root.join("e.jpg"))
            .unwrap()
            .permissions()
            .readonly()
    );
    drop((viewer, writer));
    r.settle();
    assert!(r.file(None, "f.jpg").clean);
    // None of them was sent.
    assert_eq!(r.net.names(), ["d.jpg", "e.jpg", "f.jpg"]);
    // One that is not clean any more says nothing of the photo's bytes.
    let f = r.file(None, "f.jpg");
    r.other("Add-Content f.jpg more -NoNewline");
    let now = r.file(None, "f.jpg");
    let at = Place::new(None, "f.jpg");
    assert_eq!(r.shell.hash_if_clean(&at, (now.bytes, now.written)), None);
    assert_eq!(
        r.shell.bind(C, &at, (now.bytes, now.written), Some("0")),
        Ok(false)
    );
    assert!(
        r.shell
            .bind(C, &at, (f.bytes, f.written), Some("0"))
            .is_err()
    );
    r.other("attrib -r e.jpg");
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn keeping_a_photo_here_and_freeing_its_space() {
    let mut r = Rig::new("wish");
    let a = bytes(1, 3_000_000);
    r.net.add(A, "a.jpg", a.clone(), &[]);
    r.settle();
    r.other("attrib +p -u a.jpg");
    r.settle();
    assert!(r.file(None, "a.jpg").here);
    r.other("attrib +u -p a.jpg");
    r.settle();
    assert!(!r.file(None, "a.jpg").here);
    // Opened after that, it stays: the wish was for once.
    r.other("Get-FileHash a.jpg | Out-Null");
    r.settle();
    assert!(r.file(None, "a.jpg").here);
    // One that was changed does not lose what is in it.
    r.other("Add-Content a.jpg more -NoNewline; attrib +u a.jpg");
    r.shell.look().unwrap();
    r.shell.wishes();
    assert_eq!(
        std::fs::read(r.root.join("a.jpg")).unwrap().len(),
        a.len() + 4
    );
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn it_goes_on_after_a_restart_and_leaves_what_is_here_when_it_is_switched_off() {
    let mut r = Rig::new("off");
    r.net.add(A, "a.jpg", bytes(1, 300_000), &[]);
    r.net.add(B, "b.jpg", bytes(2, 200_000), &[]);
    r.settle();
    r.other("Get-FileHash a.jpg | Out-Null");
    // The app ended, and nothing is known.
    r.shell.connection = None;
    r.sync = Sync::default();
    // An update of the app registers it again: the files stay what they are.
    register(&r.root, &r.who).unwrap();
    r.shell = Rig::connected(&r.root, &r.net);
    r.settle();
    assert_eq!(
        (r.net.names().len(), r.shell.look().unwrap().files.len()),
        (2, 2)
    );
    assert_eq!(
        r.other("(Get-Item b.jpg).Length; (Get-FileHash b.jpg).Hash.Length"),
        "200000\r\n64"
    );
    r.other("attrib +u b.jpg");
    r.settle();
    let base: Base = r.sync.base.clone();
    // Off.
    r.shell.connection = None;
    unregister(&r.who).unwrap();
    let left: Vec<_> = std::fs::read_dir(&r.root)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(left, ["a.jpg"]);
    assert!(!Shell::is_ours(&r.root, &r.who));
    // On again: the one that stayed is the photo it was.
    register(&r.root, &r.who).unwrap();
    r.shell = Rig::connected(&r.root, &r.net);
    let disk = r.shell.look().unwrap();
    r.sync = Sync::new(crate::remote::folder::still_there(base, &disk));
    r.settle();
    assert_eq!(r.net.names(), ["a.jpg", "b.jpg"]);
    assert_eq!(r.file(None, "a.jpg").id.as_deref(), Some(A));
    // The folder itself gone is no wish to delete the photos.
    std::fs::rename(&r.root, r.root.with_extension("moved")).unwrap();
    assert!(r.shell.look().is_err());
    std::fs::create_dir(&r.root).unwrap();
    assert!(r.shell.look().is_err());
    std::fs::remove_dir(&r.root).unwrap();
    std::fs::rename(r.root.with_extension("moved"), &r.root).unwrap();
    assert!(r.shell.look().is_ok());
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn photos_that_were_in_the_folder_go_to_the_account_once_each() {
    let mut r = Rig::over("merge", |root| {
        std::fs::create_dir(root.join("Trip")).unwrap();
        std::fs::write(root.join("a.jpg"), bytes(1, 300_000)).unwrap();
        std::fs::write(root.join("Trip").join("b.jpg"), bytes(2, 200_000)).unwrap();
        std::fs::write(root.join("notes.txt"), b"mine").unwrap();
    });
    // The account has one of them already.
    r.net.add(A, "a.jpg", bytes(1, 300_000), &[]);
    r.settle();
    let mut names = r.net.names();
    names.sort();
    assert_eq!(names, ["a.jpg", "b.jpg"]);
    assert_eq!(r.file(None, "a.jpg").id.as_deref(), Some(A));
    assert!(r.file(Some("Trip"), "b.jpg").id.is_some());
    assert_eq!(r.net.0.lock().unwrap().0.albums.len(), 1);
    assert_eq!(std::fs::read(r.root.join("notes.txt")).unwrap(), b"mine");
    assert_eq!(
        std::fs::read(r.root.join("Trip").join("b.jpg")).unwrap(),
        bytes(2, 200_000)
    );
}

#[test]
#[ignore = "registers a cloud folder with Windows"]
fn a_folder_that_another_program_keeps_in_a_cloud_is_told_apart() {
    let mut r = Rig::new("holder");
    // As in the app: nothing is connected while a folder is registered. Windows ends the process otherwise.
    r.shell.connection = None;
    let inside = r.root.join("Inside");
    std::fs::create_dir(&inside).unwrap();
    let other = format!("test-other-{}", std::process::id());
    assert_eq!(holder(&r.root, &r.who).unwrap(), None);
    // To another copy of the app it is taken, and so are the folders in it and around it.
    let around = r.root.parent().unwrap().to_path_buf();
    assert!(holder(&around, &other).unwrap().is_some());
    for root in [&r.root, &inside] {
        let by = holder(root, &other).unwrap();
        assert_eq!(by.as_deref(), Some("Another copy of Editmamei Desktop"));
        assert!(register(root, &other).is_err());
    }
    // One beside it is free, also after those refusals.
    let beside = r.root.with_extension("beside");
    std::fs::create_dir(&beside).unwrap();
    let _left = Left(beside.clone(), other.clone());
    assert_eq!(holder(&beside, &other).unwrap(), None);
    register(&beside, &other).unwrap();
    assert!(Shell::is_ours(&beside, &other));
}
