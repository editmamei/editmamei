//! Windows `decode`: a Media Foundation source reader decodes the file's first audio stream to 16-bit PCM at 44.1 kHz
//! stereo (the reader converts), or where it cannot, at the file's own rate and channels (32-bit float converted here),
//! and the samples are written as a WAV. The file is read through a handle we opened, never by path, and a link is never
//! followed.

use crate::audio::{check_format, DecodeReq, Decoded, WavWriter, TRACK_CHANNELS, TRACK_RATE};
use crate::encode_win::{FileStream, MfGuard};
use crate::record::{create_new_in, set_partial};
use std::fs::File;
use std::path::Path;
use std::sync::Mutex;
use windows::core::{Interface, GUID, HSTRING};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::IStream;

const AUDIO: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
const ALL: u32 = MF_SOURCE_READER_ALL_STREAMS.0 as u32;

fn err(what: &str) -> impl Fn(windows::core::Error) -> String + '_ {
    move |e| format!("the sound could not be decoded ({what}): {e}")
}

/// Opens `name` in `dir` for reading: a plain file, never through a link.
pub(crate) fn open_plain(dir: &Path, name: &str) -> Result<File, String> {
    let mut o = std::fs::OpenOptions::new();
    o.read(true);
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: a link is never followed (and so cannot be read).
        o.custom_flags(0x0020_0000);
    }
    let file = o
        .open(dir.join(name))
        .map_err(|e| format!("{name} could not be opened: {e}"))?;
    if !file.metadata().map(|m| m.is_file()).unwrap_or(false) {
        return Err(format!("{name} is not a file"));
    }
    Ok(file)
}

/// The content type Media Foundation's resolver is told, from the name's extension.
fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        _ => "audio/wav",
    }
}

fn pcm_type(subtype: &GUID, bits: u32, rate: u32, channels: u32) -> Result<IMFMediaType, String> {
    unsafe {
        let t = MFCreateMediaType().map_err(err("media type"))?;
        let block = channels * bits / 8;
        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
            .map_err(err("media type"))?;
        t.SetGUID(&MF_MT_SUBTYPE, subtype)
            .map_err(err("media type"))?;
        t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, bits)
            .map_err(err("media type"))?;
        t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, rate)
            .map_err(err("media type"))?;
        t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, channels)
            .map_err(err("media type"))?;
        t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, block)
            .map_err(err("media type"))?;
        t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate * block)
            .map_err(err("media type"))?;
        t.SetUINT32(&MF_MT_ALL_SAMPLES_INDEPENDENT, 1)
            .map_err(err("media type"))?;
        Ok(t)
    }
}

/// A source reader over `file`, with only its first audio stream selected.
fn reader_for(file: File, name: &str) -> Result<IMFSourceReader, String> {
    unsafe {
        let stream: IStream = FileStream {
            file: Mutex::new(file),
        }
        .into();
        let bytes = MFCreateMFByteStreamOnStream(&stream).map_err(err("byte stream"))?;
        if let Ok(attrs) = bytes.cast::<IMFAttributes>() {
            let _ = attrs.SetString(
                &MF_BYTESTREAM_CONTENT_TYPE,
                &HSTRING::from(content_type(name)),
            );
        }
        let reader = MFCreateSourceReaderFromByteStream(&bytes, None)
            .map_err(|_| format!("{name} is not a sound file this system can read"))?;
        reader
            .SetStreamSelection(ALL, false)
            .map_err(err("stream selection"))?;
        reader
            .SetStreamSelection(AUDIO, true)
            .map_err(|_| format!("{name} has no sound"))?;
        Ok(reader)
    }
}

/// Decodes `req.input` into the new WAV `req.out` (both in the working directory).
pub fn decode(req: &DecodeReq) -> Result<Decoded, String> {
    let _guard = MfGuard::start()?;
    let dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let file = open_plain(&dir, &req.input)?;
    let reader = reader_for(file, &req.input)?;
    unsafe {
        let native = reader
            .GetNativeMediaType(AUDIO, 0)
            .map_err(|_| format!("{} has no sound", req.input))?;
        let rate = native
            .GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND)
            .map_err(|_| format!("{} has no sample rate", req.input))?;
        let channels = native
            .GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS)
            .map_err(|_| format!("{} has no channel count", req.input))?;
        let channels = u16::try_from(channels).unwrap_or(0);
        check_format(rate, channels)?;
        // The track's own format (44.1 kHz stereo 16-bit, converted by the reader) where the system can, so every file
        // decodes to the same, bounded size; otherwise the file's own rate and channels, as 16-bit or 32-bit float.
        let wanted = [
            (MFAudioFormat_PCM, 16, TRACK_RATE, TRACK_CHANNELS, false),
            (MFAudioFormat_PCM, 16, rate, channels, false),
            (MFAudioFormat_Float, 32, rate, channels, true),
        ];
        let mut chosen = None;
        for (subtype, bits, r, c, float) in wanted {
            if reader
                .SetCurrentMediaType(AUDIO, None, &pcm_type(&subtype, bits, r, c as u32)?)
                .is_ok()
            {
                chosen = Some((r, c, float));
                break;
            }
        }
        let (rate, channels, float) =
            chosen.ok_or_else(|| format!("{} could not be decoded on this system", req.input))?;
        // What the reader actually hands over.
        let cur = reader
            .GetCurrentMediaType(AUDIO)
            .map_err(err("media type"))?;
        let got_rate = cur.GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND).unwrap_or(0);
        let got_channels = cur.GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS).unwrap_or(0);
        if got_rate != rate || got_channels != channels as u32 {
            return Err(format!("{} could not be decoded on this system", req.input));
        }

        let (out, path) = create_new_in(&dir, &req.out)
            .map_err(|e| format!("the output file could not be created: {e}"))?;
        set_partial(path);
        let mut wav = WavWriter::new(out, rate, channels, req.seconds)?;
        let mut pcm16: Vec<u8> = Vec::new();
        loop {
            let mut flags = 0u32;
            let mut sample: Option<IMFSample> = None;
            reader
                .ReadSample(AUDIO, 0, None, Some(&mut flags), None, Some(&mut sample))
                .map_err(|_| format!("{} could not be decoded", req.input))?;
            if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
                return Err(format!("{} could not be decoded", req.input));
            }
            if flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 as u32 != 0 {
                return Err(format!("{} changes format part way through", req.input));
            }
            if let Some(sample) = sample {
                let buffer = sample.ConvertToContiguousBuffer().map_err(err("buffer"))?;
                let mut data: *mut u8 = std::ptr::null_mut();
                let mut len = 0u32;
                buffer
                    .Lock(&mut data, None, Some(&mut len))
                    .map_err(err("buffer"))?;
                let bytes = if data.is_null() {
                    &[][..]
                } else {
                    std::slice::from_raw_parts(data, len as usize)
                };
                let more = if float {
                    pcm16.clear();
                    for f in bytes.as_chunks::<4>().0 {
                        let v = f32::from_le_bytes(*f);
                        let v = if v.is_finite() {
                            v.clamp(-1.0, 1.0)
                        } else {
                            0.0
                        };
                        pcm16.extend_from_slice(&((v * 32767.0).round() as i16).to_le_bytes());
                    }
                    wav.push(&pcm16)
                } else {
                    wav.push(bytes)
                };
                let _ = buffer.Unlock();
                if !more? {
                    break;
                }
            }
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                break;
            }
        }
        drop(reader);
        wav.finish()
    }
}
