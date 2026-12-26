//! What an AI app may do on this computer, decided here whatever Connect or the relay sent. `policy.json` (a generated
//! list) names every verb, op and field there is; anything else is refused. A field that names a file is held to the
//! folders the person shared, by its real place on the disk and not its text.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::files::local_path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    /// The person's switch it is under. None: it only looks.
    #[serde(default)]
    needs: Option<Need>,
    /// Ops of it that only look, whatever the switch says.
    #[serde(default)]
    look_ops: Vec<String>,
    fields: Vec<String>,
    #[serde(default)]
    ops: Vec<String>,
    /// Fields that name a file to read.
    #[serde(default)]
    read: Vec<String>,
    /// What it reads may be a raw camera file.
    #[serde(default)]
    raw: bool,
    /// Fields that name a folder to list.
    #[serde(default)]
    folder: Vec<String>,
    /// Fields that name a new file.
    #[serde(default)]
    write: Vec<String>,
    /// Fields that give each place in a layout one of the open photos.
    #[serde(default)]
    photos: Vec<String>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Need {
    Preview,
    Edit,
    Save,
}

/// What the person lets an AI app do here. Finding and opening photos in the shared folders is always part of it.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Allow {
    pub preview: bool,
    pub edit: bool,
    pub save: bool,
    /// Copy photos that the person added to their account to this computer.
    #[serde(default)]
    pub receive: bool,
    /// Send finished photos to their account.
    #[serde(default)]
    pub send: bool,
}

impl Default for Allow {
    fn default() -> Self {
        Self {
            preview: true,
            edit: true,
            save: true,
            // Photo files come in or leave only once the person has said so.
            receive: false,
            send: false,
        }
    }
}

impl Allow {
    fn has(self, n: Need) -> bool {
        match n {
            Need::Preview => self.preview,
            Need::Edit => self.edit,
            Need::Save => self.save,
        }
    }

    /// As the engine takes it (its `core/remote-guard.ts`).
    pub fn words(self) -> String {
        let mut words = vec!["look"];
        for (on, word) in [
            (self.preview, "preview"),
            (self.edit, "edit"),
            (self.save, "save"),
        ] {
            if on {
                words.push(word);
            }
        }
        words.join(",")
    }
}

#[derive(Deserialize)]
struct Policy {
    verbs: HashMap<String, Rule>,
}

fn policy() -> &'static Policy {
    static POLICY: OnceLock<Policy> = OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str(include_str!("policy.json")).expect("the policy is part of the app")
    })
}

/// The photos an AI app may open.
const OPEN_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "tif", "tiff", "psd", "heic", "heif", "hif",
];
/// Raw camera files, which a verb with `raw` in its rule opens too. PhotoCraft develops them in the engine's sandboxed
/// decoder, and in Photoshop its own Camera Raw does.
const RAW_EXTS: &[&str] = &[
    "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf", "rw2", "pef",
    "srw", "erf", "kdc", "dcr", "mos", "mrw", "3fr", "iiq", "rwl",
];
const SAVE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "tif", "tiff", "psd"];
const MAX_ARGS: usize = 200 * 1024;
/// The photos one layout may show.
const MAX_PLACES: usize = 12;
/// The field that asks for a finished photo to go to the person's account too. The app's own: the engine never sees it.
pub const SEND: &str = "send_to_account";

/// What does the edits: PhotoCraft, one of its own and out of sight, or the Photoshop that the person has open.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum EditorApp {
    #[default]
    Photocraft,
    Photoshop,
}

impl EditorApp {
    /// As the engine and the relay know it.
    pub fn id(self) -> &'static str {
        match self {
            Self::Photocraft => "photocraft",
            Self::Photoshop => "photoshop",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Photocraft => "PhotoCraft",
            Self::Photoshop => "Photoshop",
        }
    }
    /// What the engine puts before its id of a photo.
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Photocraft => "pc:",
            Self::Photoshop => "ps:",
        }
    }
}

/// Where an AI app may read and write, and what does the edits. All of them real paths (`files::local_path`).
#[derive(Clone, Default, Debug)]
pub struct Shared {
    pub folders: Vec<PathBuf>,
    pub output: PathBuf,
    pub allow: Allow,
    pub editor: EditorApp,
    /// Photoshop: AI apps see and edit the photos that the person has open there too.
    pub open_too: bool,
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    /// Give this to the engine.
    Run {
        verb: String,
        args: Map<String, Value>,
        /// For the person's own list of what was done.
        about: String,
    },
    /// `field` names a photo of the person's account: it has to be copied here first, and the call decided again.
    Fetch { field: String, id: String },
    /// Answered here, without the engine.
    Answer(Value),
}

/// Whether `path` is `folder` or in it. Both must be real paths; compared part by part, so `Photos2` is not in `Photos`.
fn within(path: &Path, folder: &Path) -> bool {
    !folder.as_os_str().is_empty() && path.starts_with(folder)
}

impl Shared {
    /// Folders an AI app may read from: the shared ones and its own output. Resolved again at each use, so a folder
    /// that has since become a link to somewhere else is not followed there.
    fn readable(&self) -> Vec<&PathBuf> {
        self.folders
            .iter()
            .chain([&self.output])
            .filter(|f| local_path(&f.to_string_lossy()).is_ok_and(|now| now == **f))
            .collect()
    }

    pub fn real_within(&self, raw: &str) -> Result<PathBuf, String> {
        // One answer for "not there" and "not shared": what is outside the shared folders is not theirs to learn.
        let no = || {
            "That is not in a folder this computer shares. list_folder with no path says which are."
                .to_string()
        };
        let real = local_path(raw).map_err(|_| no())?;
        self.readable()
            .iter()
            .any(|f| within(&real, f))
            .then_some(real)
            .ok_or_else(no)
    }
}

fn ext_of(p: &Path) -> String {
    p.extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// A new file's name: a plain one with an extension that can be saved, in the output folder, and not taken.
fn new_file(raw: &str, output: &Path) -> Result<PathBuf, String> {
    new_file_of(|e| SAVE_EXTS.contains(&e), raw, output)
}

/// The name in a path straight into the output folder, which AI apps are told and often give back in front of the name.
/// Any other path stays as it is, for `new_file` to refuse.
fn name_in_output<'a>(raw: &'a str, output: &Path) -> &'a str {
    let Some(at) = raw.rfind(['/', '\\']) else {
        return raw;
    };
    match local_path(&raw[..at]) {
        Ok(folder) if folder == output => &raw[at + 1..],
        _ => raw,
    }
}

fn new_file_of(ok: fn(&str) -> bool, raw: &str, output: &Path) -> Result<PathBuf, String> {
    let stem = raw.rsplit_once('.').map_or("", |(s, _)| s);
    let device = stem.split('.').next().unwrap_or("").trim_end();
    let reserved = ["con", "prn", "aux", "nul", "conin$", "conout$"]
        .iter()
        .any(|r| device.eq_ignore_ascii_case(r))
        || ["com", "lpt"].iter().any(|p| {
            device
                .to_ascii_lowercase()
                .strip_prefix(p)
                .is_some_and(|n| {
                    n.chars().count() == 1 && n.contains(|c| "0123456789¹²³".contains(c))
                })
        });
    let plain = |c: char| c.is_alphanumeric() || " ._-()+,&'".contains(c);
    if stem.trim().is_empty()
        || raw.chars().count() > 120
        || raw.starts_with([' ', '.'])
        || !raw.chars().all(plain)
        || reserved
        || !ok(&ext_of(Path::new(raw)))
    {
        return Err("file_path takes the new file's name only, such as \"harbor-edited.jpg\", ending in .jpg, .png, .webp, .tif or .psd.".into());
    }
    let real = local_path(&output.to_string_lossy())
        .map_err(|_| "The output folder on this computer is not there.".to_string())?;
    if real != output {
        return Err("The output folder on this computer has moved.".into());
    }
    let at = output.join(raw);
    // Anything there counts, a broken link too: a save would go through it.
    match std::fs::symlink_metadata(&at) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(at),
        _ => {
            Err("There is already a file with that name in the output folder. Pick another.".into())
        }
    }
}

/// A photo's name without its extension, with nothing in it that a new file's name may not have.
fn plain_stem(name: &str) -> String {
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    let plain = |c: char| {
        if c.is_alphanumeric() || " ._-()+,&'".contains(c) {
            c
        } else {
            '_'
        }
    };
    let stem: String = stem.chars().map(plain).take(80).collect();
    match stem.trim_matches([' ', '.']) {
        "" => "photo".into(),
        s => s.into(),
    }
}

/// A name in `dir` that is not taken, as close to `name` as can be, for a photo that can be opened here.
pub fn free_file(name: &str, ext: &str, dir: &Path) -> Option<PathBuf> {
    let stem = plain_stem(name);
    // A name that Windows keeps for a device gets a number too, which makes it an ordinary one.
    (1..=999).find_map(|n| {
        let n = if n == 1 {
            String::new()
        } else {
            format!(" ({n})")
        };
        new_file_of(opens, &format!("{stem}{n}.{ext}"), dir).ok()
    })
}

/// Whether this is the extension of a raw camera file that can be opened here.
pub fn is_raw(ext: &str) -> bool {
    RAW_EXTS.contains(&ext)
}

/// Whether a photo with this extension can be opened here.
pub fn opens(ext: &str) -> bool {
    OPEN_EXTS.contains(&ext) || is_raw(ext)
}

/// The id in "upload:<id>" or "storage:<id>", which name a photo of the person's account: one that is there for a day, or
/// one they keep.
fn account_photo(raw: &str) -> Option<&str> {
    let (kind, id) = raw.trim().split_once(':')?;
    let len = match kind {
        "upload" => 16,
        "storage" => 32,
        _ => return None,
    };
    let hex = |b: u8| matches!(b, b'0'..=b'9' | b'a'..=b'f');
    (id.len() == len && id.bytes().all(hex)).then_some(id)
}

/// Where to keep the layers of a photo that is open when remote control ends: beside the finished ones, never over
/// anything.
pub fn unfinished_file(name: &str, output: &Path) -> Option<PathBuf> {
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    // One that was kept before is not named twice over.
    let stem = plain_stem(&format!(
        "{}.",
        stem.split(" (unfinished").next().unwrap_or("")
    ));
    (1..=99).find_map(|n| {
        let n = if n == 1 {
            String::new()
        } else {
            format!(" {n}")
        };
        new_file(&format!("{stem} (unfinished{n}).psd"), output).ok()
    })
}

/// Whether a call of this verb may change an open photo.
pub fn edits(verb: &str) -> bool {
    policy()
        .verbs
        .get(verb)
        .is_some_and(|r| r.needs == Some(Need::Edit))
}

/// Whether this call may change an open photo: one that only lists does not.
pub fn changes(verb: &str, args: &Map<String, Value>) -> bool {
    let op = args.get("op").and_then(Value::as_str);
    let looks = |r: &Rule| op.is_some_and(|o| r.look_ops.iter().any(|l| l == o));
    edits(verb) && !policy().verbs.get(verb).is_some_and(looks)
}

/// The fields of this verb that give each place in a layout one of the open photos.
pub fn photo_fields(verb: &str) -> &'static [String] {
    policy().verbs.get(verb).map_or(&[], |r| &r.photos)
}

/// Whether a call shows open photos in such a field.
pub fn shows_photos(verb: &str, args: &Map<String, Value>) -> bool {
    let given = |f: &String| args.get(f).and_then(Value::as_object);
    photo_fields(verb)
        .iter()
        .any(|f| given(f).is_some_and(|m| !m.is_empty()))
}

/// Whether a call makes a new document from a layout, step by step.
pub fn builds(verb: &str, args: &Map<String, Value>) -> bool {
    verb == "make_graphic" && args.get("op") == Some(&Value::from("build"))
}

/// An id as `documents` gives it to AI apps.
fn is_photo_id(v: &Value) -> bool {
    v.as_str()
        .and_then(|d| d.strip_prefix("pc:"))
        .is_some_and(|n| (1..=6).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether a call of this verb is about one open photo.
pub fn names_a_photo(verb: &str) -> bool {
    policy()
        .verbs
        .get(verb)
        .is_some_and(|r| r.fields.iter().any(|f| f == "document"))
}

fn shared_list(shared: &Shared) -> Value {
    let list = |v: &[String]| {
        v.iter()
            .map(|f| format!("- {f}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let output = shared.output.to_string_lossy().into_owned();
    let folders: Vec<String> = shared
        .readable()
        .iter()
        .map(|f| f.to_string_lossy().into_owned())
        .filter(|f| *f != output)
        .collect();
    let text = if folders.is_empty() {
        format!(
            "No folder of photos is shared yet. Ask the person to add one under Remote control in Editmamei Desktop.\nSaved files go to: {output}"
        )
    } else {
        format!(
            "Shared folders:\n{}\nSaved files go to: {output}",
            list(&folders)
        )
    };
    json!({ "content": [{ "type": "text", "text": text }], "structuredContent": { "folders": folders, "output_folder": output } })
}

/// Decides one call. `Err` is a sentence for the AI app.
pub fn decide(verb: &str, args: &Map<String, Value>, shared: &Shared) -> Result<Decision, String> {
    let rule = policy()
        .verbs
        .get(verb)
        .ok_or("That is not something an AI app may do on this computer.")?;
    if serde_json::to_string(args).map_or(true, |s| s.len() > MAX_ARGS) {
        return Err("Those settings are too long.".into());
    }
    if let Some(k) = args.keys().find(|k| !rule.fields.contains(k)) {
        let k: String = k
            .chars()
            .filter(|c| c.is_ascii_graphic())
            .take(40)
            .collect();
        return Err(format!("{verb} has no field \"{k}\" here."));
    }
    let op = args.get("op");
    // Help names an op of another verb, and only reads.
    let help = |o: &str| verb == "tool_guide" && o.len() <= 60 && !o.contains(char::is_control);
    if let Some(op) = op
        && !op
            .as_str()
            .is_some_and(|o| help(o) || rule.ops.iter().any(|r| r == o))
    {
        return Err(format!("{verb} has no such op here."));
    }
    if let Some(need) = rule.needs
        && !shared.allow.has(need)
        && !op
            .and_then(Value::as_str)
            .is_some_and(|o| rule.look_ops.iter().any(|l| l == o))
    {
        let what = match need {
            Need::Preview => "Seeing previews",
            Need::Edit => "Editing",
            Need::Save => "Saving photos",
        };
        return Err(format!(
            "{what} is switched off on this computer. The person can switch it on under Remote control in Editmamei Desktop."
        ));
    }
    if let Some(d) = args.get("document")
        && !is_photo_id(d)
    {
        return Err("document takes an id like \"pc:0\", as open_photo gave it.".into());
    }
    for f in &rule.photos {
        let good = |v: &Value| {
            v.as_object()
                .is_some_and(|o| o.len() <= MAX_PLACES && o.values().all(is_photo_id))
        };
        if args.get(f).is_some_and(|v| !good(v)) {
            return Err(format!(
                "{f} takes up to {MAX_PLACES} open photos by name, like {{\"p1\": \"pc:0\"}}, as open_photo gave them."
            ));
        }
    }

    let mut out = args.clone();
    let mut about = op.and_then(Value::as_str).unwrap_or("").to_string();
    let text = |f: &str| match args.get(f) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(format!("{f} must be text.")),
    };
    let name = |p: &Path| {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    for f in &rule.folder {
        // No path, or an empty one: which folders there are.
        let Some(raw) = text(f)?.filter(|s| !s.trim().is_empty()) else {
            return Ok(Decision::Answer(shared_list(shared)));
        };
        let real = shared.real_within(raw)?;
        if !real.is_dir() {
            return Err("That is a file, not a folder.".into());
        }
        about = name(&real);
        out.insert(f.clone(), real.to_string_lossy().into());
    }
    for f in &rule.read {
        let raw = text(f)?.ok_or_else(|| format!("{f} is needed."))?;
        if let Some(id) = account_photo(raw) {
            if !shared.allow.receive {
                return Err("Getting photos from the person's account is switched off on this computer. The person can switch it on under Remote control in Editmamei Desktop.".into());
            }
            return Ok(Decision::Fetch {
                field: f.clone(),
                id: id.into(),
            });
        }
        let real = shared.real_within(raw)?;
        if !real.is_file() {
            return Err("That is a folder, not a photo.".into());
        }
        let ext = ext_of(&real);
        if is_raw(&ext) && !rule.raw {
            return Err("A raw camera file has to be opened with open_photo.".into());
        }
        if !opens(&ext) {
            return Err(
                "Only .jpg, .png, .webp, .tif, .heic, .psd and raw camera files can be opened from here."
                    .into(),
            );
        }
        about = name(&real);
        out.insert(f.clone(), real.to_string_lossy().into());
    }
    if let Some(send) = out.remove(SEND)
        && !send.is_boolean()
    {
        return Err(format!("{SEND} is true or false."));
    }
    for f in &rule.write {
        let raw = text(f)?.ok_or_else(|| format!("{f} is needed."))?;
        let at = new_file(name_in_output(raw, &shared.output), &shared.output)?;
        about = name(&at);
        out.insert(f.clone(), at.to_string_lossy().into());
    }
    Ok(Decision::Run {
        verb: verb.to_string(),
        args: out,
        about,
    })
}

/// Takes out of a result everything but words when the person has switched previews off, whichever verb it came from.
pub fn words_only(result: &mut Value) {
    if let Some(o) = result.as_object_mut() {
        o.retain(|k, _| ["content", "structuredContent", "isError"].contains(&k.as_str()));
    }
    if let Some(c) = result.get_mut("content").and_then(Value::as_array_mut) {
        c.retain(|b| b["type"] == "text");
    }
    if let Some(s) = result.get_mut("structuredContent") {
        no_pictures(s);
    }
}

/// A picture is a block with its bytes and what they are, however deep it sits.
fn no_pictures(v: &mut Value) {
    let picture = |v: &Value| {
        (v["data"].is_string() || v["blob"].is_string()) && v["mimeType"].is_string()
            || v["type"] == "resource" && v["resource"]["blob"].is_string()
    };
    match v {
        Value::Array(a) => {
            a.retain(|x| !picture(x));
            a.iter_mut().for_each(no_pictures);
        }
        Value::Object(o) => {
            o.retain(|_, x| !picture(x));
            o.values_mut().for_each(no_pictures);
        }
        Value::String(s) if s.starts_with("data:image/") => s.clear(),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place {
        root: PathBuf,
        shared: Shared,
    }
    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn place(tag: &str) -> Place {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-{tag}-{}", std::process::id()));
        for d in ["Photos/Trip", "Photos2", "Out", "Private"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        for f in [
            "Photos/a.jpg",
            "Photos/Trip/b.PNG",
            "Photos/notes.txt",
            "Photos/raw.CR2",
            "Photos/sigma.x3f",
            "Photos/phone.HEIC",
            "Photos2/c.jpg",
            "Private/d.jpg",
            "Out/done.jpg",
        ] {
            std::fs::write(root.join(f), "x").unwrap();
        }
        let real = |d: &str| local_path(&root.join(d).to_string_lossy()).unwrap();
        let shared = Shared {
            folders: vec![real("Photos")],
            output: real("Out"),
            allow: Allow::default(),
            ..Shared::default()
        };
        Place {
            root: local_path(&root.to_string_lossy()).unwrap(),
            shared,
        }
    }

    fn run(p: &Place, verb: &str, args: Value) -> Result<Decision, String> {
        decide(verb, args.as_object().unwrap(), &p.shared)
    }
    fn at(p: &Place, f: &str) -> String {
        f.split('/')
            .fold(p.root.clone(), |a, b| a.join(b))
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn unfinished_work_is_kept_beside_the_finished_and_never_over_it() {
        let p = place("unfinished");
        let kept = |n: &str| {
            let at = unfinished_file(n, &p.shared.output).unwrap();
            assert_eq!(at.parent().unwrap(), p.shared.output);
            at.file_name().unwrap().to_string_lossy().into_owned()
        };
        assert_eq!(kept("a.jpg"), "a (unfinished).psd");
        std::fs::write(p.shared.output.join("a (unfinished).psd"), "x").unwrap();
        assert_eq!(kept("a.jpg"), "a (unfinished 2).psd");
        assert_eq!(kept("a (unfinished).psd"), "a (unfinished 2).psd");
        assert_eq!(kept("..\\..\\up:x.jpg"), "_.._up_x (unfinished).psd");
        assert_eq!(kept("con"), "con (unfinished).psd");
        assert_eq!(kept(" . "), "photo (unfinished).psd");
        assert!(kept(&"n".repeat(300)).len() < 110);
        let named = |n: &str| new_file(n, &p.shared.output).is_ok();
        assert!(named("comp.jpg") && named("lptx.jpg") && named("com10.jpg"));
        assert!(!named("com1.jpg") && !named("LPT9.jpg") && !named("com¹.jpg"));
    }

    #[test]
    fn it_knows_which_verbs_change_a_photo_and_which_name_one() {
        assert!(edits("crop") && edits("history") && !edits("preview") && !edits("export_photo"));
        assert!(names_a_photo("close_photo") && names_a_photo("preview"));
        assert!(!names_a_photo("open_photo") && !names_a_photo("status") && !names_a_photo("gone"));
    }

    #[test]
    fn nothing_that_runs_code_or_other_tools_is_allowed() {
        let p = place("verbs");
        for v in [
            "run_steps",
            "actions",
            "batch",
            "relight",
            "make_video",
            "make_sound",
            "report_problem",
            "edit_set",
            "my_mindset",
            "execute_script",
            "pc_run_steps",
            "Preview",
            "",
            "ps_open",
        ] {
            assert!(run(&p, v, json!({})).is_err(), "{v}");
            assert!(!policy().verbs.contains_key(v), "{v}");
        }
        assert!(run(&p, "preview", json!({"max_px": 800})).is_ok());
    }

    #[test]
    fn an_open_photo_is_developed_and_no_file_is() {
        let p = place("develop");
        assert!(
            run(
                &p,
                "develop",
                json!({"op": "adjust_layer", "exposure": 0.5})
            )
            .is_ok()
        );
        for a in [
            json!({"op": "adjust_file", "file_path": at(&p, "Photos/a.jpg")}),
            json!({"op": "open_raw", "file_path": at(&p, "Photos/a.jpg")}),
            json!({"op": "read_file"}),
            json!({"op": "list_presets"}),
            json!({"op": "adjust_layer", "file_path": at(&p, "Photos/a.jpg")}),
            json!({"op": "adjust_layer", "preset": "x"}),
        ] {
            assert!(run(&p, "develop", a.clone()).is_err(), "{a}");
        }
        assert!(run(&p, "path", json!({"op": "fill", "path": "Sail"})).is_ok());
        assert!(
            run(
                &p,
                "path",
                json!({"op": "fill", "file_path": at(&p, "Photos/a.jpg")})
            )
            .is_err()
        );
    }

    #[test]
    fn a_layout_takes_open_photos_by_their_ids_and_no_files() {
        let p = place("layout");
        let make = |more: Value| {
            let mut a = json!({ "op": "build", "html": "<p>Hi</p>", "width": 10, "height": 10 });
            for (k, v) in more.as_object().unwrap() {
                a[k] = v.clone();
            }
            run(&p, "make_graphic", a)
        };
        let places = |n: usize| -> Value {
            let one = |i| (format!("p{i}"), json!("pc:7"));
            Value::Object((0..n).map(one).collect())
        };
        assert!(make(json!({})).is_ok() && make(json!({ "photos": {} })).is_ok());
        assert!(make(json!({ "photos": places(12) })).is_ok());
        for bad in [
            places(13),
            json!({ "p1": "ps:7" }),
            json!({ "p1": 7 }),
            json!({ "p1": "pc:7 " }),
            json!({ "p1": "C:/x.jpg" }),
            json!({ "p1": "pc:7", "p2": null }),
            json!(["pc:7"]),
            json!("pc:7"),
            Value::Null,
        ] {
            assert!(make(json!({ "photos": bad })).is_err(), "{bad}");
        }
        let file = at(&p, "Photos/a.jpg");
        assert!(make(json!({ "slots": { "p1": file } })).is_err());
        assert!(make(json!({ "op": "export" })).is_err());
        assert_eq!(photo_fields("make_graphic"), ["photos"]);
        let shows = |a: Value| shows_photos("make_graphic", a.as_object().unwrap());
        assert!(shows(json!({ "photos": { "p1": "pc:7" } })));
        assert!(!shows(json!({ "photos": {} })) && !shows(json!({ "op": "build" })));
        assert!(photo_fields("layer").is_empty() && photo_fields("gone").is_empty());
        let mut off = p.shared.clone();
        off.allow.edit = false;
        let a = json!({ "op": "preview", "html": "x", "width": 10, "height": 10 });
        assert!(decide("make_graphic", a.as_object().unwrap(), &off).is_err());
    }

    #[test]
    fn a_field_or_op_that_is_not_listed_is_refused() {
        let p = place("fields");
        for (v, a) in [
            ("preview", json!({"editor": "photoshop"})),
            ("preview", json!({"editor_options": {"path": "x"}})),
            (
                "export_photo",
                json!({"file_path": "a.jpg", "overwrite": true}),
            ),
            ("close_photo", json!({"save": true})),
            (
                "add_adjustment",
                json!({"type": "color_lookup", "lut": "C:/x.cube"}),
            ),
            (
                "add_effect",
                json!({"type": "displace", "file_path": "C:/x.psd"}),
            ),
            ("saved_selection", json!({"op": "import", "name": "x"})),
            ("retouch", json!({"op": "generative_remove"})),
            ("retouch", json!({"op": 3})),
            ("preview", json!({"document": "ps:12"})),
            ("preview", json!({"document": "pc:"})),
        ] {
            assert!(run(&p, v, a.clone()).is_err(), "{v} {a}");
        }
        // Help is asked about any verb's op, which it only reads about.
        assert!(run(&p, "tool_guide", json!({"tool": "layer", "op": "create"})).is_ok());
        for v in policy().verbs.values() {
            for f in ["editor", "editor_options", "overwrite", "save", "lut"] {
                assert!(!v.fields.iter().any(|x| x == f), "{f}");
            }
        }
    }

    #[test]
    fn a_switch_that_is_off_refuses_what_is_under_it() {
        let mut p = place("switches");
        let photo = at(&p, "Photos/a.jpg");
        let calls = [
            ("preview", json!({})),
            ("compare", json!({"op": "before_after"})),
            ("add_adjustment", json!({"type": "curves"})),
            ("layer_style", json!({"op": "add"})),
            ("place_image", json!({"file_path": photo})),
            ("export_photo", json!({"file_path": "x.jpg"})),
        ];
        let mut refused = |allow: Allow| {
            p.shared.allow = allow;
            assert!(run(&p, "open_photo", json!({"file_path": photo})).is_ok());
            assert!(run(&p, "layer_style", json!({"op": "list"})).is_ok());
            calls
                .iter()
                .filter(|(v, a)| run(&p, v, a.clone()).is_err())
                .map(|(v, _)| *v)
                .collect::<Vec<_>>()
        };
        let all = Allow::default();
        assert!(refused(all).is_empty());
        assert_eq!(
            refused(Allow {
                preview: false,
                ..all
            }),
            ["preview", "compare"]
        );
        assert_eq!(
            refused(Allow { edit: false, ..all }),
            ["add_adjustment", "layer_style", "place_image"]
        );
        assert_eq!(refused(Allow { save: false, ..all }), ["export_photo"]);
        assert_eq!(all.words(), "look,preview,edit,save");
        assert_eq!(Allow { edit: false, ..all }.words(), "look,preview,save");
    }

    #[test]
    fn a_photo_of_the_account_is_named_by_its_id_and_nothing_else() {
        let mut p = place("account");
        let id = "0011223344aabbcc";
        let ask = |p: &Place, v: &str, f: &str| run(p, v, json!({ "file_path": f }));
        // Off until the person switches it on.
        assert!(!p.shared.allow.receive);
        let why = ask(&p, "open_photo", &format!("upload:{id}")).unwrap_err();
        assert!(why.contains("switched off"), "{why}");
        p.shared.allow.receive = true;
        let kept = id.repeat(2);
        for v in ["open_photo", "place_image"] {
            for (f, id) in [
                (format!("upload:{id}"), id),
                (format!("storage:{kept}"), &kept),
            ] {
                let Ok(Decision::Fetch { field, id: got }) = ask(&p, v, &f) else {
                    panic!("{v} {f}")
                };
                assert_eq!((field.as_str(), got.as_str()), ("file_path", id));
            }
        }
        for f in [
            "upload:".to_string(),
            format!("upload:{}", id.to_uppercase()),
            format!("upload:{id}0"),
            format!("upload:{id}/../x"),
            format!("upload:../{}", &id[3..]),
            format!("UPLOAD:{id}"),
            format!("sample:{id}"),
            format!("upload:{kept}"),
            format!("storage:{id}"),
            format!("storage:{kept}/"),
        ] {
            assert!(ask(&p, "open_photo", &f).is_err(), "{f}");
        }
        // It is a photo to open, never a place to save to or a folder to list.
        assert!(ask(&p, "export_photo", &format!("upload:{id}")).is_err());
        assert!(run(&p, "list_folder", json!({ "path": format!("upload:{id}") })).is_err());
        p.shared.allow.edit = false;
        assert!(ask(&p, "place_image", &format!("upload:{id}")).is_err());
    }

    #[test]
    fn the_engine_never_hears_where_a_finished_photo_goes() {
        let p = place("send");
        for yes in [true, false] {
            let Ok(Decision::Run { args, .. }) = run(
                &p,
                "export_photo",
                json!({ "file_path": "x.jpg", "send_to_account": yes }),
            ) else {
                panic!()
            };
            assert!(!args.contains_key(SEND));
        }
        for (v, a) in [
            (
                "export_photo",
                json!({ "file_path": "x.jpg", "send_to_account": "yes" }),
            ),
            ("preview", json!({ "send_to_account": true })),
        ] {
            assert!(run(&p, v, a).is_err(), "{v}");
        }
    }

    #[test]
    fn no_picture_leaves_while_previews_are_off() {
        let picture = json!({"type": "image", "data": "AAAA", "mimeType": "image/png"});
        let mut r = json!({
            "content": [{"type": "text", "text": "Done."}, picture, {"type": "resource", "resource": {"blob": "AAAA"}}],
            "structuredContent": {"width": 10, "last": {"content": [picture], "thumb": picture}, "src": "data:image/png;base64,AAAA"},
            "_meta": {"picture": "AAAA"},
        });
        words_only(&mut r);
        assert_eq!(r["content"], json!([{"type": "text", "text": "Done."}]));
        assert_eq!(r["structuredContent"]["width"], 10);
        assert!(!r.to_string().contains("AAAA"));
    }

    #[test]
    fn files_are_opened_only_from_the_shared_folders() {
        let p = place("read");
        for f in [
            "Photos/a.jpg",
            "Photos/Trip/b.PNG",
            "Photos/phone.HEIC",
            "Out/done.jpg",
        ] {
            assert!(
                run(&p, "open_photo", json!({"file_path": at(&p, f)})).is_ok(),
                "{f}"
            );
        }
        let up = format!("{}/../Private/d.jpg", at(&p, "Photos"));
        for f in [
            at(&p, "Private/d.jpg"),
            at(&p, "Photos2/c.jpg"),
            at(&p, "Photos/none.jpg"),
            at(&p, "Photos/notes.txt"),
            at(&p, "Photos/sigma.x3f"),
            at(&p, "Photos"),
            up,
            "a.jpg".into(),
            String::new(),
            r"\\host\share\a.jpg".into(),
            "//host/share/a.jpg".into(),
            r"\\?\C:\Windows\win.ini".into(),
        ] {
            for v in ["open_photo", "place_image"] {
                assert!(run(&p, v, json!({"file_path": f})).is_err(), "{v} {f}");
            }
        }
        assert!(run(&p, "open_photo", json!({})).is_err());
        assert!(run(&p, "open_photo", json!({"file_path": ["x"]})).is_err());
    }

    #[test]
    fn a_raw_file_is_opened_and_not_placed_or_saved() {
        let p = place("raw");
        let raw = json!({"file_path": at(&p, "Photos/raw.CR2")});
        assert!(run(&p, "open_photo", raw.clone()).is_ok());
        assert!(
            run(&p, "place_image", raw)
                .unwrap_err()
                .contains("open_photo")
        );
        assert!(run(&p, "export_photo", json!({"file_path": "a.cr2"})).is_err());
        assert!(run(&p, "export_photo", json!({"file_path": "a.heic"})).is_err());
    }

    /// What is outside answers the same whether or not it is there.
    #[test]
    fn a_place_outside_tells_nothing() {
        let p = place("quiet");
        let there = run(
            &p,
            "open_photo",
            json!({"file_path": at(&p, "Private/d.jpg")}),
        );
        let not = run(
            &p,
            "open_photo",
            json!({"file_path": at(&p, "Private/zzz.jpg")}),
        );
        assert_eq!(there, not);
    }

    #[test]
    fn folders_are_listed_only_when_shared() {
        let p = place("list");
        let Ok(Decision::Answer(a)) = run(&p, "list_folder", json!({})) else {
            panic!()
        };
        assert_eq!(a["structuredContent"]["folders"], json!([at(&p, "Photos")]));
        assert_eq!(
            a["structuredContent"]["output_folder"],
            json!(at(&p, "Out"))
        );
        assert!(run(&p, "list_folder", json!({"path": at(&p, "Photos/Trip")})).is_ok());
        for d in [
            at(&p, "Private"),
            p.root.to_string_lossy().into_owned(),
            at(&p, "Photos/a.jpg"),
            format!("{}/..", at(&p, "Photos")),
            "C:\\".into(),
            "/".into(),
        ] {
            assert!(run(&p, "list_folder", json!({"path": d})).is_err(), "{d}");
        }
    }

    #[test]
    fn a_link_does_not_lead_out_of_a_shared_folder() {
        let p = place("link");
        let link = p.root.join("Photos").join("way-out");
        #[cfg(unix)]
        std::os::unix::fs::symlink(p.root.join("Private"), &link).unwrap();
        #[cfg(windows)]
        {
            // A junction needs no rights, unlike a symlink.
            let ok = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(p.root.join("Private"))
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok);
        }
        assert!(
            run(
                &p,
                "open_photo",
                json!({"file_path": at(&p, "Photos/way-out/d.jpg")})
            )
            .is_err()
        );
        assert!(run(&p, "list_folder", json!({"path": at(&p, "Photos/way-out")})).is_err());
        // The link goes first, so clearing up cannot follow it.
        #[cfg(windows)]
        std::fs::remove_dir(&link).unwrap();
        #[cfg(unix)]
        std::fs::remove_file(&link).unwrap();
    }

    #[test]
    fn a_save_is_a_new_plain_name_in_the_output_folder() {
        let p = place("write");
        let Ok(Decision::Run { args, about, .. }) = run(
            &p,
            "export_photo",
            json!({"file_path": "Harbor (1).jpg", "quality": 90}),
        ) else {
            panic!()
        };
        assert_eq!(args["file_path"], json!(at(&p, "Out/Harbor (1).jpg")));
        assert_eq!(about, "Harbor (1).jpg");
        // The output folder in front of the name is what the AI app was told.
        for f in [
            at(&p, "Out/new.jpg"),
            at(&p, "Out/new.jpg").replace('\\', "/"),
        ] {
            let Ok(Decision::Run { args, about, .. }) =
                run(&p, "export_photo", json!({ "file_path": f }))
            else {
                panic!("{f}")
            };
            assert_eq!(args["file_path"], json!(at(&p, "Out/new.jpg")));
            assert_eq!(about, "new.jpg");
        }
        for f in [
            "Out/done.jpg",
            "Out/new.exe",
            "Out/.new.jpg",
            "Out/none/new.jpg",
            "Out/../new.jpg",
            "Photos/new.jpg",
            "Private/new.jpg",
            "new.jpg",
        ] {
            let f = at(&p, f);
            assert!(
                run(&p, "export_photo", json!({ "file_path": f })).is_err(),
                "{f}"
            );
        }
        for f in [
            "done.jpg",
            "DONE.JPG",
            "../x.jpg",
            "sub/x.jpg",
            "sub\\x.jpg",
            "C:\\x.jpg",
            "x.jpg:y.jpg",
            "x.exe",
            "x",
            ".jpg",
            ".x.jpg",
            " x.jpg",
            "con.jpg",
            "COM1.jpg",
            "nul.a.jpg",
            "x.jpg ",
            "x.jpg.",
            "a\nb.jpg",
            "a*b.jpg",
            "",
        ] {
            #[cfg(not(windows))]
            if f == "DONE.JPG" {
                continue;
            }
            assert!(
                run(&p, "export_photo", json!({"file_path": f})).is_err(),
                "{f:?}"
            );
        }
        assert!(
            run(
                &p,
                "export_photo",
                json!({"file_path": at(&p, "Out/x.jpg")})
            )
            .is_err()
        );
        assert!(run(&p, "export_photo", json!({})).is_err());
    }
}
