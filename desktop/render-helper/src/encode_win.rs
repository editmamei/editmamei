//! Windows MP4 encoder: a Media Foundation sink writer (H.264, hardware where the machine has it) writing to a byte stream
//! made on the file handle the caller already created. Runs on the encoder thread (COM multithreaded, its own
//! MFStartup/MFShutdown).

use crate::record::FrameSink;
use std::ffi::c_void;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::Mutex;
use windows::core::{implement, Result as WinResult, HRESULT};
use windows::Win32::Foundation::{E_FAIL, E_NOTIMPL, S_OK};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, ISequentialStream_Impl, IStream, IStream_Impl,
    COINIT_MULTITHREADED, LOCKTYPE, STATFLAG, STATSTG, STGC, STGM_READWRITE, STGTY_STREAM,
    STREAM_SEEK, STREAM_SEEK_CUR, STREAM_SEEK_END, STREAM_SEEK_SET,
};

/// An `IStream` over an open file, so Media Foundation writes to the handle we made and never opens a path itself.
#[implement(IStream)]
pub(crate) struct FileStream {
    pub(crate) file: Mutex<File>,
}

#[allow(non_snake_case)]
impl ISequentialStream_Impl for FileStream_Impl {
    fn Read(&self, pv: *mut c_void, cb: u32, pcbread: *mut u32) -> HRESULT {
        if cb == 0 || pv.is_null() {
            if !pcbread.is_null() {
                unsafe { *pcbread = 0 };
            }
            return if cb == 0 { S_OK } else { E_FAIL };
        }
        let mut f = self.file.lock().unwrap();
        let buf = unsafe { std::slice::from_raw_parts_mut(pv as *mut u8, cb as usize) };
        match f.read(buf) {
            Ok(n) => {
                if !pcbread.is_null() {
                    unsafe { *pcbread = n as u32 };
                }
                S_OK
            }
            Err(_) => E_FAIL,
        }
    }

    fn Write(&self, pv: *const c_void, cb: u32, pcbwritten: *mut u32) -> HRESULT {
        if cb == 0 || pv.is_null() {
            if !pcbwritten.is_null() {
                unsafe { *pcbwritten = 0 };
            }
            return if cb == 0 { S_OK } else { E_FAIL };
        }
        let mut f = self.file.lock().unwrap();
        let buf = unsafe { std::slice::from_raw_parts(pv as *const u8, cb as usize) };
        match f.write_all(buf) {
            Ok(()) => {
                if !pcbwritten.is_null() {
                    unsafe { *pcbwritten = cb };
                }
                S_OK
            }
            Err(_) => E_FAIL,
        }
    }
}

#[allow(non_snake_case)]
impl IStream_Impl for FileStream_Impl {
    fn Seek(
        &self,
        dlibmove: i64,
        dworigin: STREAM_SEEK,
        plibnewposition: *mut u64,
    ) -> WinResult<()> {
        let from = match dworigin {
            STREAM_SEEK_SET if dlibmove < 0 => return Err(E_FAIL.into()),
            STREAM_SEEK_SET => SeekFrom::Start(dlibmove as u64),
            STREAM_SEEK_CUR => SeekFrom::Current(dlibmove),
            STREAM_SEEK_END => SeekFrom::End(dlibmove),
            _ => return Err(E_FAIL.into()),
        };
        let pos = self.file.lock().unwrap().seek(from).map_err(|_| E_FAIL)?;
        if !plibnewposition.is_null() {
            unsafe { *plibnewposition = pos };
        }
        Ok(())
    }

    fn SetSize(&self, libnewsize: u64) -> WinResult<()> {
        self.file
            .lock()
            .unwrap()
            .set_len(libnewsize)
            .map_err(|_| E_FAIL.into())
    }

    fn CopyTo(
        &self,
        _pstm: windows::core::Ref<'_, IStream>,
        _cb: u64,
        _pcbread: *mut u64,
        _pcbwritten: *mut u64,
    ) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn Commit(&self, _grfcommitflags: &STGC) -> WinResult<()> {
        self.file.lock().unwrap().flush().map_err(|_| E_FAIL.into())
    }

    fn Revert(&self) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn LockRegion(&self, _liboffset: u64, _cb: u64, _dwlocktype: &LOCKTYPE) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn UnlockRegion(&self, _liboffset: u64, _cb: u64, _dwlocktype: u32) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn Stat(&self, pstatstg: *mut STATSTG, _grfstatflag: &STATFLAG) -> WinResult<()> {
        let len = self
            .file
            .lock()
            .unwrap()
            .metadata()
            .map_err(|_| E_FAIL)?
            .len();
        if pstatstg.is_null() {
            return Err(E_FAIL.into());
        }
        unsafe {
            *pstatstg = STATSTG::default();
            (*pstatstg).r#type = STGTY_STREAM.0 as u32;
            // The byte stream takes its read and write capabilities from here.
            (*pstatstg).grfMode = STGM_READWRITE;
            (*pstatstg).cbSize = len;
        }
        Ok(())
    }

    fn Clone(&self) -> WinResult<IStream> {
        Err(E_NOTIMPL.into())
    }
}

/// COM and Media Foundation for the life of the sink; dropped after it (fields drop in order).
pub(crate) struct MfGuard;

impl MfGuard {
    pub(crate) fn start() -> Result<MfGuard, String> {
        unsafe {
            // S_FALSE (already initialized) is fine; a different threading mode is not.
            CoInitializeEx(None, COINIT_MULTITHREADED)
                .ok()
                .map_err(|e| format!("COM could not start: {e}"))?;
            if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_FULL) {
                CoUninitialize();
                return Err(format!("Media Foundation could not start: {e}"));
            }
        }
        Ok(MfGuard)
    }
}

impl Drop for MfGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

struct Mp4Sink {
    writer: IMFSinkWriter,
    stream: u32,
    width: u32,
    height: u32,
    fps: u32,
    _guard: MfGuard,
}

fn pack(hi: u32, lo: u32) -> u64 {
    ((hi as u64) << 32) | lo as u64
}

/// Opens the sink on `file`: H.264 in an MP4, size must be even.
pub fn open(file: File, width: u32, height: u32, fps: u32) -> Result<Box<dyn FrameSink>, String> {
    if width == 0 || height == 0 || width & 1 != 0 || height & 1 != 0 {
        return Err(format!(
            "an MP4 needs an even width and height, not {width}x{height}"
        ));
    }
    let guard = MfGuard::start()?;
    let e = |what: &str| {
        let what = what.to_string();
        move |err: windows::core::Error| format!("the MP4 encoder failed ({what}): {err}")
    };
    unsafe {
        let stream: IStream = FileStream {
            file: Mutex::new(file),
        }
        .into();
        let bytes = MFCreateMFByteStreamOnStream(&stream).map_err(e("byte stream"))?;

        let mut attrs: Option<IMFAttributes> = None;
        MFCreateAttributes(&mut attrs, 3).map_err(e("attributes"))?;
        let attrs = attrs.ok_or("the MP4 encoder failed (attributes)")?;
        attrs
            .SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)
            .map_err(e("attributes"))?;
        attrs
            .SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)
            .map_err(e("attributes"))?;
        attrs
            .SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4)
            .map_err(e("attributes"))?;
        let writer = MFCreateSinkWriterFromURL(windows::core::PCWSTR::null(), &bytes, &attrs)
            .map_err(e("sink writer"))?;

        let bitrate = ((width as f64 * height as f64 * fps as f64 * 0.2).round() as u64)
            .min(u32::MAX as u64) as u32;
        let out = MFCreateMediaType().map_err(e("media type"))?;
        out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
            .map_err(e("media type"))?;
        out.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
            .map_err(e("media type"))?;
        out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate)
            .map_err(e("media type"))?;
        out.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
            .map_err(e("media type"))?;
        out.SetUINT64(&MF_MT_FRAME_SIZE, pack(width, height))
            .map_err(e("media type"))?;
        out.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1))
            .map_err(e("media type"))?;
        out.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1))
            .map_err(e("media type"))?;
        out.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)
            .map_err(e("media type"))?;
        out.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)
            .map_err(e("media type"))?;
        let index = writer.AddStream(&out).map_err(e("add stream"))?;

        let input = MFCreateMediaType().map_err(e("media type"))?;
        input
            .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
            .map_err(e("media type"))?;
        input
            .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
            .map_err(e("media type"))?;
        input
            .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
            .map_err(e("media type"))?;
        input
            .SetUINT64(&MF_MT_FRAME_SIZE, pack(width, height))
            .map_err(e("media type"))?;
        input
            .SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1))
            .map_err(e("media type"))?;
        input
            .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1))
            .map_err(e("media type"))?;
        input
            .SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)
            .map_err(e("media type"))?;
        input
            .SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)
            .map_err(e("media type"))?;
        input
            .SetUINT32(&MF_MT_DEFAULT_STRIDE, width)
            .map_err(e("media type"))?;
        writer
            .SetInputMediaType(index, &input, None)
            .map_err(e("input type"))?;
        writer.BeginWriting().map_err(e("begin"))?;
        Ok(Box::new(Mp4Sink {
            writer,
            stream: index,
            width,
            height,
            fps,
            _guard: guard,
        }))
    }
}

/// RGB (top row first) to NV12 (BT.709, limited range): the Y plane, then interleaved U and V at half size.
pub fn rgb_to_nv12(rgb: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 3 / 2];
    let (yp, uv) = out.split_at_mut(width * height);
    for y in 0..height {
        for x in 0..width {
            let i = (y * width + x) * 3;
            let (r, g, b) = (rgb[i] as i32, rgb[i + 1] as i32, rgb[i + 2] as i32);
            yp[y * width + x] = (((47 * r + 157 * g + 16 * b + 128) >> 8) + 16) as u8;
        }
    }
    for y in 0..height / 2 {
        for x in 0..width / 2 {
            let (mut r, mut g, mut b) = (0i32, 0i32, 0i32);
            for (dy, dx) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
                let i = ((y * 2 + dy) * width + x * 2 + dx) * 3;
                r += rgb[i] as i32;
                g += rgb[i + 1] as i32;
                b += rgb[i + 2] as i32;
            }
            let (r, g, b) = ((r + 2) / 4, (g + 2) / 4, (b + 2) / 4);
            let o = y * width + x * 2;
            uv[o] = (((-25 * r - 87 * g + 112 * b + 128) >> 8) + 128).clamp(0, 255) as u8;
            uv[o + 1] = (((112 * r - 102 * g - 10 * b + 128) >> 8) + 128).clamp(0, 255) as u8;
        }
    }
    out
}

impl FrameSink for Mp4Sink {
    fn push(&mut self, index: u64, rgb: &[u8]) -> Result<(), String> {
        let (w, h) = (self.width as usize, self.height as usize);
        if rgb.len() != w * h * 3 {
            return Err("a frame has the wrong size".into());
        }
        let nv12 = rgb_to_nv12(rgb, w, h);
        let e = |what: &'static str| {
            move |err: windows::core::Error| format!("the MP4 encoder failed ({what}): {err}")
        };
        unsafe {
            let buffer = MFCreateMemoryBuffer(nv12.len() as u32).map_err(e("buffer"))?;
            let mut data: *mut u8 = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None).map_err(e("buffer"))?;
            std::ptr::copy_nonoverlapping(nv12.as_ptr(), data, nv12.len());
            buffer.Unlock().map_err(e("buffer"))?;
            buffer
                .SetCurrentLength(nv12.len() as u32)
                .map_err(e("buffer"))?;
            let sample = MFCreateSample().map_err(e("sample"))?;
            sample.AddBuffer(&buffer).map_err(e("sample"))?;
            let fps = self.fps as u128;
            sample
                .SetSampleTime((index as u128 * 10_000_000 / fps) as i64)
                .map_err(e("sample"))?;
            // The next frame's time minus this one's, so the durations add up exactly.
            let next = ((index as u128 + 1) * 10_000_000 / fps) as i64;
            let this = (index as u128 * 10_000_000 / fps) as i64;
            sample.SetSampleDuration(next - this).map_err(e("sample"))?;
            self.writer
                .WriteSample(self.stream, &sample)
                .map_err(e("write"))?;
        }
        Ok(())
    }

    fn finish(self: Box<Self>) -> Result<(), String> {
        unsafe {
            self.writer
                .Finalize()
                .map_err(|e| format!("the MP4 encoder failed (finalize): {e}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::rgb_to_nv12;

    #[test]
    fn nv12_planes_and_orientation() {
        // 4x2: top row red, bottom row blue. The Y plane is top-down; there is one chroma row.
        let mut rgb = Vec::new();
        for y in 0..2 {
            for _ in 0..4 {
                rgb.extend_from_slice(if y == 0 { &[255, 0, 0] } else { &[0, 0, 255] });
            }
        }
        let nv = rgb_to_nv12(&rgb, 4, 2);
        assert_eq!(nv.len(), 12);
        assert!(nv[0] > 40 && nv[0] < 70, "red luma {}", nv[0]);
        assert!(nv[4] > 25 && nv[4] < 40, "blue luma {}", nv[4]);
        let white = rgb_to_nv12(&[255; 12], 2, 2);
        assert_eq!(&white[..4], &[235; 4]);
        assert!((white[4] as i32 - 128).abs() <= 1 && (white[5] as i32 - 128).abs() <= 1);
    }
}
