//! The Recycle Bin of Windows.

use std::os::windows::ffi::OsStrExt;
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
    SHCreateItemFromParsingName, SIGDN_FILESYSPATH, TSF_DELETE_RECYCLE_IF_POSSIBLE,
};
use windows::core::{HRESULT, PCWSTR, Ref, Result as Win, implement};

#[derive(Clone, Debug, PartialEq)]
pub enum Went {
    /// Where it is now, when Windows says so.
    In(Option<PathBuf>),
    /// Windows would delete it for good: it is where it was.
    NoBin,
}

#[derive(Default)]
struct Seen {
    no_bin: bool,
    now: Option<PathBuf>,
}

/// Moves one file to the Recycle Bin, without a window. Never deletes it: with no bin for it, it stays.
pub fn recycle(path: &Path) -> Result<Went, String> {
    let path = path.to_path_buf();
    // The shell wants a thread of its own kind, and the caller's may be of the other.
    let done = std::thread::spawn(move || {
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
    done.join()
        .unwrap_or_else(|_| Err("it stopped".into()))
        .map_err(|e| format!("The file could not be moved to the Recycle Bin. ({e})"))
}

/// SAFETY: only on a thread that COM was started on for one apartment.
unsafe fn moved(path: &Path) -> Result<Went, String> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let text = |e: windows::core::Error| e.message();
    unsafe {
        // A path that the shell cannot have, as a very long one, has no bin either.
        let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wide.as_ptr()), None)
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
            return Err("it is in use".into());
        }
        Ok(Went::In(seen.now))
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
