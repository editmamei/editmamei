//! macOS MP4: AVAssetWriter with the system H.264 encoder (hardware on Apple silicon), fed BGRA pixel buffers.
//!
//! AVAssetWriter refuses to write where a file already exists, and `record` has already created the output (new, so no
//! one else holds that name). The video is written beside it under a working name and renamed over it once complete;
//! both names are tracked as partial, so a recording that does not finish leaves neither.

use crate::record::{set_partial, FrameSink};
use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2_av_foundation::{
    AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor, AVAssetWriterStatus,
    AVFileTypeMPEG4, AVMediaTypeVideo, AVVideoAverageBitRateKey, AVVideoCodecKey,
    AVVideoCodecTypeH264, AVVideoColorPrimariesKey, AVVideoColorPrimaries_ITU_R_709_2,
    AVVideoColorPropertiesKey, AVVideoCompressionPropertiesKey, AVVideoExpectedSourceFrameRateKey,
    AVVideoHeightKey, AVVideoMaxKeyFrameIntervalKey, AVVideoProfileLevelH264HighAutoLevel,
    AVVideoProfileLevelKey, AVVideoTransferFunctionKey, AVVideoTransferFunction_ITU_R_709_2,
    AVVideoWidthKey, AVVideoYCbCrMatrixKey, AVVideoYCbCrMatrix_ITU_R_709_2,
};
use objc2_core_foundation::{CFRetained, CFString};
use objc2_core_media::CMTime;
use objc2_core_video::{
    kCVPixelBufferHeightKey, kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey,
    kCVPixelFormatType_32BGRA, kCVReturnSuccess, CVPixelBuffer, CVPixelBufferGetBaseAddress,
    CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferPool,
    CVPixelBufferUnlockBaseAddress,
};
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};
use std::fs::File;
use std::path::PathBuf;
use std::ptr::NonNull;
use std::time::{Duration, Instant};

/// How long one frame may wait for the encoder to take it, and how long the file may take to finish.
const FRAME_WAIT: Duration = Duration::from_secs(30);
const FINISH_WAIT: Duration = Duration::from_secs(120);

pub struct MacMp4 {
    writer: Retained<AVAssetWriter>,
    input: Retained<AVAssetWriterInput>,
    adaptor: Retained<AVAssetWriterInputPixelBufferAdaptor>,
    width: usize,
    height: usize,
    fps: i32,
    frames: i64,
    working: PathBuf,
    path: PathBuf,
}

/// `AVFoundation` constants are optional statics; a missing one means the system is too old to record.
pub(crate) fn key(k: Option<&'static NSString>) -> Result<&'static NSString, String> {
    k.ok_or_else(|| "this macOS has no H.264 video writer".to_string())
}

/// A Core Foundation string key, as the Foundation string it is toll-free bridged to.
fn ns(k: &'static CFString) -> &'static NSString {
    // SAFETY: CFString and NSString are toll-free bridged: the same object under either type.
    unsafe { &*(k as *const CFString as *const NSString) }
}

pub(crate) fn dict(
    pairs: &[(&NSString, &AnyObject)],
) -> Retained<NSDictionary<NSString, AnyObject>> {
    let keys: Vec<&NSString> = pairs.iter().map(|(k, _)| *k).collect();
    let values: Vec<&AnyObject> = pairs.iter().map(|(_, v)| *v).collect();
    NSDictionary::from_slices(&keys, &values)
}

pub(crate) fn num(n: i64) -> Retained<NSNumber> {
    NSNumber::new_i64(n)
}

/// The writer's own error, or `what` if it has none.
pub(crate) fn writer_error(writer: &AVAssetWriter, what: &str) -> String {
    // SAFETY: reading a property of a live writer.
    let detail = unsafe { writer.error() }
        .map(|e| e.localizedDescription().to_string())
        .unwrap_or_default();
    if detail.is_empty() {
        format!("the MP4 writer failed ({what})")
    } else {
        format!(
            "the MP4 writer failed ({what}): {}",
            detail.lines().next().unwrap_or("")
        )
    }
}

/// Opens the writer on the encoder's thread. `file` is the output `record` created at `path`.
pub fn open(
    file: File,
    path: PathBuf,
    width: u32,
    height: u32,
    fps: u32,
) -> Result<Box<dyn FrameSink>, String> {
    drop(file);
    if width == 0 || height == 0 || !width.is_multiple_of(2) || !height.is_multiple_of(2) {
        return Err(format!(
            "an MP4 needs an even width and height; the frame is {width}x{height}"
        ));
    }
    let name = path
        .file_name()
        .ok_or("the output has no name")?
        .to_string_lossy()
        .to_string();
    let working = path.with_file_name(format!(".writing-{name}"));
    // A stale working file from a killed helper would stop the writer; it is ours to remove.
    let _ = std::fs::remove_file(&working);
    set_partial(working.clone());
    autoreleasepool(|_| open_writer(working, path, width, height, fps))
        .map(|s| Box::new(s) as Box<dyn FrameSink>)
}

fn open_writer(
    working: PathBuf,
    path: PathBuf,
    width: u32,
    height: u32,
    fps: u32,
) -> Result<MacMp4, String> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&working.to_string_lossy()));
    let bitrate = crate::record::video_bitrate(width, height, fps) as i64;

    // SAFETY: AVFoundation calls with live arguments; the dictionaries hold the value types the keys document.
    unsafe {
        let writer = AVAssetWriter::assetWriterWithURL_fileType_error(&url, key(AVFileTypeMPEG4)?)
            .map_err(|e| {
                format!(
                    "the MP4 writer could not start: {}",
                    e.localizedDescription()
                )
            })?;
        // The index goes at the front, so the file plays while it downloads.
        writer.setShouldOptimizeForNetworkUse(true);

        let (rate, gop, fps_n, w, h) = (
            num(bitrate),
            num(fps as i64 * 2),
            num(fps as i64),
            num(width as i64),
            num(height as i64),
        );
        let compression = dict(&[
            (key(AVVideoAverageBitRateKey)?, &rate),
            (
                key(AVVideoProfileLevelKey)?,
                key(AVVideoProfileLevelH264HighAutoLevel)?,
            ),
            (key(AVVideoMaxKeyFrameIntervalKey)?, &gop),
            (key(AVVideoExpectedSourceFrameRateKey)?, &fps_n),
        ]);
        // The frames are sRGB; tag them BT.709, the standard for HD video, so players do not guess.
        let color = dict(&[
            (
                key(AVVideoColorPrimariesKey)?,
                key(AVVideoColorPrimaries_ITU_R_709_2)?,
            ),
            (
                key(AVVideoTransferFunctionKey)?,
                key(AVVideoTransferFunction_ITU_R_709_2)?,
            ),
            (
                key(AVVideoYCbCrMatrixKey)?,
                key(AVVideoYCbCrMatrix_ITU_R_709_2)?,
            ),
        ]);
        let settings = dict(&[
            (key(AVVideoCodecKey)?, key(AVVideoCodecTypeH264)?),
            (key(AVVideoWidthKey)?, &w),
            (key(AVVideoHeightKey)?, &h),
            (key(AVVideoCompressionPropertiesKey)?, &compression),
            (key(AVVideoColorPropertiesKey)?, &color),
        ]);
        let input = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(
            key(AVMediaTypeVideo)?,
            Some(&settings),
        );
        input.setExpectsMediaDataInRealTime(false);
        if !writer.canAddInput(&input) {
            return Err(writer_error(&writer, "video settings"));
        }
        writer.addInput(&input);

        let bgra = num(kCVPixelFormatType_32BGRA as i64);
        let attrs = dict(&[
            (ns(kCVPixelBufferPixelFormatTypeKey), &bgra),
            (ns(kCVPixelBufferWidthKey), &w),
            (ns(kCVPixelBufferHeightKey), &h),
        ]);
        let adaptor = AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(
            &input,
            Some(&attrs),
        );
        if !writer.startWriting() {
            return Err(writer_error(&writer, "start"));
        }
        writer.startSessionAtSourceTime(CMTime::new(0, fps as i32));
        Ok(MacMp4 {
            writer,
            input,
            adaptor,
            width: width as usize,
            height: height as usize,
            fps: fps as i32,
            frames: 0,
            working,
            path,
        })
    }
}

impl MacMp4 {
    fn wait_ready(&self) -> Result<(), String> {
        let since = Instant::now();
        // SAFETY: reading properties of the live writer and input.
        while !unsafe { self.input.isReadyForMoreMediaData() } {
            if unsafe { self.writer.status() } == AVAssetWriterStatus::Failed {
                return Err(writer_error(&self.writer, "a frame"));
            }
            if since.elapsed() > FRAME_WAIT {
                return Err("the MP4 encoder stopped taking frames".into());
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        Ok(())
    }

    fn append(&mut self, index: u64, rgb: &[u8]) -> Result<(), String> {
        if rgb.len() != self.width * self.height * 3 {
            return Err("a frame has the wrong size".into());
        }
        self.wait_ready()?;
        // SAFETY: the pool belongs to the live adaptor; the buffer it returns is ours (create rule) and is locked while its
        // memory is written, inside the bounds CoreVideo reports for it.
        unsafe {
            let pool = self
                .adaptor
                .pixelBufferPool()
                .ok_or_else(|| writer_error(&self.writer, "no frame buffers"))?;
            let mut raw: *mut CVPixelBuffer = std::ptr::null_mut();
            let r = CVPixelBufferPool::create_pixel_buffer(None, &pool, NonNull::from(&mut raw));
            let raw = NonNull::new(raw)
                .filter(|_| r == kCVReturnSuccess)
                .ok_or("no frame buffer was free")?;
            let buffer: CFRetained<CVPixelBuffer> = CFRetained::from_raw(raw);
            if CVPixelBufferGetWidth(&buffer) != self.width
                || CVPixelBufferGetHeight(&buffer) != self.height
            {
                return Err("the frame buffer has the wrong size".into());
            }
            if CVPixelBufferLockBaseAddress(&buffer, CVPixelBufferLockFlags(0)) != kCVReturnSuccess
            {
                return Err("the frame buffer could not be written".into());
            }
            let base = CVPixelBufferGetBaseAddress(&buffer) as *mut u8;
            let stride = CVPixelBufferGetBytesPerRow(&buffer);
            if base.is_null() || stride < self.width * 4 {
                CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags(0));
                return Err("the frame buffer could not be written".into());
            }
            for (y, src) in rgb.chunks_exact(self.width * 3).enumerate() {
                let row = std::slice::from_raw_parts_mut(base.add(y * stride), self.width * 4);
                for (d, s) in row
                    .as_chunks_mut::<4>()
                    .0
                    .iter_mut()
                    .zip(src.as_chunks::<3>().0)
                {
                    d.copy_from_slice(&[s[2], s[1], s[0], 255]);
                }
            }
            CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags(0));
            let at = CMTime::new(index as i64, self.fps);
            if !self
                .adaptor
                .appendPixelBuffer_withPresentationTime(&buffer, at)
            {
                return Err(writer_error(&self.writer, "a frame"));
            }
        }
        self.frames = self.frames.max(index as i64 + 1);
        Ok(())
    }

    fn close(self) -> Result<(), String> {
        // SAFETY: finishing a live writer; the completion block only signals a channel.
        unsafe {
            self.input.markAsFinished();
            // The last frame lasts one frame, like every other.
            self.writer
                .endSessionAtSourceTime(CMTime::new(self.frames, self.fps));
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let block = RcBlock::new(move || {
                let _ = tx.send(());
            });
            self.writer.finishWritingWithCompletionHandler(&block);
            rx.recv_timeout(FINISH_WAIT)
                .map_err(|_| "the MP4 did not finish in time".to_string())?;
            if self.writer.status() != AVAssetWriterStatus::Completed {
                return Err(writer_error(&self.writer, "finish"));
            }
        }
        std::fs::rename(&self.working, &self.path)
            .map_err(|e| format!("the finished MP4 could not be moved into place: {e}"))
    }
}

impl FrameSink for MacMp4 {
    fn push(&mut self, index: u64, rgb: &[u8]) -> Result<(), String> {
        autoreleasepool(|_| self.append(index, rgb))
    }

    fn finish(self: Box<Self>) -> Result<(), String> {
        autoreleasepool(|_| (*self).close())
    }
}
