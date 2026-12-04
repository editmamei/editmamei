//! Windows `join`: a Media Foundation source reader hands over each part's H.264 samples as stored, and a sink writer
//! in pass-through (input type equal to the stream type, so no encoder is created) writes them into one MP4. Sample
//! times are rebuilt from the frame position so they continue across parts exactly as one `record` would have written them.

use crate::encode_win::{FileStream, MfGuard};
use crate::record::{create_new_in, set_partial};
use std::fs::File;
use std::sync::Mutex;
use windows::core::GUID;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::IStream;

/// What must agree between the parts.
#[derive(PartialEq, Eq, Debug)]
struct Config {
    size: u64,
    rate: u64,
    subtype: GUID,
    /// The H.264 parameter sets (SPS/PPS) the writer stored.
    header: Vec<u8>,
}

struct Part {
    reader: IMFSourceReader,
    ty: IMFMediaType,
    config: Config,
}

fn err(what: &str) -> impl Fn(windows::core::Error) -> String + '_ {
    move |e| format!("the MP4 join failed ({what}): {e}")
}

const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
const ALL: u32 = MF_SOURCE_READER_ALL_STREAMS.0 as u32;

fn open_part(dir: &std::path::Path, name: &str) -> Result<Part, String> {
    let path = dir.join(name);
    let mut o = std::fs::OpenOptions::new();
    o.read(true);
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: a link is never followed (and so cannot be read).
        o.custom_flags(0x0020_0000);
    }
    let file: File = o
        .open(&path)
        .map_err(|e| format!("the part {name} could not be opened: {e}"))?;
    if !file.metadata().map(|m| m.is_file()).unwrap_or(false) {
        return Err(format!("the part {name} is not a file"));
    }
    unsafe {
        let stream: IStream = FileStream {
            file: Mutex::new(file),
        }
        .into();
        let bytes = MFCreateMFByteStreamOnStream(&stream).map_err(err("byte stream"))?;
        let reader = MFCreateSourceReaderFromByteStream(&bytes, None)
            .map_err(|_| format!("the part {name} is not a readable MP4"))?;
        reader
            .SetStreamSelection(ALL, false)
            .map_err(err("stream selection"))?;
        reader
            .SetStreamSelection(VIDEO, true)
            .map_err(|_| format!("the part {name} has no video"))?;
        let ty = reader
            .GetNativeMediaType(VIDEO, 0)
            .map_err(|_| format!("the part {name} has no video"))?;
        let subtype = ty.GetGUID(&MF_MT_SUBTYPE).map_err(err("media type"))?;
        if subtype != MFVideoFormat_H264 {
            return Err(format!("the part {name} is not H.264"));
        }
        let size = ty.GetUINT64(&MF_MT_FRAME_SIZE).map_err(err("media type"))?;
        let rate = ty.GetUINT64(&MF_MT_FRAME_RATE).map_err(err("media type"))?;
        if (rate >> 32) == 0 || rate as u32 == 0 {
            return Err(format!("the part {name} has no frame rate"));
        }
        let header = match ty.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER) {
            Ok(n) => {
                let mut buf = vec![0u8; n as usize];
                ty.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut buf, None)
                    .map_err(err("media type"))?;
                buf
            }
            Err(_) => Vec::new(),
        };
        Ok(Part {
            reader,
            ty,
            config: Config {
                size,
                rate,
                subtype,
                header,
            },
        })
    }
}

/// Joins `parts` into the new file `out` (both plain names in the working directory). Answers (frames, bytes).
pub fn join(parts: &[String], out: &str) -> Result<(u64, u64), String> {
    let _guard = MfGuard::start()?;
    join_inner(parts, out)
}

fn join_inner(parts: &[String], out: &str) -> Result<(u64, u64), String> {
    let dir = std::env::current_dir().map_err(|e| e.to_string())?;
    // Every part is opened and compared before the output exists, so a mismatch leaves nothing behind.
    let mut opened = Vec::new();
    for name in parts {
        opened.push((name, open_part(&dir, name)?));
    }
    let (first_name, first) = &opened[0];
    for (name, p) in &opened[1..] {
        let (a, b) = (&first.config, &p.config);
        if a.size != b.size {
            return Err(format!(
                "the parts differ in size: {first_name} is {}x{}, {name} is {}x{}",
                a.size >> 32,
                a.size as u32,
                b.size >> 32,
                b.size as u32
            ));
        }
        if a.rate != b.rate {
            return Err(format!(
                "the parts differ in frame rate ({first_name}, {name})"
            ));
        }
        if a.header != b.header {
            return Err(format!(
                "the parts differ in codec settings ({first_name}, {name})"
            ));
        }
    }
    let (num, den) = (
        (first.config.rate >> 32) as u128,
        first.config.rate as u32 as u128,
    );
    let at = |frame: u128| (frame * 10_000_000 * den / num) as i64;

    let (file, path) = create_new_in(&dir, out)
        .map_err(|e| format!("the output file could not be created: {e}"))?;
    set_partial(path.clone());
    unsafe {
        let stream: IStream = FileStream {
            file: Mutex::new(file),
        }
        .into();
        let bytes = MFCreateMFByteStreamOnStream(&stream).map_err(err("byte stream"))?;
        let mut attrs: Option<IMFAttributes> = None;
        MFCreateAttributes(&mut attrs, 2).map_err(err("attributes"))?;
        let attrs = attrs.ok_or("the MP4 join failed (attributes)")?;
        attrs
            .SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4)
            .map_err(err("attributes"))?;
        attrs
            .SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)
            .map_err(err("attributes"))?;
        let writer = MFCreateSinkWriterFromURL(windows::core::PCWSTR::null(), &bytes, &attrs)
            .map_err(err("sink writer"))?;
        // The same type in and out: the writer stores the samples as they are.
        let index = writer.AddStream(&first.ty).map_err(err("add stream"))?;
        writer
            .SetInputMediaType(index, &first.ty, None)
            .map_err(err("input type"))?;
        writer.BeginWriting().map_err(err("begin"))?;

        let mut written: u128 = 0;
        for (name, p) in &opened {
            let mut count: u128 = 0;
            loop {
                let mut flags = 0u32;
                let mut ts = 0i64;
                let mut sample: Option<IMFSample> = None;
                p.reader
                    .ReadSample(
                        VIDEO,
                        0,
                        None,
                        Some(&mut flags),
                        Some(&mut ts),
                        Some(&mut sample),
                    )
                    .map_err(|e| format!("the part {name} could not be read: {e}"))?;
                if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
                    return Err(format!("the part {name} could not be read"));
                }
                if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                    break;
                }
                let Some(sample) = sample else { continue };
                // The frame's place in this part (rounded, so a rounded time still lands on its frame).
                let local = ((ts.max(0) as u128) * num + den * 5_000_000) / (den * 10_000_000);
                let frame = written + local;
                sample.SetSampleTime(at(frame)).map_err(err("sample"))?;
                sample
                    .SetSampleDuration(at(frame + 1) - at(frame))
                    .map_err(err("sample"))?;
                writer.WriteSample(index, &sample).map_err(err("write"))?;
                count += 1;
            }
            if count == 0 {
                return Err(format!("the part {name} holds no frames"));
            }
            written += count;
        }
        writer
            .Finalize()
            .map_err(|e| format!("the MP4 join failed (finalize): {e}"))?;
        drop(writer);
        drop(bytes);
        drop(stream);
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Ok((written as u64, size))
    }
}
