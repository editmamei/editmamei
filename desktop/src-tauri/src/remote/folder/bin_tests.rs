//! With the Recycle Bin itself. Windows deletes what is in a bin to make room in it, so the tests that put a file there run
//! only on a computer that is thrown away afterwards, as the one of a workflow:
//! `EDITMAMEI_THROWAWAY=yes cargo test --features remote -- --ignored --test-threads=1 folder::bin`.

use super::*;
use std::process::Command;
use windows_registry::{CURRENT_USER, Key};

const MB: usize = 1024 * 1024;

/// Before anything else in each test that uses the bin.
fn throwaway() {
    assert!(
        std::env::var("EDITMAMEI_THROWAWAY").is_ok_and(|v| v == "yes"),
        "This can delete what is in the Recycle Bin of this computer for good."
    );
}

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Self {
        let name = format!("editmamei-{name}-{}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        std::fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn file(&self, name: &str, size: usize) -> PathBuf {
        let file = self.0.join(name);
        std::fs::write(&file, bytes(name, size)).unwrap();
        file
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn bytes(name: &str, size: usize) -> Vec<u8> {
    name.bytes().cycle().take(size).collect()
}

fn place(went: Result<Went, String>) -> PathBuf {
    match went {
        Ok(Went::In(at)) => at,
        _ => panic!("{went:?}"),
    }
}

#[test]
fn a_file_goes_only_where_nothing_has_to_leave_for_it() {
    let room = |used| Room { most: 100, used };
    assert!(room(0).has(99) && !room(0).has(100));
    assert!(room(60).has(39) && !room(60).has(40));
    // The person made it smaller than what is in it.
    assert!(!room(500).has(1) && !room(u64::MAX).has(1));
    assert!(!Room { most: 0, used: 0 }.has(0));
}

#[test]
#[ignore = "deletes what is in the Recycle Bin"]
fn a_file_is_whole_in_the_bin_and_one_in_use_stays() {
    use std::os::windows::fs::OpenOptionsExt;
    throwaway();
    let dir = Dir::new("whole");
    let file = dir.file("a.jpg", 300_000);
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(fs::FILE_SHARE_READ)
        .open(&file)
        .unwrap();
    assert!(recycle(&file).is_err());
    assert!(file.exists());
    drop(held);
    let at = place(recycle(&file));
    assert!(!file.exists());
    assert!(std::fs::read(&at).unwrap() == bytes("a.jpg", 300_000));
    assert!(recycle(&file).is_err(), "it is gone");
}

/// Windows' settings of the Recycle Bin as this process sees them, and no other does. Made before anything of Windows' own
/// shell is used in it, which keeps the key that it finds first.
struct Bin {
    own: Key,
    _user: Key,
    name: String,
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegOverridePredefKey(key: *mut std::ffi::c_void, new: *mut std::ffi::c_void) -> u32;
}
const USER: *mut std::ffi::c_void = 0x8000_0001_u32 as i32 as isize as _;

impl Bin {
    fn new(dir: &Path) -> Self {
        let disk = wide(Path::new(&dir.to_str().unwrap()[..3]));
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
        let own = user.create(format!(r"{BINS}\{id}")).unwrap();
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
        CURRENT_USER.remove_tree(&self.name).unwrap();
    }
}

#[test]
#[ignore = "deletes what is in the Recycle Bin"]
fn a_bin_that_is_off_small_or_full_takes_nothing_and_loses_nothing() {
    const ME: &str = "remote::folder::bin::tests::a_bin_that_is_off_small_or_full_takes_nothing_and_loses_nothing";
    const INSIDE: &str = "EDITMAMEI_TEST_INSIDE";
    throwaway();
    // The settings are those of a whole process, so it has one of its own.
    if std::env::var(INSIDE).is_err() {
        let out = Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", ME, "--nocapture"])
            .env(INSIDE, "yes")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success() && text.contains("1 passed"), "{text}");
        return;
    }
    let dir = Dir::new("full");
    let bin = Bin::new(&dir.0);
    let used = || room(&dir.0).unwrap().used;
    let stays = |file: &Path, why: &str| {
        assert_eq!(recycle(file), Ok(Went::NoBin), "{why}");
        assert!(file.exists(), "{why}");
    };
    let first = place(recycle(&dir.file("first.jpg", 3 * MB)));
    let with_first = used();
    assert!(with_first >= 3 * MB as u64);
    let file = dir.file("next.jpg", 3 * MB);
    // The person changes it while the app runs.
    bin.set(true, 1000);
    stays(&file, "off");
    bin.set(false, 0);
    stays(&file, "none");
    bin.set(false, 2);
    stays(&file, "smaller than the file");
    let most = (with_first / MB as u64) as u32 + 2;
    bin.set(false, most);
    stays(&file, "not enough left");
    assert!(std::fs::read(&first).unwrap() == bytes("first.jpg", 3 * MB));
    assert_eq!(used(), with_first);
    bin.set(false, most + 3);
    let next = place(recycle(&file));
    assert!(std::fs::read(&next).unwrap() == bytes("next.jpg", 3 * MB));
    assert!(first.exists());
}

#[test]
#[ignore = "deletes what is in the Recycle Bin"]
fn a_disk_of_another_computer_has_no_bin() {
    throwaway();
    let dir = Dir::new("far");
    let file = dir.file("a.jpg", 10);
    let text = file.to_str().unwrap();
    let far = PathBuf::from(format!(r"\\localhost\{}${}", &text[..1], &text[2..]));
    assert!(far.exists(), "{far:?}");
    assert_eq!(recycle(&far), Ok(Went::NoBin));
    assert!(file.exists());
}
