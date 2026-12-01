//! Mindsets by file: `<slug>.editmamei-mindset.json` = `{ "editmamei_mindset": 1, "spec": <the spec> }`.
//!
//! The native Save and Open dialogs are opened from here with `rfd` (the crate under Tauri's dialog plugin,
//! used directly because the plugin's release does not resolve with this Tauri; the window has no dialog
//! or file-system permission, and the dialog plugin is not installed). The window hands over a spec to save, or gets one
//! back to give to the engine, which validates it with the shared core. Reads stop at 64 KB.

use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use tauri::WebviewWindow;

use crate::error::AppError;

pub const MAX_BYTES: u64 = 64 * 1024;
const VERSION: u64 = 1;
const SUFFIX: &str = ".editmamei-mindset.json";

/// The text of the file for a spec the window got from the engine (`ps_my_mindset op=show`).
pub fn wrap_spec(spec_json: &str) -> Result<String, String> {
    if spec_json.len() as u64 > MAX_BYTES {
        return Err("That mindset is too large to save.".into());
    }
    let spec: Value = serde_json::from_str(spec_json)
        .map_err(|_| "That mindset is not valid JSON.".to_string())?;
    if !spec.get("slug").is_some_and(Value::is_string) {
        return Err("That mindset has no name.".into());
    }
    let text = serde_json::to_string_pretty(&json!({ "editmamei_mindset": VERSION, "spec": spec }))
        .map_err(|_| "That mindset could not be encoded.".to_string())?;
    if text.len() as u64 > MAX_BYTES {
        return Err("That mindset is too large to save.".into());
    }
    Ok(text + "\n")
}

/// The spec (as JSON text) from a mindset file's text, or a sentence about what is wrong with it.
pub fn parse_wrapper(text: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(text)
        .map_err(|_| "That file is not a mindset file (it is not valid JSON).".to_string())?;
    let Some(obj) = v.as_object() else {
        return Err("That file is not a mindset file.".into());
    };
    match obj.get("editmamei_mindset") {
        None => return Err("That file is not an Editmamei mindset file.".into()),
        Some(n) if n.as_u64() == Some(VERSION) => {}
        Some(_) => {
            return Err(
                "That mindset file is from a different version of Editmamei. Update this app, or export it again.".into(),
            );
        }
    }
    let Some(spec) = obj.get("spec").filter(|s| s.is_object()) else {
        return Err("That mindset file has no mindset in it.".into());
    };
    if !spec.get("slug").is_some_and(Value::is_string) {
        return Err("That mindset has no name.".into());
    }
    serde_json::to_string(spec).map_err(|_| "That mindset could not be read.".to_string())
}

/// Reads a file, refusing one longer than `MAX_BYTES` (checked while reading, not only from its size).
pub fn read_limited(path: &Path) -> Result<String, String> {
    let file =
        std::fs::File::open(path).map_err(|_| "That file could not be opened.".to_string())?;
    let mut buf = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "That file could not be read.".to_string())?;
    if buf.len() as u64 > MAX_BYTES {
        return Err("That file is too large to be a mindset (the limit is 64 KB).".into());
    }
    String::from_utf8(buf)
        .map_err(|_| "That file is not a mindset file (it is not text).".to_string())
}

/// The file name offered in the Save dialog: plain characters and the `.editmamei-mindset.json` ending.
pub fn export_name(suggested: &str) -> String {
    let stem: String = suggested
        .trim()
        .trim_end_matches(".json")
        .trim_end_matches(".editmamei-mindset")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(40)
        .collect();
    format!(
        "{}{SUFFIX}",
        if stem.is_empty() { "mindset" } else { &stem }
    )
}

/// Writes the wrapped spec to the path the person picked (the dialog has already asked about replacing).
pub fn write_export(path: &Path, spec_json: &str) -> Result<(), String> {
    let text = wrap_spec(spec_json)?;
    let mut path = path.to_path_buf();
    if path.extension().is_none() {
        path.set_extension("json");
    }
    std::fs::write(&path, text).map_err(|_| "The file could not be saved there.".to_string())
}

pub fn read_import(path: &Path) -> Result<String, String> {
    parse_wrapper(&read_limited(path)?)
}

/// Opens the Save dialog and writes the mindset. `None` when the person cancelled.
#[tauri::command]
pub async fn mindset_export_file(
    window: WebviewWindow,
    suggested_name: String,
    json: String,
) -> Result<Option<String>, AppError> {
    // Refuse a bad spec before asking the person where to put it.
    wrap_spec(&json)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Export mindset")
        .set_file_name(export_name(&suggested_name))
        .add_filter("Editmamei mindset", &["json"])
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();
    write_export(&path, &json)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Opens the Open dialog and returns the spec in the file as JSON text. `None` when the person cancelled.
#[tauri::command]
pub async fn mindset_import_file(window: WebviewWindow) -> Result<Option<String>, AppError> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Import mindset")
        .add_filter("Editmamei mindset", &["json"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    read_import(file.path()).map(Some).map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const SPEC: &str = r#"{"slug":"street-light","from":"documentarian","frame":"retoucher","creed":"Keep it honest."}"#;

    #[test]
    fn a_spec_is_wrapped_and_comes_back_exactly() {
        let text = wrap_spec(SPEC).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["editmamei_mindset"], 1);
        assert_eq!(v["spec"], serde_json::from_str::<Value>(SPEC).unwrap());
        let back = parse_wrapper(&text).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&back).unwrap(),
            serde_json::from_str::<Value>(SPEC).unwrap()
        );
    }

    #[test]
    fn a_bad_spec_is_not_wrapped() {
        assert!(wrap_spec("nope").is_err());
        assert!(wrap_spec("[]").is_err());
        assert!(wrap_spec(r#"{"from":null}"#).is_err());
        assert!(wrap_spec(r#"{"slug":5}"#).is_err());
        let big = format!(r#"{{"slug":"a","creed":"{}"}}"#, "x".repeat(70_000));
        assert!(wrap_spec(&big).is_err());
    }

    #[test]
    fn wrapper_problems_are_said_in_words() {
        assert!(
            parse_wrapper("not json")
                .unwrap_err()
                .contains("not valid JSON")
        );
        assert!(
            parse_wrapper("[1]")
                .unwrap_err()
                .contains("not a mindset file")
        );
        assert!(
            parse_wrapper(r#"{"spec":{"slug":"a"}}"#)
                .unwrap_err()
                .contains("not an Editmamei mindset")
        );
        let v2 = r#"{"editmamei_mindset":2,"spec":{"slug":"a"}}"#;
        assert!(parse_wrapper(v2).unwrap_err().contains("different version"));
        let v_text = r#"{"editmamei_mindset":"1","spec":{"slug":"a"}}"#;
        assert!(
            parse_wrapper(v_text)
                .unwrap_err()
                .contains("different version")
        );
        assert!(
            parse_wrapper(r#"{"editmamei_mindset":1}"#)
                .unwrap_err()
                .contains("no mindset")
        );
        assert!(
            parse_wrapper(r#"{"editmamei_mindset":1,"spec":"x"}"#)
                .unwrap_err()
                .contains("no mindset")
        );
        assert!(
            parse_wrapper(r#"{"editmamei_mindset":1,"spec":{}}"#)
                .unwrap_err()
                .contains("no name")
        );
        assert!(parse_wrapper(r#"{"editmamei_mindset":1,"spec":{"slug":"a"}}"#).is_ok());
    }

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "editmamei-mindset-file-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn export_then_import_round_trips_through_a_file() {
        let d = temp("rt");
        let p = d.join(export_name("street-light"));
        write_export(&p, SPEC).unwrap();
        let back = read_import(&p).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&back).unwrap(),
            serde_json::from_str::<Value>(SPEC).unwrap()
        );
        // a path without an extension gets .json
        write_export(&d.join("plain"), SPEC).unwrap();
        assert!(d.join("plain.json").is_file());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_oversize_file_is_refused_however_it_got_that_big() {
        let d = temp("big");
        let p = d.join("big.json");
        std::fs::write(&p, vec![b' '; (MAX_BYTES + 1) as usize]).unwrap();
        assert!(read_import(&p).unwrap_err().contains("too large"));
        std::fs::write(&p, vec![b' '; MAX_BYTES as usize]).unwrap();
        assert!(read_import(&p).unwrap_err().contains("not valid JSON"));
        std::fs::write(&p, [0xff, 0xfe, 0x00]).unwrap();
        assert!(read_import(&p).unwrap_err().contains("not text"));
        assert!(read_import(&d.join("missing.json")).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_suggested_name_is_plain() {
        assert_eq!(
            export_name("street-light"),
            "street-light.editmamei-mindset.json"
        );
        assert_eq!(
            export_name("street-light.editmamei-mindset.json"),
            "street-light.editmamei-mindset.json"
        );
        assert_eq!(export_name("..\\evil/x:y"), "evilxy.editmamei-mindset.json");
        assert_eq!(export_name(""), "mindset.editmamei-mindset.json");
        assert_eq!(export_name(&"a".repeat(80)).len(), 40 + SUFFIX.len());
    }
}
