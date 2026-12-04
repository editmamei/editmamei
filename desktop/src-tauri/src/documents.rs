//! PDFs and Word documents attached to the chat. Their text is read in a separate run of this program
//! (`--extract-document`), never in the app itself: the PDF parser can panic, loop or eat memory on a malformed file,
//! and this app aborts on a panic. The child reads one file and writes one JSON answer to another; the app gives it a
//! time limit, kills it when that passes, and caps what it reads back. A child that crashes is a file that could not
//! be read, nothing more.

use serde::{Deserialize, Serialize};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The largest document the app reads.
pub const MAX_DOC_BYTES: u64 = 20 * 1024 * 1024;
/// A PDF up to this size, and of at most `MAX_NATIVE_PAGES` pages, is also sent as itself to a model that reads PDFs.
pub const MAX_NATIVE_PDF_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_NATIVE_PAGES: u32 = 100;
/// Text past this is cut in the child (the chat cuts again, shorter).
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
/// The most a document's XML may grow to when unzipped.
const MAX_XML_BYTES: u64 = 40 * 1024 * 1024;
pub const TIMEOUT: Duration = Duration::from_secs(20);
pub const CHILD_FLAG: &str = "--extract-document";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocKind {
    Pdf,
    Docx,
}

impl DocKind {
    pub fn of_ext(ext: &str) -> Option<DocKind> {
        match ext.to_ascii_lowercase().as_str() {
            "pdf" => Some(DocKind::Pdf),
            "docx" => Some(DocKind::Docx),
            _ => None,
        }
    }
    fn arg(self) -> &'static str {
        match self {
            DocKind::Pdf => "pdf",
            DocKind::Docx => "docx",
        }
    }
}

/// What the child found.
#[derive(Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Extracted {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Answer {
    Ok(Extracted),
    Err { error: String },
}

/// Cuts at a character boundary.
fn cap_text(mut text: String) -> String {
    if text.len() > MAX_TEXT_BYTES {
        let mut end = MAX_TEXT_BYTES;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    text
}

/// Whitespace tidied: no control characters but newlines and tabs, at most one blank line in a row, no trailing spaces.
fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut blank = 0;
    for line in text.lines() {
        let line: String = line
            .chars()
            .filter(|c| !c.is_control() || *c == '\t')
            .collect();
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

fn pdf_text(bytes: &[u8]) -> Result<Extracted, String> {
    let pages = pdf_extract::extract_text_from_mem_by_pages(bytes)
        .map_err(|_| "the PDF could not be read".to_string())?;
    let count = u32::try_from(pages.len()).unwrap_or(u32::MAX);
    Ok(Extracted {
        text: cap_text(tidy(&pages.join("\n\n"))),
        pages: Some(count),
    })
}

/// The text of a .docx: paragraphs on their own lines, tabs and line breaks kept, everything else dropped.
fn docx_text(bytes: &[u8]) -> Result<Extracted, String> {
    use quick_xml::events::Event;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|_| "the Word document could not be opened".to_string())?;
    let mut xml = Vec::new();
    {
        let entry = zip
            .by_name("word/document.xml")
            .map_err(|_| "the Word document has no text part".to_string())?;
        entry
            .take(MAX_XML_BYTES + 1)
            .read_to_end(&mut xml)
            .map_err(|_| "the Word document could not be read".to_string())?;
    }
    if xml.len() as u64 > MAX_XML_BYTES {
        return Err("the Word document is too large to read".into());
    }
    let mut reader = quick_xml::Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut text = String::new();
    let mut in_text = false;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => match e.local_name().into_inner() {
                "t" => in_text = true,
                "tab" => text.push('\t'),
                "br" | "cr" => text.push('\n'),
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.local_name().into_inner() {
                "tab" => text.push('\t'),
                "br" | "cr" => text.push('\n'),
                "p" => text.push('\n'),
                _ => {}
            },
            Ok(Event::End(e)) => match e.local_name().into_inner() {
                "t" => in_text = false,
                "p" => text.push('\n'),
                _ => {}
            },
            // Entities arrive as their own events (below), so a text event is plain text.
            Ok(Event::Text(t)) if in_text => text.push_str(t.as_ref()),
            Ok(Event::GeneralRef(r)) if in_text => {
                // An entity reference inside a run (&amp;, &#x41;): resolved to its character, or dropped.
                let name: &str = r.as_ref();
                let resolved = match name {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    n => n
                        .strip_prefix("#x")
                        .and_then(|h| u32::from_str_radix(h, 16).ok())
                        .or_else(|| n.strip_prefix('#').and_then(|d| d.parse().ok()))
                        .and_then(char::from_u32),
                };
                if let Some(c) = resolved {
                    text.push(c);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => return Err("the Word document's text is damaged".into()),
            _ => {}
        }
        if text.len() > MAX_TEXT_BYTES {
            break;
        }
        buf.clear();
    }
    Ok(Extracted {
        text: cap_text(tidy(&text)),
        pages: None,
    })
}

/// Reads a document in this process. Only the child calls this.
pub fn extract_here(kind: DocKind, bytes: &[u8]) -> Result<Extracted, String> {
    match kind {
        DocKind::Pdf => pdf_text(bytes),
        DocKind::Docx => docx_text(bytes),
    }
}

/// The child: `--extract-document <pdf|docx> <input> <output>`. Writes one JSON answer to `output`. Exit code 0 means
/// the answer was written.
pub fn child_main(args: &[String]) -> i32 {
    let (Some(kind), Some(input), Some(output)) = (
        args.first().and_then(|k| DocKind::of_ext(k)),
        args.get(1),
        args.get(2),
    ) else {
        return 2;
    };
    let answer = match std::fs::File::open(input) {
        Ok(f) => {
            let mut bytes = Vec::new();
            match f.take(MAX_DOC_BYTES + 1).read_to_end(&mut bytes) {
                Ok(_) if bytes.len() as u64 <= MAX_DOC_BYTES => match extract_here(kind, &bytes) {
                    Ok(x) => Answer::Ok(x),
                    Err(error) => Answer::Err { error },
                },
                Ok(_) => Answer::Err {
                    error: "the file is too large".into(),
                },
                Err(_) => Answer::Err {
                    error: "the file could not be read".into(),
                },
            }
        }
        Err(_) => Answer::Err {
            error: "the file could not be read".into(),
        },
    };
    match serde_json::to_vec(&answer) {
        Ok(json) if std::fs::write(output, &json).is_ok() => 0,
        _ => 1,
    }
}

/// Two files in the temp folder only this run knows, removed when dropped.
struct Scratch {
    input: PathBuf,
    output: PathBuf,
}

impl Scratch {
    fn new() -> Result<Scratch, String> {
        let mut id = [0u8; 12];
        getrandom::fill(&mut id).map_err(|_| "the document could not be prepared".to_string())?;
        let id: String = id.iter().map(|b| format!("{b:02x}")).collect();
        let dir = std::env::temp_dir();
        Ok(Scratch {
            input: dir.join(format!("editmamei-doc-{id}.in")),
            output: dir.join(format!("editmamei-doc-{id}.out")),
        })
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.input);
        let _ = std::fs::remove_file(&self.output);
    }
}

/// Writes a file that must not exist yet (so a planted file or link at that name is refused, not followed).
fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    f.write_all(bytes)
}

/// Waits for the child, or kills it once `timeout` has passed.
fn finish(
    child: &mut std::process::Child,
    timeout: Duration,
) -> Result<std::process::ExitStatus, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return Ok(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("took too long to read".into());
            }
        }
    }
}

/// Runs `program` as the child on `bytes` and returns what it found. `program` is this app in use (`lead` empty);
/// tests pass a stand-in, with `lead` as its own first arguments.
pub fn extract_with(
    program: &Path,
    lead: &[&str],
    kind: DocKind,
    bytes: &[u8],
    timeout: Duration,
) -> Result<Extracted, String> {
    let unreadable = || "could not be read".to_string();
    if bytes.len() as u64 > MAX_DOC_BYTES {
        return Err("is over 20 MB, too big to attach".into());
    }
    let scratch = Scratch::new()?;
    write_new(&scratch.input, bytes).map_err(|_| unreadable())?;
    let mut cmd = Command::new(program);
    cmd.args(lead)
        .arg(CHILD_FLAG)
        .arg(kind.arg())
        .arg(&scratch.input)
        .arg(&scratch.output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_clear();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
        // Windows needs these to start a program at all.
        for key in ["SystemRoot", "TEMP", "TMP"] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
    }
    let mut child = cmd.spawn().map_err(|_| unreadable())?;
    let status = finish(&mut child, timeout)?;
    if !status.success() {
        return Err(unreadable());
    }
    let mut json = Vec::new();
    std::fs::File::open(&scratch.output)
        .and_then(|f| {
            f.take(MAX_TEXT_BYTES as u64 * 2 + 4096)
                .read_to_end(&mut json)
        })
        .map_err(|_| unreadable())?;
    match serde_json::from_slice::<Answer>(&json).map_err(|_| unreadable())? {
        Answer::Ok(x) => Ok(Extracted {
            text: cap_text(x.text),
            pages: x.pages,
        }),
        Answer::Err { error } => Err(format!("could not be read ({error})")),
    }
}

/// A document as the chat gets it: its text, its page count when known, and the PDF itself (base64) when it is small
/// enough to send to a model that reads PDFs.
#[derive(Debug, Serialize)]
pub struct DocumentOut {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdf: Option<String>,
}

/// Reads a document with this app as the child. `name` is only for the error sentence.
pub fn read_document_bytes(name: &str, kind: DocKind, bytes: &[u8]) -> Result<DocumentOut, String> {
    use base64::Engine as _;
    let program = std::env::current_exe().map_err(|_| format!("{name} could not be read."))?;
    let x =
        extract_with(&program, &[], kind, bytes, TIMEOUT).map_err(|e| format!("{name} {e}."))?;
    let native = kind == DocKind::Pdf
        && bytes.len() as u64 <= MAX_NATIVE_PDF_BYTES
        && x.pages.is_some_and(|p| p <= MAX_NATIVE_PAGES);
    Ok(DocumentOut {
        text: x.text,
        pages: x.pages,
        pdf: native.then(|| base64::engine::general_purpose::STANDARD.encode(bytes)),
    })
}

/// A PDF or Word file picked with the paperclip: the window has its bytes, not its path.
#[tauri::command]
pub async fn read_document(
    name: String,
    data: String,
) -> Result<DocumentOut, crate::error::AppError> {
    use base64::Engine as _;
    let shown: String = name.chars().filter(|c| !c.is_control()).take(120).collect();
    let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or_default();
    let kind =
        DocKind::of_ext(ext).ok_or_else(|| format!("{shown} is not a PDF or Word document."))?;
    if data.len() as u64 > MAX_DOC_BYTES / 3 * 4 + 8 {
        return Err(format!("{shown} is over 20 MB, too big to attach.").into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| format!("{shown} could not be read."))?;
    tauri::async_runtime::spawn_blocking(move || read_document_bytes(&shown, kind, &bytes))
        .await
        .map_err(|_| crate::error::AppError::from("The document could not be read."))?
        .map_err(crate::error::AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn docx(document_xml: &str) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut out);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            z.start_file("word/document.xml", opts).unwrap();
            z.write_all(document_xml.as_bytes()).unwrap();
            z.finish().unwrap();
        }
        out.into_inner()
    }

    const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;

    #[test]
    fn reads_the_paragraphs_of_a_word_document() {
        let xml = format!(
            r#"<w:document {W}><w:body><w:p><w:r><w:t>Brief: warm</w:t></w:r><w:r><w:t xml:space="preserve"> &amp; bright</w:t></w:r></w:p><w:p/><w:p/><w:p><w:r><w:t>Crop</w:t><w:tab/><w:t>4:5</w:t><w:br/><w:t>next line</w:t></w:r></w:p></w:body></w:document>"#
        );
        let got = extract_here(DocKind::Docx, &docx(&xml)).unwrap();
        assert_eq!(got.text, "Brief: warm & bright\n\nCrop\t4:5\nnext line");
        assert_eq!(got.pages, None);
    }

    #[test]
    fn refuses_files_that_are_not_documents() {
        assert!(extract_here(DocKind::Docx, b"not a zip").is_err());
        let mut out = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut out);
            z.start_file("other.xml", zip::write::SimpleFileOptions::default())
                .unwrap();
            z.write_all(b"<x/>").unwrap();
            z.finish().unwrap();
        }
        assert!(extract_here(DocKind::Docx, &out.into_inner()).is_err());
        // Cut off mid-way: what was readable, or a refusal; never a crash.
        match extract_here(DocKind::Docx, &docx("<w:document><w:t>open")) {
            Ok(x) => assert_eq!(x.text, "open"),
            Err(e) => assert!(e.contains("damaged"), "{e}"),
        }
        assert!(extract_here(DocKind::Pdf, b"%PDF-1.4 garbage").is_err());
        assert!(extract_here(DocKind::Pdf, b"").is_err());
    }

    #[test]
    fn a_zip_bomb_stops_at_the_cap() {
        // 50 MB of one character compresses to a few KB.
        let body = "a".repeat(50 * 1024 * 1024);
        let got = extract_here(DocKind::Docx, &docx(&body));
        assert!(got.is_err());
    }

    #[test]
    fn tidies_whitespace_and_control_characters() {
        assert_eq!(tidy("a  \n\n\n\nb\u{0007}c\n\t d"), "a\n\nbc\n\t d");
        let long = "é".repeat(MAX_TEXT_BYTES);
        let cut = cap_text(long);
        assert!(cut.len() <= MAX_TEXT_BYTES && cut.is_char_boundary(cut.len()));
    }

    #[test]
    fn kinds_come_from_the_extension() {
        assert_eq!(DocKind::of_ext("PDF"), Some(DocKind::Pdf));
        assert_eq!(DocKind::of_ext("docx"), Some(DocKind::Docx));
        assert_eq!(DocKind::of_ext("doc"), None);
    }

    #[test]
    fn the_answer_file_round_trips() {
        let ok: Answer = serde_json::from_str(r#"{"text":"hi","pages":2}"#).unwrap();
        assert!(matches!(ok, Answer::Ok(Extracted { ref text, pages: Some(2) }) if text == "hi"));
        let err: Answer = serde_json::from_str(r#"{"error":"bad"}"#).unwrap();
        assert!(matches!(err, Answer::Err { ref error } if error == "bad"));
    }

    #[test]
    fn a_child_that_fails_hangs_or_writes_nothing_is_an_unreadable_file() {
        // A program that is not the app: it exits without an answer.
        let not_the_app = if cfg!(windows) {
            PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join("System32")
                .join("where.exe")
        } else {
            PathBuf::from("/usr/bin/true")
        };
        let e = extract_with(
            &not_the_app,
            &[],
            DocKind::Pdf,
            b"%PDF",
            Duration::from_secs(10),
        )
        .unwrap_err();
        assert!(e.contains("could not be read"), "{e}");
        let big = vec![0u8; MAX_DOC_BYTES as usize + 1];
        assert!(
            extract_with(
                &not_the_app,
                &[],
                DocKind::Pdf,
                &big,
                Duration::from_secs(10)
            )
            .unwrap_err()
            .contains("20 MB")
        );
    }

    #[test]
    fn a_child_past_its_time_is_killed() {
        let mut sleeper = if cfg!(windows) {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 8",
            ]);
            c
        } else {
            let mut c = Command::new("/bin/sh");
            c.args(["-c", "sleep 8"]);
            c
        };
        let mut child = sleeper.spawn().unwrap();
        let started = Instant::now();
        let e = finish(&mut child, Duration::from_millis(1500)).unwrap_err();
        assert!(e.contains("too long"), "{e}");
        assert!(started.elapsed() < Duration::from_secs(6));
        assert!(child.try_wait().unwrap().is_some(), "the child was killed");
    }

    #[test]
    fn the_scratch_files_are_removed() {
        let s = Scratch::new().unwrap();
        let (a, b) = (s.input.clone(), s.output.clone());
        write_new(&a, b"x").unwrap();
        assert!(write_new(&a, b"y").is_err());
        std::fs::write(&b, b"z").unwrap();
        drop(s);
        assert!(!a.exists() && !b.exists());
    }
}
