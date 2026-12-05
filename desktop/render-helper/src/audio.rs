//! Sound for video: the `decode` op turns an audio file into 16-bit PCM WAV with the system's own decoder, and `join` can add
//! a WAV as the video's AAC sound track. Both need no open page. Names follow `record`'s rule (plain names in the working
//! directory, the output created new), and a failed command deletes its partial file.
//!
//! The WAV this module writes, and the only one `join` takes, is the canonical 44-byte header followed by interleaved 16-bit
//! little-endian samples.

#![cfg_attr(
    not(any(windows, target_os = "macos", target_os = "linux")),
    allow(dead_code)
)]

use crate::record::valid_plain_name;
use serde_json::Value;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};

/// What `decode` reads.
pub const DECODE_EXTENSIONS: [&str; 5] = ["wav", "mp3", "m4a", "aac", "flac"];
/// `decode` stops after this many seconds of sound.
pub const MAX_DECODE_SECONDS: f64 = 600.0;
pub const MIN_RATE: u32 = 8_000;
pub const MAX_RATE: u32 = 192_000;
pub const MAX_CHANNELS: u16 = 8;
/// The sound track `join` writes: AAC-LC, this rate, stereo.
pub const TRACK_RATE: u32 = 44_100;
pub const TRACK_CHANNELS: u16 = 2;
pub const TRACK_BITRATE: u32 = 192_000;

#[derive(Debug)]
pub struct DecodeReq {
    pub input: String,
    pub out: String,
    pub seconds: f64,
}

pub fn parse_decode(req: &Value) -> Result<DecodeReq, String> {
    let input = req["in"].as_str().ok_or("in is missing")?;
    if !valid_plain_name(input, &DECODE_EXTENSIONS) {
        return Err(
            "in must be a plain file name (letters, digits, . _ -, at most 64 characters before the extension) \
ending in .wav, .mp3, .m4a, .aac or .flac"
                .into(),
        );
    }
    let out = req["out"].as_str().ok_or("out is missing")?;
    if !valid_plain_name(out, &["wav"]) {
        return Err(
            "out must be a plain file name (letters, digits, . _ -, at most 64 characters before the extension) ending in .wav"
                .into(),
        );
    }
    if input.eq_ignore_ascii_case(out) {
        return Err("out must not be the input".into());
    }
    let seconds = req["seconds"].as_f64().unwrap_or(MAX_DECODE_SECONDS);
    if !(seconds.is_finite() && seconds > 0.0 && seconds <= MAX_DECODE_SECONDS) {
        return Err(format!(
            "seconds must be more than 0 and at most {MAX_DECODE_SECONDS}"
        ));
    }
    Ok(DecodeReq {
        input: input.to_string(),
        out: out.to_string(),
        seconds,
    })
}

/// A finished decode: (sample rate, channels, frames).
pub type Decoded = (u32, u16, u64);

/// Checks what a system decoder reports before anything is written.
pub fn check_format(rate: u32, channels: u16) -> Result<(), String> {
    if !(MIN_RATE..=MAX_RATE).contains(&rate) {
        return Err(format!(
            "the sound's sample rate ({rate} Hz) is not one this can use"
        ));
    }
    if channels == 0 || channels > MAX_CHANNELS {
        return Err(format!(
            "the sound has {channels} channels; at most {MAX_CHANNELS}"
        ));
    }
    Ok(())
}

fn header(rate: u32, channels: u16, data_bytes: u32) -> [u8; 44] {
    let block = channels as u32 * 2;
    let mut h = [0u8; 44];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36u32.saturating_add(data_bytes)).to_le_bytes());
    h[8..16].copy_from_slice(b"WAVEfmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&1u16.to_le_bytes());
    h[22..24].copy_from_slice(&channels.to_le_bytes());
    h[24..28].copy_from_slice(&rate.to_le_bytes());
    h[28..32].copy_from_slice(&(rate * block).to_le_bytes());
    h[32..34].copy_from_slice(&(block as u16).to_le_bytes());
    h[34..36].copy_from_slice(&16u16.to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    h
}

/// Writes 16-bit PCM WAV to a file created new, up to `max_frames` frames; the header is filled in by `finish`.
pub struct WavWriter {
    file: File,
    rate: u32,
    channels: u16,
    frames: u64,
    max_frames: u64,
}

impl WavWriter {
    pub fn new(mut file: File, rate: u32, channels: u16, seconds: f64) -> Result<Self, String> {
        check_format(rate, channels)?;
        file.write_all(&header(rate, channels, 0))
            .map_err(|e| format!("the WAV could not be written: {e}"))?;
        Ok(WavWriter {
            file,
            rate,
            channels,
            frames: 0,
            max_frames: (seconds * rate as f64).ceil() as u64,
        })
    }

    /// Appends interleaved 16-bit little-endian samples (whole frames). Answers false once `seconds` is reached.
    pub fn push(&mut self, pcm: &[u8]) -> Result<bool, String> {
        let block = self.channels as usize * 2;
        let room = (self.max_frames - self.frames) as usize;
        let frames = (pcm.len() / block).min(room);
        self.file
            .write_all(&pcm[..frames * block])
            .map_err(|e| format!("the WAV could not be written: {e}"))?;
        self.frames += frames as u64;
        Ok(self.frames < self.max_frames)
    }

    pub fn finish(mut self) -> Result<Decoded, String> {
        if self.frames == 0 {
            return Err("the file holds no sound".into());
        }
        let bytes = self.frames * self.channels as u64 * 2;
        let bytes = u32::try_from(bytes).map_err(|_| "the sound is too long".to_string())?;
        self.file
            .seek(SeekFrom::Start(0))
            .and_then(|_| {
                self.file
                    .write_all(&header(self.rate, self.channels, bytes))
            })
            .and_then(|_| self.file.flush())
            .map_err(|e| format!("the WAV could not be written: {e}"))?;
        Ok((self.rate, self.channels, self.frames))
    }
}

/// Reads a WAV that `join` may use: exactly the canonical header for 16-bit stereo PCM at 44.1 kHz, and its whole data.
/// Answers the interleaved sample bytes.
pub fn read_track(file: &mut File) -> Result<Vec<u8>, String> {
    let bad = || "the sound track is not a 16-bit stereo 44.1 kHz WAV".to_string();
    let len = file.metadata().map_err(|_| bad())?.len();
    // Ten minutes of the track's format, plus its header.
    let max = 44 + MAX_DECODE_SECONDS as u64 * TRACK_RATE as u64 * 4;
    if !(48..=max).contains(&len) {
        return Err(bad());
    }
    let mut all = Vec::with_capacity(len as usize);
    // Never more than the size checked above, even if the file grows meanwhile.
    (&mut *file)
        .take(len)
        .read_to_end(&mut all)
        .map_err(|_| bad())?;
    if all.len() as u64 != len {
        return Err(bad());
    }
    let data = (all.len() - 44) as u32;
    if all[..44] != header(TRACK_RATE, TRACK_CHANNELS, data) || !data.is_multiple_of(4) {
        return Err(bad());
    }
    all.drain(..44);
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn decode_requests_are_checked() {
        let ok = json!({"in": "music.mp3", "out": "music.wav", "seconds": 30});
        let r = parse_decode(&ok).unwrap();
        assert_eq!(
            (r.input.as_str(), r.out.as_str(), r.seconds),
            ("music.mp3", "music.wav", 30.0)
        );
        let with = |k: &str, v: Value| {
            let mut m = ok.clone();
            m[k] = v;
            parse_decode(&m).is_err()
        };
        for ext in ["wav", "mp3", "m4a", "aac", "flac"] {
            assert!(!with("in", json!(format!("a.{ext}"))), "{ext}");
        }
        assert!(with("in", json!("a.ogg")));
        assert!(with("in", json!("a.exe")));
        assert!(with("in", json!("../a.mp3")));
        assert!(with("in", json!("sub/a.mp3")));
        assert!(with("in", json!("C:\\a.mp3")));
        assert!(with("in", json!("NUL.mp3")));
        assert!(with("in", json!(null)));
        assert!(with("out", json!("a.mp3")));
        assert!(with("out", json!("../a.wav")));
        assert!(with("out", json!("con.wav")));
        assert!(with("in", json!("MUSIC.WAV")) && with("out", json!("music.mp3")));
        assert!(with("seconds", json!(0)));
        assert!(with("seconds", json!(-1)));
        assert!(with("seconds", json!(601)));
        assert!(!with("seconds", json!(600)));
        assert!(!with("seconds", json!(null)), "seconds is optional");
        // The output is never the input.
        assert!(parse_decode(&json!({"in": "a.wav", "out": "A.WAV"})).is_err());
    }

    #[test]
    fn writes_and_reads_the_canonical_wav() {
        let dir = std::env::temp_dir().join(format!("editmamei-wav-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.wav");
        let _ = std::fs::remove_file(&path);
        let file = File::create(&path).unwrap();
        // Half a second at most; a full second is offered.
        let mut w = WavWriter::new(file, TRACK_RATE, 2, 0.5).unwrap();
        let second: Vec<u8> = (0..TRACK_RATE * 2)
            .flat_map(|i| (i as i16).to_le_bytes())
            .collect();
        assert!(!w.push(&second).unwrap(), "stops at the limit");
        assert_eq!(w.finish().unwrap(), (TRACK_RATE, 2, 22_050));
        let mut f = File::open(&path).unwrap();
        let pcm = read_track(&mut f).unwrap();
        assert_eq!(pcm.len(), 22_050 * 4);
        assert_eq!(&pcm[..4], &second[..4]);

        // Any other format is refused as a track.
        let mono = dir.join("m.wav");
        let _ = std::fs::remove_file(&mono);
        let mut w = WavWriter::new(File::create(&mono).unwrap(), TRACK_RATE, 1, 1.0).unwrap();
        w.push(&[0u8; 400]).unwrap();
        w.finish().unwrap();
        assert!(read_track(&mut File::open(&mono).unwrap()).is_err());
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[4] ^= 1;
        std::fs::write(&mono, &bytes).unwrap();
        assert!(
            read_track(&mut File::open(&mono).unwrap()).is_err(),
            "a wrong RIFF size"
        );
        std::fs::write(&mono, &bytes[..44]).unwrap();
        assert!(
            read_track(&mut File::open(&mono).unwrap()).is_err(),
            "no samples"
        );

        assert!(WavWriter::new(File::create(dir.join("x.wav")).unwrap(), 4000, 2, 1.0).is_err());
        assert!(WavWriter::new(File::create(dir.join("y.wav")).unwrap(), 44100, 9, 1.0).is_err());
        let empty =
            WavWriter::new(File::create(dir.join("z.wav")).unwrap(), 44100, 2, 1.0).unwrap();
        assert!(empty.finish().is_err(), "no sound");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
