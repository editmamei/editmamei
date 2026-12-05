//! macOS `join` and `decode` through AVFoundation.
//!
//! `join` copies one recorded part's H.264 samples as stored (an AVAssetReader output with no settings, into a writer input
//! with no settings and the track's format as its hint) and, with a sound track, has the writer encode the WAV's PCM to AAC.
//! The sound is cut where the video ends. Joining several parts is not done on the Mac yet: a Mac video is recorded whole.
//!
//! `decode` reads the file's first audio track as 16-bit stereo PCM at 44.1 kHz (the reader converts) and writes a WAV.
//!
//! AVFoundation opens files by path, so each input is checked first to be a plain file in the working directory (never a
//! link). The output is written beside its final name and renamed over it once complete, like `record`'s.

use crate::audio::{
    read_track, DecodeReq, Decoded, WavWriter, TRACK_BITRATE, TRACK_CHANNELS, TRACK_RATE,
};
use crate::encode_mac::{dict, key, num, writer_error};
use crate::record::{create_new_in, set_partial};
use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2_av_foundation::{
    AVAsset, AVAssetReader, AVAssetReaderStatus, AVAssetReaderTrackOutput, AVAssetTrack,
    AVAssetWriter, AVAssetWriterInput, AVAssetWriterStatus, AVFileTypeMPEG4, AVMediaType,
    AVMediaTypeAudio, AVMediaTypeVideo, AVURLAsset,
};
use objc2_core_media::{CMFormatDescription, CMSampleBuffer, CMTime, CMTimeFlags, CMTimeRange};
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::time::{Duration, Instant};

/// How long the reader and writer may go without progress, and how long the file may take to finish.
const STALL_WAIT: Duration = Duration::from_secs(30);
const FINISH_WAIT: Duration = Duration::from_secs(120);

/// Core Audio format ids: 'lpcm' and 'aac '.
const FORMAT_LPCM: i64 = 0x6C70_636D;
const FORMAT_AAC: i64 = 0x6161_6320;

/// The audio settings keys. They live in AVFAudio, whose string constants hold their own names.
fn k(name: &str) -> Retained<NSString> {
    NSString::from_str(name)
}

/// CMTIME_IS_NUMERIC: valid, and neither infinite nor indefinite.
fn numeric(t: CMTime) -> bool {
    t.flags.0 & (CMTimeFlags::Valid.0 | CMTimeFlags::ImpliedValueFlagsMask.0)
        == CMTimeFlags::Valid.0
}

/// A plain file named `name` in `dir`: refuses links, folders and anything missing.
fn plain_file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let path = dir.join(name);
    match std::fs::symlink_metadata(&path) {
        Ok(m) if m.file_type().is_file() => Ok(path),
        Ok(_) => Err(format!("{name} is not a file")),
        Err(e) => Err(format!("{name} could not be opened: {e}")),
    }
}

fn url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

fn asset(path: &Path) -> Retained<AVURLAsset> {
    // SAFETY: a file URL and no options.
    unsafe { AVURLAsset::URLAssetWithURL_options(&url(path), None) }
}

#[allow(deprecated)]
fn first_track(
    asset: &AVAsset,
    kind: Option<&'static AVMediaType>,
) -> Result<Option<Retained<AVAssetTrack>>, String> {
    let kind = key(kind)?;
    // SAFETY: the synchronous track list of a local file asset.
    Ok(unsafe { asset.tracksWithMediaType(kind) }.firstObject())
}

/// 16-bit interleaved little-endian PCM at the track's rate, stereo.
fn pcm_settings() -> Retained<NSDictionary<NSString, AnyObject>> {
    let (format, rate, channels, bits) = (
        num(FORMAT_LPCM),
        num(TRACK_RATE as i64),
        num(TRACK_CHANNELS as i64),
        num(16),
    );
    let no = NSNumber::new_bool(false);
    let (kf, kr, kc, kb, kfl, kbe, kni) = (
        k("AVFormatIDKey"),
        k("AVSampleRateKey"),
        k("AVNumberOfChannelsKey"),
        k("AVLinearPCMBitDepthKey"),
        k("AVLinearPCMIsFloatKey"),
        k("AVLinearPCMIsBigEndianKey"),
        k("AVLinearPCMIsNonInterleaved"),
    );
    dict(&[
        (&kf, &format),
        (&kr, &rate),
        (&kc, &channels),
        (&kb, &bits),
        (&kfl, &no),
        (&kbe, &no),
        (&kni, &no),
    ])
}

fn reader_error(reader: &AVAssetReader, what: &str) -> String {
    // SAFETY: reading a property of a live reader.
    let detail = unsafe { reader.error() }
        .map(|e| e.localizedDescription().to_string())
        .unwrap_or_default();
    match detail.lines().next() {
        Some(d) if !d.is_empty() => format!("{what} could not be read: {d}"),
        _ => format!("{what} could not be read"),
    }
}

/// A started reader over one track.
fn read(
    asset: &AVAsset,
    track: &AVAssetTrack,
    settings: Option<&NSDictionary<NSString, AnyObject>>,
    range: Option<CMTimeRange>,
    what: &str,
) -> Result<(Retained<AVAssetReader>, Retained<AVAssetReaderTrackOutput>), String> {
    // SAFETY: AVFoundation calls with live arguments; the settings hold the value types the keys document.
    unsafe {
        let reader = AVAssetReader::assetReaderWithAsset_error(asset)
            .map_err(|e| format!("{what} could not be read: {}", e.localizedDescription()))?;
        let output = AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(
            track, settings,
        );
        output.setAlwaysCopiesSampleData(false);
        if !reader.canAddOutput(&output) {
            return Err(format!("{what} could not be read on this system"));
        }
        reader.addOutput(&output);
        if let Some(range) = range {
            reader.setTimeRange(range);
        }
        if !reader.startReading() {
            return Err(reader_error(&reader, what));
        }
        Ok((reader, output))
    }
}

/// The bytes of a sample buffer's data.
fn bytes_of(sample: &CMSampleBuffer) -> Result<Vec<u8>, String> {
    // SAFETY: the block buffer belongs to the live sample; the copy is bounded by the length it reports.
    unsafe {
        let Some(block) = sample.data_buffer() else {
            return Ok(Vec::new());
        };
        let len = block.data_length();
        let mut out = vec![0u8; len];
        if len > 0 {
            let dest = NonNull::new(out.as_mut_ptr().cast()).ok_or("no memory")?;
            if block.copy_data_bytes(0, len, dest) != 0 {
                return Err("the sound could not be read".into());
            }
        }
        Ok(out)
    }
}

/// Decodes `req.input` into the new WAV `req.out` (both in the working directory).
pub fn decode(req: &DecodeReq) -> Result<Decoded, String> {
    caught(|| autoreleasepool(|_| decode_inner(req)))
}

fn decode_inner(req: &DecodeReq) -> Result<Decoded, String> {
    let dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let input = plain_file(&dir, &req.input)?;
    let source = asset(&input);
    let track = first_track(&source, unsafe { AVMediaTypeAudio })?
        .ok_or_else(|| format!("{} has no sound this system can read", req.input))?;
    let settings = pcm_settings();
    let (reader, output) = read(&source, &track, Some(&settings), None, &req.input)?;
    let (file, path) = create_new_in(&dir, &req.out)
        .map_err(|e| format!("the output file could not be created: {e}"))?;
    set_partial(path);
    let mut wav = WavWriter::new(file, TRACK_RATE, TRACK_CHANNELS, req.seconds)?;
    loop {
        let more = autoreleasepool(|_| -> Result<bool, String> {
            // SAFETY: reading from a started reader's output.
            match unsafe { output.copyNextSampleBuffer() } {
                Some(sample) => wav.push(&bytes_of(&sample)?),
                None => Ok(false),
            }
        })?;
        if !more {
            break;
        }
    }
    // SAFETY: reading and stopping a live reader.
    unsafe {
        if reader.status() == AVAssetReaderStatus::Failed {
            return Err(reader_error(&reader, &req.input));
        }
        reader.cancelReading();
    }
    wav.finish()
}

/// Runs `work`, turning an Objective-C exception thrown inside AVFoundation into an error (it would otherwise abort the
/// helper). The partial output is then deleted like after any other error.
fn caught<T>(work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    #[allow(unused_unsafe)]
    // SAFETY: the closure owns or borrows only Rust values and live Objective-C objects; after an exception it is not
    // run again and its partial output is discarded by the caller.
    let res = unsafe { objc2::exception::catch(std::panic::AssertUnwindSafe(work)) };
    match res {
        Ok(r) => r,
        Err(e) => Err(format!(
            "the system's media framework refused it ({})",
            e.map(|e| format!("{e:?}"))
                .unwrap_or_else(|| "no reason given".into())
                .chars()
                .take(300)
                .collect::<String>()
        )),
    }
}

/// Joins `parts` (one, on the Mac) into the new file `out`, with `audio` as its sound track when given. Answers
/// (frames, bytes).
pub fn join(parts: &[String], out: &str, audio: Option<&str>) -> Result<(u64, u64), String> {
    if parts.len() != 1 {
        return Err("joining several parts is not available on macOS yet".into());
    }
    caught(|| autoreleasepool(|_| join_inner(&parts[0], out, audio)))
}

fn join_inner(part: &str, out: &str, audio: Option<&str>) -> Result<(u64, u64), String> {
    let dir = std::env::current_dir().map_err(|e| e.to_string())?;
    // Every input is found and checked before the output exists, so a refusal leaves nothing behind.
    let part_path = plain_file(&dir, part)?;
    let video_asset = asset(&part_path);
    let video_track = first_track(&video_asset, unsafe { AVMediaTypeVideo })?
        .ok_or_else(|| format!("the part {part} has no video"))?;
    // SAFETY: the format list of a live track; each entry is a CMFormatDescription.
    let hint: Option<Retained<AnyObject>> =
        unsafe { video_track.formatDescriptions() }.firstObject();
    let hint = hint.ok_or_else(|| format!("the part {part} has no video"))?;
    let hint: &CMFormatDescription =
        unsafe { &*(Retained::as_ptr(&hint) as *const CMFormatDescription) };
    let sound = match audio {
        Some(name) => {
            let path = plain_file(&dir, name)?;
            let mut f = std::fs::File::open(&path)
                .map_err(|e| format!("{name} could not be opened: {e}"))?;
            read_track(&mut f)?;
            let a = asset(&path);
            let t = first_track(&a, unsafe { AVMediaTypeAudio })?
                .ok_or_else(|| "the sound track could not be read".to_string())?;
            Some((a, t))
        }
        None => None,
    };

    // Where the video ends: the track's own time range. Passed-through H.264 samples often carry no duration, so the
    // samples' times are only the fallback.
    // SAFETY: a property of a live track.
    let range = unsafe { video_track.timeRange() };
    let track_end = Some(unsafe { range.start.add(range.duration) }).filter(|e| numeric(*e));

    let (video_reader, video_out) = read(
        &video_asset,
        &video_track,
        None,
        None,
        &format!("the part {part}"),
    )?;
    let settings = pcm_settings();
    // The reader cuts the sound at the video's end, to the sample.
    // SAFETY: a range of two numeric times.
    let cut = track_end.map(|end| unsafe { CMTimeRange::new(CMTime::new(0, 1), end) });
    let audio_read = match &sound {
        Some((a, t)) => Some(read(a, t, Some(&settings), cut, "the sound track")?),
        None => None,
    };

    let (file, path) = create_new_in(&dir, out)
        .map_err(|e| format!("the output file could not be created: {e}"))?;
    drop(file);
    set_partial(path.clone());
    let working = dir.join(format!(".writing-{out}"));
    let _ = std::fs::remove_file(&working);
    set_partial(working.clone());

    // SAFETY: AVFoundation calls with live arguments; the dictionaries hold the value types the keys document.
    let frames = unsafe {
        let writer =
            AVAssetWriter::assetWriterWithURL_fileType_error(&url(&working), key(AVFileTypeMPEG4)?)
                .map_err(|e| {
                    format!(
                        "the MP4 writer could not start: {}",
                        e.localizedDescription()
                    )
                })?;
        writer.setShouldOptimizeForNetworkUse(true);
        let video_in =
            AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings_sourceFormatHint(
                key(AVMediaTypeVideo)?,
                None,
                Some(hint),
            );
        video_in.setExpectsMediaDataInRealTime(false);
        if !writer.canAddInput(&video_in) {
            return Err(writer_error(&writer, "video"));
        }
        writer.addInput(&video_in);
        let audio_in = match &audio_read {
            Some(_) => {
                let (format, rate, channels, bitrate) = (
                    num(FORMAT_AAC),
                    num(TRACK_RATE as i64),
                    num(TRACK_CHANNELS as i64),
                    num(TRACK_BITRATE as i64),
                );
                let (kf, kr, kc, kb) = (
                    k("AVFormatIDKey"),
                    k("AVSampleRateKey"),
                    k("AVNumberOfChannelsKey"),
                    k("AVEncoderBitRateKey"),
                );
                let aac = dict(&[
                    (&kf, &format),
                    (&kr, &rate),
                    (&kc, &channels),
                    (&kb, &bitrate),
                ]);
                let input = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(
                    key(AVMediaTypeAudio)?,
                    Some(&aac),
                );
                input.setExpectsMediaDataInRealTime(false);
                if !writer.canAddInput(&input) {
                    return Err("this system has no AAC sound encoder".into());
                }
                writer.addInput(&input);
                Some(input)
            }
            None => None,
        };
        if !writer.startWriting() {
            return Err(writer_error(&writer, "start"));
        }
        writer.startSessionAtSourceTime(CMTime::new(0, 1));

        let mut video_done = false;
        let mut audio_done = audio_in.is_none();
        let mut frames: u64 = 0;
        let mut video_end: Option<CMTime> = None;
        let mut since = Instant::now();
        while !(video_done && audio_done) {
            let mut progressed = false;
            if !video_done && video_in.isReadyForMoreMediaData() {
                progressed = true;
                let step = autoreleasepool(|_| -> Result<bool, String> {
                    match video_out.copyNextSampleBuffer() {
                        Some(sample) => {
                            let pts = sample.presentation_time_stamp();
                            let duration = sample.duration();
                            let end = if numeric(duration) {
                                pts.add(duration)
                            } else {
                                pts
                            };
                            if numeric(end) && video_end.is_none_or(|e| end.compare(e) > 0) {
                                video_end = Some(end);
                            }
                            if !video_in.appendSampleBuffer(&sample) {
                                return Err(writer_error(&writer, "a frame"));
                            }
                            frames += sample.num_samples().max(0) as u64;
                            Ok(true)
                        }
                        None => Ok(false),
                    }
                })?;
                if !step {
                    if video_reader.status() == AVAssetReaderStatus::Failed {
                        return Err(reader_error(&video_reader, &format!("the part {part}")));
                    }
                    video_in.markAsFinished();
                    video_done = true;
                }
            }
            if let (false, Some(input), Some((reader, output))) =
                (audio_done, &audio_in, &audio_read)
            {
                if input.isReadyForMoreMediaData() {
                    progressed = true;
                    let step = autoreleasepool(|_| -> Result<bool, String> {
                        match output.copyNextSampleBuffer() {
                            Some(sample) => {
                                // Past the video's end once the video is all in: the rest is cut.
                                let past = video_done
                                    && track_end.or(video_end).is_some_and(|e| {
                                        sample.presentation_time_stamp().compare(e) >= 0
                                    });
                                if past {
                                    return Ok(false);
                                }
                                if !input.appendSampleBuffer(&sample) {
                                    return Err(writer_error(&writer, "the sound"));
                                }
                                Ok(true)
                            }
                            None => Ok(false),
                        }
                    })?;
                    if !step {
                        if reader.status() == AVAssetReaderStatus::Failed {
                            return Err(reader_error(reader, "the sound track"));
                        }
                        reader.cancelReading();
                        input.markAsFinished();
                        audio_done = true;
                    }
                }
            }
            if writer.status() == AVAssetWriterStatus::Failed {
                return Err(writer_error(&writer, "writing"));
            }
            if progressed {
                since = Instant::now();
            } else {
                if since.elapsed() > STALL_WAIT {
                    return Err("the MP4 writer stopped taking samples".into());
                }
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        let end = track_end
            .or(video_end)
            .ok_or_else(|| format!("the part {part} holds no frames"))?;
        writer.endSessionAtSourceTime(end);
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let block = RcBlock::new(move || {
            let _ = tx.send(());
        });
        writer.finishWritingWithCompletionHandler(&block);
        rx.recv_timeout(FINISH_WAIT)
            .map_err(|_| "the MP4 did not finish in time".to_string())?;
        if writer.status() != AVAssetWriterStatus::Completed {
            return Err(writer_error(&writer, "finish"));
        }
        if frames == 0 {
            return Err(format!("the part {part} holds no frames"));
        }
        frames
    };
    std::fs::rename(&working, &path)
        .map_err(|e| format!("the finished MP4 could not be moved into place: {e}"))?;
    let bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok((frames, bytes))
}
