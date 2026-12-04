//! Frames, size and the first and last frame's NV12 of an MP4, read with Media Foundation.
#![cfg(windows)]

use windows::core::HSTRING;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

pub struct Video {
    pub frames: u32,
    pub width: u32,
    pub height: u32,
    /// NV12 of the first and the last frame.
    pub first: Vec<u8>,
    pub last: Vec<u8>,
    /// Sample times of every frame, in 100 ns units.
    pub times: Vec<i64>,
}

impl Video {
    /// RGB at (x, y) of an NV12 frame (BT.709, limited range).
    pub fn rgb(&self, nv12: &[u8], x: usize, y: usize) -> [u8; 3] {
        let (w, h) = (self.width as usize, self.height as usize);
        let luma = nv12[y * w + x] as f64 - 16.0;
        let o = w * h + (y / 2) * w + (x / 2) * 2;
        let (u, v) = (nv12[o] as f64 - 128.0, nv12[o + 1] as f64 - 128.0);
        let c = |f: f64| f.round().clamp(0.0, 255.0) as u8;
        [
            c(1.164 * luma + 1.793 * v),
            c(1.164 * luma - 0.213 * u - 0.533 * v),
            c(1.164 * luma + 2.112 * u),
        ]
    }
}

pub fn read(path: &std::path::Path) -> Video {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        MFStartup(MF_VERSION, MFSTARTUP_FULL).unwrap();
        let reader = MFCreateSourceReaderFromURL(&HSTRING::from(path.as_os_str()), None)
            .expect("the MP4 opens");
        let stream = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
        let want = MFCreateMediaType().unwrap();
        want.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).unwrap();
        want.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12).unwrap();
        reader
            .SetCurrentMediaType(stream, None, &want)
            .expect("decodes to NV12");
        let got = reader.GetCurrentMediaType(stream).unwrap();
        let size = got.GetUINT64(&MF_MT_FRAME_SIZE).unwrap();
        let (width, height) = ((size >> 32) as u32, size as u32);
        let mut frames = 0;
        let mut times = Vec::new();
        let (mut first, mut last) = (Vec::new(), Vec::new());
        loop {
            let mut flags = 0u32;
            let mut ts = 0i64;
            let mut sample: Option<IMFSample> = None;
            reader
                .ReadSample(
                    stream,
                    0,
                    None,
                    Some(&mut flags),
                    Some(&mut ts),
                    Some(&mut sample),
                )
                .unwrap();
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                break;
            }
            let Some(sample) = sample else { continue };
            let buffer = sample.ConvertToContiguousBuffer().unwrap();
            let mut data = std::ptr::null_mut();
            let mut len = 0u32;
            buffer.Lock(&mut data, None, Some(&mut len)).unwrap();
            let bytes = std::slice::from_raw_parts(data, len as usize).to_vec();
            buffer.Unlock().unwrap();
            frames += 1;
            times.push(ts);
            if frames == 1 {
                first = bytes.clone();
            }
            last = bytes;
        }
        let _ = MFShutdown();
        Video {
            frames,
            width,
            height,
            first,
            last,
            times,
        }
    }
}
