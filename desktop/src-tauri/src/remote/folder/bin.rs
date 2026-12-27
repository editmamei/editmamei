//! The Recycle Bin of Windows.

use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use windows::Win32::Foundation::E_ABORT;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
    CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FOF_NO_CONNECTED_ELEMENTS, FOF_NO_UI, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FileOperation,
    IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl, IShellItem,
    SHCreateItemFromParsingName, SHQUERYRBINFO, SHQueryRecycleBinW, SIGDN_FILESYSPATH,
    TSF_DELETE_RECYCLE_IF_POSSIBLE,
};
use windows::core::{HRESULT, PCWSTR, Ref, Result as Win, implement};
use windows_sys::Win32::Storage::FileSystem as fs;

/// What the person set for the bin of each disk, or Windows by itself.
const BINS: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume";

#[derive(Clone, Debug, PartialEq)]
pub enum Went {
    /// Where it is now.
    In(PathBuf),
    /// Windows would delete it for good, or another file for it: it is where it was.
    NoBin,
}

#[derive(Default)]
struct Seen {
    no_bin: bool,
    now: Option<PathBuf>,
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

/// The bin of one disk, in bytes.
#[derive(Clone, Copy, Debug)]
struct Room {
    most: u64,
    used: u64,
}

impl Room {
    /// Windows deletes a file for good that is not smaller than the bin, and says so only afterwards. When the bin is full
    /// it deletes what is in it the longest. Neither is to happen for a photo that the person did not delete here.
    fn has(self, size: u64) -> bool {
        self.used.saturating_add(size) < self.most
    }
}

/// None: there is no bin for this file, as on a disk of another computer.
fn room(path: &Path) -> Option<Room> {
    let (mut disk, mut volume) = (vec![0u16; 1024], [0u16; 64]);
    // SAFETY: the paths end in a zero, and each buffer has the length that is given with it.
    let known = unsafe {
        fs::GetVolumePathNameW(wide(path).as_ptr(), disk.as_mut_ptr(), disk.len() as u32) != 0
            && fs::GetVolumeNameForVolumeMountPointW(
                disk.as_ptr(),
                volume.as_mut_ptr(),
                volume.len() as u32,
            ) != 0
    };
    let volume = String::from_utf16_lossy(&volume);
    let id = known.then(|| volume.get(volume.find('{')?..=volume.find('}')?))??;
    let set = windows_registry::CURRENT_USER.open(format!(r"{BINS}\{id}"));
    let most = match set.and_then(|k| k.get_u32("MaxCapacity")) {
        Ok(mb) => u64::from(mb) * 1024 * 1024,
        // Nothing was put in it yet: Windows then gives it at least a twentieth of the disk.
        Err(_) => {
            let (mut all, none) = (0, std::ptr::null_mut());
            // SAFETY: as above, and it writes to `all` only.
            let ok = unsafe { fs::GetDiskFreeSpaceExW(disk.as_ptr(), none, &mut all, none) };
            (ok != 0).then_some(all / 20)?
        }
    };
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: the path ends in a zero, and it is given a struct of the size it says.
    unsafe { SHQueryRecycleBinW(PCWSTR(disk.as_ptr()), &mut info) }.ok()?;
    let used = info.i64Size.try_into().ok()?;
    Some(Room { most, used })
}

/// Moves one file to the Recycle Bin, without a window. Never deletes it, or anything else to make room: with no bin for it,
/// or no room there, it stays.
pub fn recycle(path: &Path) -> Result<Went, String> {
    const NO: &str = "The file could not be moved to the Recycle Bin.";
    let size = std::fs::symlink_metadata(path)
        .map_err(|e| format!("{NO} ({e})"))?
        .file_size();
    if !room(path).is_some_and(|r| r.has(size)) {
        return Ok(Went::NoBin);
    }
    let path = path.to_path_buf();
    // The shell wants a thread of its own kind, and the caller's may be of the other.
    let done = std::thread::Builder::new().spawn(move || {
        // SAFETY: the thread is new, and everything that was made on it is gone before the end of it.
        unsafe {
            let ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            if ok.is_err() {
                return Err(ok.message());
            }
            let r = moved(&path);
            CoUninitialize();
            r
        }
    });
    done.map_err(|e| e.to_string())
        .and_then(|t| t.join().unwrap_or_else(|_| Err("it stopped".into())))
        .map_err(|e| format!("{NO} ({e})"))
}

/// SAFETY: only on a thread that COM was started on for one apartment.
unsafe fn moved(path: &Path) -> Result<Went, String> {
    let name = wide(path);
    let text = |e: windows::core::Error| e.message();
    unsafe {
        // A path that the shell cannot have, as a very long one, has no bin either.
        let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(name.as_ptr()), None)
        else {
            return if path.exists() {
                Ok(Went::NoBin)
            } else {
                Err("it is gone".into())
            };
        };
        let seen = Arc::new(Mutex::new(Seen::default()));
        let watch: IFileOperationProgressSink = Watch(seen.clone()).into();
        let op: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(text)?;
        op.SetOperationFlags(
            FOF_NO_UI | FOF_NO_CONNECTED_ELEMENTS | FOFX_RECYCLEONDELETE | FOFX_EARLYFAILURE,
        )
        .map_err(text)?;
        op.DeleteItem(&item, &watch).map_err(text)?;
        let done = op.PerformOperations();
        let stopped = op.GetAnyOperationsAborted().is_ok_and(|b| b.as_bool());
        let seen = std::mem::take(&mut *seen.lock().unwrap());
        if seen.no_bin {
            return Ok(Went::NoBin);
        }
        done.map_err(text)?;
        if stopped || path.exists() {
            return Err("Windows left it where it is".into());
        }
        seen.now
            .map(Went::In)
            .ok_or_else(|| "Windows does not say where it is".into())
    }
}

/// Stops Windows before it deletes a file that it does not put in the bin. It says so only here.
#[implement(IFileOperationProgressSink)]
struct Watch(Arc<Mutex<Seen>>);

impl IFileOperationProgressSink_Impl for Watch_Impl {
    fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> Win<()> {
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 != 0 {
            return Ok(());
        }
        self.0.lock().unwrap().no_bin = true;
        Err(E_ABORT.into())
    }
    fn PostDeleteItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: HRESULT,
        now: Ref<IShellItem>,
    ) -> Win<()> {
        if let Some(item) = now.as_ref() {
            // SAFETY: the text is the shell's, ends in a zero, and is given back once it is copied.
            unsafe {
                if let Ok(name) = item.GetDisplayName(SIGDN_FILESYSPATH) {
                    self.0.lock().unwrap().now = name.to_string().ok().map(PathBuf::from);
                    CoTaskMemFree(Some(name.0 as _));
                }
            }
        }
        Ok(())
    }
    fn StartOperations(&self) -> Win<()> {
        Ok(())
    }
    fn FinishOperations(&self, _: HRESULT) -> Win<()> {
        Ok(())
    }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Win<()> {
        Ok(())
    }
    fn PostRenameItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Win<()> {
        Ok(())
    }
    fn PreMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Win<()> {
        Ok(())
    }
    fn PostMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Win<()> {
        Ok(())
    }
    fn PreCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Win<()> {
        Ok(())
    }
    fn PostCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Win<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Win<()> {
        Ok(())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Win<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> Win<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> Win<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> Win<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> Win<()> {
        Ok(())
    }
}

#[cfg(test)]
#[path = "bin_tests.rs"]
mod tests;
