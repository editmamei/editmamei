//! What an AI app may do on this computer, decided here whatever Connect or the relay sent. `policy.json` (a generated
//! list) names every verb, op and field there is; anything else is refused. A field that names a file is held to the
//! folders the person shared, by its real place on the disk and not its text.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use crate::files::local_path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    /// The person's switch it is under. None: it only looks.
    #[serde(default)]
    needs: Option<Need>,
    /// A second switch it is under.
    #[serde(default)]
    also: Option<Need>,
    /// Ops of it that only look, whatever the switch says.
    #[serde(default)]
    look_ops: Vec<String>,
    /// Ops of it under a second switch.
    #[serde(default)]
    op_needs: HashMap<String, Need>,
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
    /// Fields that list open photos.
    #[serde(default)]
    documents: Vec<String>,
    /// The field that names a second open photo, which the call takes something from. With it, no file has to be read.
    #[serde(default)]
    from: Option<String>,
    /// The field that lists files to read.
    #[serde(default)]
    read_each: Option<String>,
    /// The field that names a folder in place of that list: the photos straight in it.
    #[serde(default)]
    read_folder: Option<String>,
    /// The field that names a folder inside the output folder, for what it makes. Left out: the output folder itself.
    #[serde(default)]
    write_folder: Option<String>,
    /// The same, but the folder is always a new one, with a name of its own when none is given.
    #[serde(default)]
    new_folder: Option<String>,
    /// Numbers that go no higher than this, also when they are left out.
    #[serde(default)]
    most: HashMap<String, u64>,
    /// Fields under a switch of their own.
    #[serde(default)]
    field_needs: HashMap<String, Need>,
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
/// The photos one call may work through.
const MAX_FILES: usize = 200;
/// Several calls in one. The app runs each as a call of its own, held to all that is here, and the engine never sees it:
/// what an engine runs as a step inside another call is not checked there.
pub const STEPS: &str = "run_steps";
const MAX_STEPS: usize = 25;
/// Not run as a step: each may take as long as a call has.
const NO_STEPS: &[&str] = &[STEPS, "batch", "edit_set"];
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
    /// Calls to run one after another, each decided by itself.
    Steps(Steps),
}

#[derive(Debug, PartialEq)]
pub struct Steps {
    pub calls: Vec<(String, Map<String, Value>)>,
    /// Go on after a step that failed.
    pub go_on: bool,
    /// Answer with all that each step said.
    pub full: bool,
}

/// Whether `path` is `folder` or in it. Both must be real paths; compared part by part, so `Photos2` is not in `Photos`.
fn within(path: &Path, folder: &Path) -> bool {
    !folder.as_os_str().is_empty() && path.starts_with(folder)
}

/// `raw` when it only names something, like "Trip" or "Trip/boat.jpg": no drive, no root, no way up.
fn plain_place(raw: &str) -> Option<&Path> {
    let path = Path::new(raw);
    let mut parts = path.components().peekable();
    let plain = parts.peek().is_some() && parts.all(|c| matches!(c, Component::Normal(_)));
    (plain && !raw.contains(':')).then_some(path)
}

/// Where a plain name would be for `folder`: in it, or the folder itself when the name begins with its own.
fn places_of(name: &Path, folder: &Path) -> Vec<PathBuf> {
    let mut parts = name.components();
    let own = parts.next().map(|c| c.as_os_str().to_ascii_lowercase())
        == folder.file_name().map(|n| n.to_ascii_lowercase());
    let mut places = vec![folder.join(name)];
    if own {
        places.push(folder.join(parts.as_path()));
    }
    places
}

/// What a name that is not straight in a shared folder may turn out to be.
#[derive(Clone, Copy, PartialEq)]
enum Wanted {
    Folder,
    Photo,
}

/// How far down a name is looked for, among how many names, and for how long.
const MAX_LOOK_DEPTH: usize = 8;
const MAX_LOOKED_AT: usize = 20_000;
const LOOK_FOR: Duration = Duration::from_secs(2);
/// The places an answer names when there are several.
const MAX_CHOICES: usize = 5;

/// Whether `path` ends with `name`, letter case aside. A photo may be named without its extension.
fn ends_as(path: &Path, name: &Path, wanted: Wanted) -> bool {
    let lower = |p: &std::ffi::OsStr| p.to_string_lossy().to_lowercase();
    let mut have = path.components().rev().map(|c| lower(c.as_os_str()));
    let mut want = name.components().rev().map(|c| lower(c.as_os_str()));
    let last = want.next().unwrap_or_default();
    let first = have.next().is_some_and(|h| {
        h == last
            || wanted == Wanted::Photo
                && opens(&ext_of(path))
                && path.file_stem().is_some_and(|s| lower(s) == last)
    });
    first && want.all(|w| have.next().is_some_and(|h| h == w))
}

/// The places in these folders, however deep, that go by this name, and whether everything was looked at. Links are not
/// followed, and neither they nor hidden names are ever an answer.
fn deeper(name: &Path, folders: &[&PathBuf], wanted: Wanted) -> (Vec<PathBuf>, bool) {
    let until = Instant::now() + LOOK_FOR;
    let mut looked_at = 0;
    let mut found = Vec::new();
    let mut queue: std::collections::VecDeque<(PathBuf, usize)> =
        folders.iter().map(|f| ((*f).clone(), 0)).collect();
    while let Some((folder, depth)) = queue.pop_front() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for e in entries.flatten() {
            looked_at += 1;
            if looked_at > MAX_LOOKED_AT || Instant::now() > until {
                return (found, false);
            }
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_symlink() || e.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let path = e.path();
            let fits = match wanted {
                Wanted::Folder => kind.is_dir(),
                Wanted::Photo => kind.is_file(),
            };
            if fits && ends_as(&path, name, wanted) {
                found.push(path.clone());
            }
            if kind.is_dir() {
                if depth + 1 >= MAX_LOOK_DEPTH {
                    return (found, false);
                }
                queue.push_back((path, depth + 1));
            }
        }
    }
    (found, true)
}

/// One answer for "not there" and "not shared": what is outside the shared folders is not theirs to learn.
const NOT_SHARED: &str = "That is not in a folder this computer shares. list_folder with no path shows what is there, and with find it looks for a name.";

impl Shared {
    /// Like `real_within`, and a name that is further down in a shared folder is found when there is only one of it.
    fn find_within(&self, raw: &str, wanted: Wanted) -> Result<PathBuf, String> {
        let direct = self.real_within(raw);
        let right = |p: &PathBuf| match wanted {
            Wanted::Folder => p.is_dir(),
            Wanted::Photo => p.is_file(),
        };
        let Some(name) = plain_place(raw) else {
            return direct;
        };
        match &direct {
            Ok(p) if right(p) => return direct,
            Err(why) if why != NOT_SHARED => return direct,
            _ => {}
        }
        let readable = self.readable();
        let (places, all) = deeper(name, &readable, wanted);
        let mut found: Vec<PathBuf> = places
            .iter()
            .filter_map(|p| self.real_within(&p.to_string_lossy()).ok())
            .collect();
        found.sort();
        found.dedup();
        match found.len() {
            0 => direct,
            1 if all => Ok(found.remove(0)),
            n => {
                let named: Vec<String> = found
                    .iter()
                    .take(MAX_CHOICES)
                    .map(|p| format!("\n- {}", p.to_string_lossy()))
                    .collect();
                let more = if n > MAX_CHOICES || !all {
                    "\nThere may be more: list_folder with find looks for them."
                } else {
                    ""
                };
                Err(format!(
                    "Nothing was done yet. Say which one, by its full path:{}{more}",
                    named.concat()
                ))
            }
        }
    }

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
        let no = || NOT_SHARED.to_string();
        let readable = self.readable();
        let shared = |p: &Path| {
            let real = local_path(&p.to_string_lossy()).ok()?;
            readable.iter().any(|f| within(&real, f)).then_some(real)
        };
        if let Some(name) = plain_place(raw) {
            let mut found: Vec<PathBuf> = readable
                .iter()
                .flat_map(|f| places_of(name, f))
                .filter_map(|p| shared(&p))
                .collect();
            found.sort();
            found.dedup();
            return match found.len() {
                0 => Err(no()),
                1 => Ok(found.remove(0)),
                _ => Err("More than one shared place has that name. Give the full path, as list_folder gives it.".into()),
            };
        }
        shared(Path::new(raw)).ok_or_else(no)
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

/// Whether a name is one of those that Windows keeps for its devices.
fn is_device(name: &str) -> bool {
    let device = name.split('.').next().unwrap_or("").trim_end();
    ["con", "prn", "aux", "nul", "conin$", "conout$"]
        .iter()
        .any(|r| device.eq_ignore_ascii_case(r))
        || ["com", "lpt"].iter().any(|p| {
            device
                .to_ascii_lowercase()
                .strip_prefix(p)
                .is_some_and(|n| {
                    n.chars().count() == 1 && n.contains(|c| "0123456789¹²³".contains(c))
                })
        })
}

/// Whether every letter of a name is one that a new file or folder may have.
fn is_plain(name: &str) -> bool {
    name.chars()
        .all(|c| c.is_alphanumeric() || " ._-()+,&'".contains(c))
}

/// A folder straight inside the output folder, by its name. `new`: nothing of that name may be there.
fn output_subfolder(raw: &str, output: &Path, new: bool) -> Result<PathBuf, String> {
    let name = name_in_output(raw, output);
    if name.trim().is_empty()
        || name.chars().count() > 80
        || name.starts_with([' ', '.'])
        || name.ends_with([' ', '.'])
        || !is_plain(name)
        || is_device(name)
    {
        return Err("The folder takes a name only, such as \"spring set\". It is made inside the output folder on this computer.".into());
    }
    let at = output.join(name);
    match std::fs::symlink_metadata(&at) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(at),
        // The folder itself, and not a link to one somewhere else.
        Ok(m) if !new && m.is_dir() && local_path(&at.to_string_lossy()).is_ok_and(|r| r == at) => {
            Ok(at)
        }
        _ => Err(
            "There is already something with that name in the output folder. Pick another.".into(),
        ),
    }
}

fn new_file_of(ok: fn(&str) -> bool, raw: &str, output: &Path) -> Result<PathBuf, String> {
    let stem = raw.rsplit_once('.').map_or("", |(s, _)| s);
    if stem.trim().is_empty()
        || raw.chars().count() > 120
        || raw.starts_with([' ', '.'])
        || !is_plain(raw)
        || is_device(stem)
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
        // Windows goes by what stands before the first dot, so a number behind it is not enough.
        s if is_device(s) => format!("_{s}"),
        s => s.into(),
    }
}

/// A name in `dir` that is not taken, as close to `name` as can be, for a photo that can be opened here.
pub fn free_file(name: &str, ext: &str, dir: &Path) -> Option<PathBuf> {
    let stem = plain_stem(name);
    (1..=999).find_map(|n| {
        let n = if n == 1 {
            String::new()
        } else {
            format!(" ({n})")
        };
        new_file_of(opens, &format!("{stem}{n}.{ext}"), dir).ok()
    })
}

/// What a photo of the account may be called as a file here: its own name made plain, with the extension of a photo. None for a
/// name that has no such extension.
pub fn photo_file_name(name: &str) -> Option<String> {
    let ext = ext_of(Path::new(name));
    is_photo(&ext).then(|| format!("{}.{ext}", plain_stem(name)))
}

/// Every extension that a photo of the account may have: the ones that open here, and two more that are only kept.
pub fn is_photo(ext: &str) -> bool {
    opens(ext) || matches!(ext, "psb" | "jpe")
}

/// The extensions a person can add to their account from here.
pub fn addable() -> Vec<&'static str> {
    [OPEN_EXTS, RAW_EXTS].concat()
}

/// Whether this is the extension of a raw camera file that can be opened here.
pub fn is_raw(ext: &str) -> bool {
    raw(ext).is_some()
}

/// The same extension, if it is one of those.
pub fn raw(ext: &str) -> Option<&'static str> {
    RAW_EXTS.iter().copied().find(|r| *r == ext)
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

/// The name of a photo written as if it were one of the account's ("upload:boat.jpg"): it is looked for in the shared
/// folders, like any other.
fn without_account(raw: &str) -> &str {
    match raw.trim().split_once(':') {
        Some(("upload" | "storage", name)) if opens(&ext_of(Path::new(name))) => name,
        _ => raw,
    }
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

/// Whether a call of this verb may change an open photo. A font is drawn beside the photos, and one with lettering in it
/// is only read.
pub fn edits(verb: &str) -> bool {
    verb != "make_font"
        && policy()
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

/// The fields of this verb that list open photos.
pub fn document_lists(verb: &str) -> &'static [String] {
    policy().verbs.get(verb).map_or(&[], |r| &r.documents)
}

/// The field of this verb that names a second open photo.
pub fn from_field(verb: &str) -> Option<&'static String> {
    policy().verbs.get(verb).and_then(|r| r.from.as_ref())
}

/// Whether a call cuts a thing out of a file and does not say which photo it goes into. The one that is open may be of
/// that very file.
pub fn cuts_into_no_photo(verb: &str, args: &Map<String, Value>) -> bool {
    let given = |f: &str| args.get(f).is_some_and(|v| !v.is_null());
    verb == "place_image"
        && !given("document")
        && !given("from_document")
        && (args.get("op") == Some(&Value::from("cut_out")) || given("label") || given("region"))
}

/// Whether a call names open photos in a field of either kind.
pub fn shows_photos(verb: &str, args: &Map<String, Value>) -> bool {
    let given = |f: &String| match args.get(f) {
        Some(Value::Object(o)) => !o.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        _ => false,
    };
    photo_fields(verb)
        .iter()
        .chain(document_lists(verb))
        .any(given)
}

/// Whether a call of a verb that takes a `document` is about none: it looks a way of editing up by its words, lists the
/// skies there are, names several photos in a list, plans a design that does not exist yet, or makes a font from words.
pub fn about_no_photo(verb: &str, args: &Map<String, Value>) -> bool {
    let op = args.get("op").and_then(Value::as_str);
    !args.contains_key("document")
        && match verb {
            "plan_edit" => {
                op == Some("find")
                    || shows_photos(verb, args)
                    || (op == Some("plan")
                        && args.get("job") == Some(&Value::from("design"))
                        && !args.contains_key("documents"))
            }
            "replace_sky" => op == Some("list_skies"),
            // The photo with the lettering is always named: the font tool never takes the one that is open.
            "make_font" => true,
            _ => false,
        }
}

/// Whether an answer of this verb names a photo that it opened or made.
pub fn makes_a_photo(verb: &str) -> bool {
    ["open_photo", "new_canvas", "make_graphic", "edit_set"].contains(&verb)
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

fn none_shared(shared: &Shared) -> Value {
    let output = shared.output.to_string_lossy().into_owned();
    let text = format!(
        "No folder of photos is shared yet. Ask the person to add one under Remote control in Editmamei Desktop.\nSaved files go to: {output}"
    );
    json!({ "content": [{ "type": "text", "text": text }], "structuredContent": { "shared_folders": [], "output_folder": output, "notes": [text] } })
}

/// The rule for a call, when there is such a verb and it has all the fields and the op that the call names.
fn rule_for(verb: &str, args: &Map<String, Value>) -> Result<&'static Rule, String> {
    let rule = policy()
        .verbs
        .get(verb)
        .ok_or("That is not something an AI app may do on this computer.")?;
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
    Ok(rule)
}

/// The name a call saves a font by, as it can be shown.
pub fn saved_font(verb: &str, args: &Map<String, Value>) -> Option<String> {
    (verb == "make_font" && args.get("op") == Some(&json!("save")))
        .then(|| super::place::name(args.get("name")?))
        .flatten()
}

/// The steps of a list, each with a verb, an op and fields there are, so that a slip in the last one is heard of before
/// the first is done.
fn steps(args: &Map<String, Value>) -> Result<Steps, String> {
    let word = |f: &str, other: &str, usual: &str| match args.get(f) {
        None => Ok(false),
        Some(v) if v == usual => Ok(false),
        Some(v) if v == other => Ok(true),
        Some(_) => Err(format!("{f} is {usual} or {other} here.")),
    };
    let list = args.get("steps").and_then(Value::as_array);
    let list = list
        .filter(|l| (1..=MAX_STEPS).contains(&l.len()))
        .ok_or_else(|| format!("steps takes a list of 1 to {MAX_STEPS} calls, like [{{\"tool\": \"crop\", \"args\": {{\"aspect\": \"4:5\"}}}}]."))?;
    let one = |(i, s): (usize, &Value)| {
        let at = |why: String| format!("Step {}: {why} Nothing was done.", i + 1);
        let shape = || at("a step is {\"tool\": a verb, \"args\": its fields}.".into());
        let s = s.as_object().ok_or_else(shape)?;
        let verb = s.get("tool").and_then(Value::as_str).ok_or_else(shape)?;
        if s.keys().any(|k| k != "tool" && k != "args") {
            return Err(shape());
        }
        let args = match s.get("args") {
            None => Map::new(),
            Some(Value::Object(o)) => o.clone(),
            Some(_) => return Err(shape()),
        };
        if NO_STEPS.contains(&verb) {
            return Err(at(format!("{verb} is a call of its own, not a step.")));
        }
        rule_for(verb, &args).map_err(at)?;
        Ok((verb.to_string(), args))
    };
    Ok(Steps {
        calls: list.iter().enumerate().map(one).collect::<Result<_, _>>()?,
        go_on: word("on_error", "continue", "stop")?,
        full: word("return", "full", "summary")?,
    })
}

/// A photo that a list names, by its real place.
fn listed_photo(raw: &str, rule: &Rule, shared: &Shared) -> Result<PathBuf, String> {
    if account_photo(raw).is_some() {
        return Err("Photos of the person's account are opened one at a time with open_photo. This takes photos from the shared folders.".into());
    }
    let real = shared.real_within(raw)?;
    let ext = ext_of(&real);
    if !real.is_file() || !opens(&ext) || (is_raw(&ext) && !rule.raw) {
        return Err("Only photos can be opened from here: .jpg, .png, .webp, .tif, .heic, .psd and raw camera files.".into());
    }
    Ok(real)
}

/// The photos straight in a shared folder, by name.
fn photos_in(raw: &str, rule: &Rule, shared: &Shared) -> Result<Vec<PathBuf>, String> {
    let folder = shared.find_within(raw, Wanted::Folder)?;
    let entries = std::fs::read_dir(&folder).map_err(|_| "That is a file, not a folder.")?;
    // One that leads out of the shared folders is passed over, like a file that is no photo.
    let mut photos: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| listed_photo(&e.path().to_string_lossy(), rule, shared).ok())
        .collect();
    photos.sort_by_key(|p| p.to_string_lossy().to_lowercase());
    photos.dedup();
    Ok(photos)
}

fn switched_off(need: Need) -> String {
    let what = match need {
        Need::Preview => "Seeing previews",
        Need::Edit => "Editing",
        Need::Save => "Saving photos",
    };
    format!(
        "{what} is switched off on this computer. The person can switch it on under Remote control in Editmamei Desktop."
    )
}

/// Decides one call. `Err` is a sentence for the AI app.
pub fn decide(verb: &str, args: &Map<String, Value>, shared: &Shared) -> Result<Decision, String> {
    if serde_json::to_string(args).map_or(true, |s| s.len() > MAX_ARGS) {
        return Err("Those settings are too long.".into());
    }
    let rule = rule_for(verb, args)?;
    if verb == STEPS {
        return steps(args).map(Decision::Steps);
    }
    decide_by(rule, verb, args, shared)
}

fn decide_by(
    rule: &Rule,
    verb: &str,
    args: &Map<String, Value>,
    shared: &Shared,
) -> Result<Decision, String> {
    let op = args.get("op");
    let named = op.and_then(Value::as_str);
    let looks = named.is_some_and(|o| rule.look_ops.iter().any(|l| l == o));
    let own = named.and_then(|o| rule.op_needs.get(o).copied());
    if let Some(need) = [rule.needs, rule.also, own]
        .into_iter()
        .flatten()
        .find(|n| !shared.allow.has(*n))
        && !looks
    {
        return Err(switched_off(need));
    }
    let on = |v: &Value| !matches!(v, Value::Null | Value::Bool(false));
    if let Some((_, need)) = rule
        .field_needs
        .iter()
        .find(|(f, n)| args.get(*f).is_some_and(on) && !shared.allow.has(**n))
    {
        return Err(switched_off(*need));
    }
    if let Some(d) = args.get("document")
        && !is_photo_id(d)
    {
        return Err("document takes an id like \"pc:0\", as open_photo gave it.".into());
    }
    let from = rule.from.as_ref().and_then(|f| args.get(f).map(|d| (f, d)));
    if let Some((f, d)) = from
        && !is_photo_id(d)
    {
        return Err(format!(
            "{f} takes the id of an open photo, like \"pc:0\", as open_photo gave it."
        ));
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
    for f in &rule.documents {
        let good = |v: &Value| {
            v.as_array()
                .is_some_and(|a| a.len() <= MAX_PLACES && a.iter().all(is_photo_id))
        };
        if args.get(f).is_some_and(|v| !good(v)) {
            return Err(format!(
                "{f} takes a list of open photos, like [\"pc:0\", \"pc:1\"], as open_photo gave them."
            ));
        }
    }

    let mut out = args.clone();
    let mut about = op.and_then(Value::as_str).unwrap_or("").to_string();
    // A font that is saved is installed: the person sees which one it was.
    if let Some(font) = saved_font(verb, args) {
        about = format!("save {font}");
    }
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
        // No path, or an empty one: all the shared folders, which the engine knows from its start.
        let Some(raw) = text(f)?.filter(|s| !s.trim().is_empty()) else {
            out.remove(f);
            if shared.folders.is_empty() {
                return Ok(Decision::Answer(none_shared(shared)));
            }
            about = "the shared folders".into();
            continue;
        };
        let real = shared.find_within(raw, Wanted::Folder)?;
        if !real.is_dir() {
            return Err("That is a file, not a folder.".into());
        }
        about = name(&real);
        out.insert(f.clone(), real.to_string_lossy().into());
    }
    for f in &rule.read {
        let raw = match text(f)? {
            Some(raw) => raw,
            None if from.is_some() => {
                out.remove(f);
                continue;
            }
            None => return Err(format!("{f} is needed.")),
        };
        if let Some(id) = account_photo(raw) {
            if !shared.allow.receive {
                return Err("Getting photos from the person's account is switched off on this computer. The person can switch it on under Remote control in Editmamei Desktop.".into());
            }
            return Ok(Decision::Fetch {
                field: f.clone(),
                id: id.into(),
            });
        }
        let real = shared.find_within(without_account(raw), Wanted::Photo)?;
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
    let mut files = None;
    if let Some(f) = &rule.read_each {
        let folder = match &rule.read_folder {
            Some(folder) => text(folder)?.map(|raw| (folder, raw)),
            None => None,
        };
        files = match (args.get(f), folder) {
            (Some(_), Some((folder, _))) => {
                return Err(format!("Give {f} or {folder}, not both."));
            }
            (None, None) => None,
            (None, Some((folder, raw))) => {
                out.remove(folder);
                Some(photos_in(raw, rule, shared)?)
            }
            (Some(v), None) => {
                let list = v.as_array().ok_or_else(|| {
                    format!("{f} takes a list of photos, by the full paths list_folder gave.")
                })?;
                let one = |p: &Value| listed_photo(p.as_str().unwrap_or(""), rule, shared);
                let named = list.iter().take(MAX_FILES + 1).map(one);
                Some(named.collect::<Result<Vec<_>, _>>()?)
            }
        };
        if let Some(files) = &files {
            if files.is_empty() {
                return Err("There are no photos in it.".into());
            }
            if files.len() > MAX_FILES {
                return Err(format!(
                    "That is more than {MAX_FILES} photos. Take a part of them at a time, by name in {f}."
                ));
            }
            about = match files.len() {
                1 => "1 photo".into(),
                n => format!("{n} photos"),
            };
            let paths = files.iter().map(|p| p.to_string_lossy().into());
            out.insert(f.clone(), Value::Array(paths.collect()));
        }
    }
    if let Some((f, new)) = [(&rule.write_folder, false), (&rule.new_folder, true)]
        .into_iter()
        .find_map(|(f, new)| f.as_ref().map(|f| (f, new)))
    {
        if local_path(&shared.output.to_string_lossy()).is_ok_and(|now| now != shared.output) {
            return Err("The output folder on this computer has moved.".into());
        }
        let at = match text(f)?.filter(|s| !s.trim().is_empty()) {
            Some(raw) => Some(output_subfolder(raw, &shared.output, new)?),
            // A call that reads no photos goes on with what an earlier one began.
            None if files.is_none() => None,
            None if new => (1..=999).find_map(|n| {
                output_subfolder(&format!("Photo set {n}"), &shared.output, true).ok()
            }),
            None => Some(shared.output.clone()),
        };
        if let Some(at) = at {
            out.insert(f.clone(), at.to_string_lossy().into());
        }
    }
    for (f, most) in &rule.most {
        let given = args.get(f).map(|v| v.as_u64().unwrap_or(*most));
        out.insert(f.clone(), given.unwrap_or(*most).min(*most).into());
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
        assert_eq!(kept("con"), "_con (unfinished).psd");
        assert_eq!(kept("con.a.jpg"), "_con.a (unfinished).psd");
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
            "actions",
            "relight",
            "make_video",
            "make_sound",
            "report_problem",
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
        assert!(make(json!({ "words": ["Yard Sale"] })).is_ok());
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
    fn a_font_is_drawn_with_edits_on_saved_with_saving_on_and_never_deleted() {
        let p = place("font");
        let font = |allow: Allow, a: Value| {
            let shared = Shared {
                allow,
                ..p.shared.clone()
            };
            decide("make_font", a.as_object().unwrap(), &shared)
        };
        let all = Allow::default();
        let (no_edit, no_save, no_preview) = (
            Allow { edit: false, ..all },
            Allow { save: false, ..all },
            Allow {
                preview: false,
                ..all
            },
        );
        let words = json!({ "op": "draw", "words": "Paper Moon", "styles": [{ "start": "rounded", "soft": 30 }] });
        let photo = json!({ "op": "draw", "document": "pc:3", "whose": "mine" });
        let change = json!({ "op": "change", "font": "f1:B", "style": { "weight": 90 } });
        let save = json!({ "op": "save", "font": "f1:B", "name": "Paper Moon" });
        let list = json!({ "op": "list" });
        for a in [&words, &photo, &change, &save, &list] {
            assert!(font(all, a.clone()).is_ok(), "{a}");
        }
        for a in [&words, &photo, &change, &save] {
            assert!(font(no_edit, a.clone()).is_err(), "{a}");
        }
        assert!(font(no_edit, list.clone()).is_ok());
        assert!(font(no_edit, json!({ "op": "guide" })).is_ok());
        assert!(
            font(no_save, save.clone())
                .unwrap_err()
                .starts_with("Saving")
        );
        // The person sees which font was put on the computer.
        let about = |name: Value| {
            let a = json!({ "op": "save", "font": "f1:B", "name": name });
            match font(all, a) {
                Ok(Decision::Run { about, .. }) => about,
                _ => panic!("not run"),
            }
        };
        assert_eq!(about(json!("Paper Moon")), "save Paper Moon");
        assert_eq!(about(json!(" Mo\u{202e}on\n\u{200b} ")), "save Moon");
        assert_eq!(about(json!("x".repeat(500))).len(), "save ".len() + 60);
        for none in [json!("\u{200b}"), json!(7), Value::Null] {
            assert_eq!(about(none), "save");
        }
        assert!(font(no_save, change).is_ok() && font(no_save, words.clone()).is_ok());
        // The words read in a photo tell what is in it.
        assert!(
            font(no_preview, photo.clone())
                .unwrap_err()
                .starts_with("Seeing")
        );
        assert!(font(no_preview, words.clone()).is_ok());
        for bad in [
            json!({ "op": "delete", "font": "Paper Moon" }),
            json!({ "op": "draw", "document": "ps:3" }),
            json!({ "op": "draw", "document": null }),
            json!({ "op": "draw", "file_path": at(&p, "Photos/a.jpg") }),
            json!({ "op": "save", "font": "f1:B", "name": "x", "output_path": "C:/x.otf" }),
        ] {
            assert!(font(all, bad.clone()).is_err(), "{bad}");
        }
        assert!(!edits("make_font"));
        assert!(!changes("make_font", photo.as_object().unwrap()));
        assert!(about_no_photo("make_font", words.as_object().unwrap()));
        assert!(!about_no_photo("make_font", photo.as_object().unwrap()));
        assert!(names_a_photo("make_font") && !makes_a_photo("make_font"));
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
    fn a_second_open_photo_stands_in_for_the_file() {
        let p = place("second");
        let rule: Rule = serde_json::from_value(json!({
            "needs": "edit",
            "fields": ["label", "file_path", "from_document", "document"],
            "read": ["file_path"],
            "from": "from_document",
        }))
        .unwrap();
        let ask = |a: Value| decide_by(&rule, "place_image", a.as_object().unwrap(), &p.shared);
        let Ok(Decision::Run { args, .. }) =
            ask(json!({ "label": "dog", "from_document": "pc:7", "file_path": null }))
        else {
            panic!("not run")
        };
        assert_eq!(
            Value::Object(args),
            json!({ "label": "dog", "from_document": "pc:7" })
        );
        assert!(ask(json!({ "file_path": at(&p, "Photos/a.jpg") })).is_ok());
        for bad in [
            json!({ "label": "dog" }),
            json!({ "from_document": null }),
            json!({ "from_document": 7 }),
            json!({ "from_document": "ps:7" }),
            json!({ "from_document": at(&p, "Photos/a.jpg") }),
            // A file that is named is held to the shared folders, whatever else is given.
            json!({ "from_document": "pc:7", "file_path": at(&p, "Private/d.jpg") }),
        ] {
            assert!(ask(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_picture_is_placed_or_cut_out_of_another_photo() {
        let p = place("cut-out");
        let photo = at(&p, "Photos/a.jpg");
        for good in [
            json!({ "op": "file", "file_path": photo, "at": [40, 40] }),
            json!({ "file_path": photo }),
            json!({ "op": "cut_out", "label": "dog", "file_path": photo, "document": "pc:1", "shadow": true }),
            json!({ "op": "cut_out", "from_document": "pc:7", "document": "pc:1", "region": { "x": 1, "y": 2, "width": 3, "height": 4 } }),
        ] {
            assert!(run(&p, "place_image", good.clone()).is_ok(), "{good}");
        }
        for bad in [
            json!({ "op": "cut_out", "label": "dog", "document": "pc:1" }),
            json!({ "op": "cut_out", "from_document": photo, "document": "pc:1" }),
            json!({ "op": "cut_out", "from_document": "pc:7", "file_path": at(&p, "Private/d.jpg") }),
            json!({ "op": "paste", "file_path": photo }),
        ] {
            assert!(run(&p, "place_image", bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(
            from_field("place_image").map(String::as_str),
            Some("from_document")
        );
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
            "d.jpg".into(),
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
    fn a_plain_name_is_looked_for_in_the_shared_folders_alone() {
        let p = place("named");
        let opens = |f: &str| run(&p, "open_photo", json!({ "file_path": f }));
        let real = |f: &str| {
            let Ok(Decision::Run { args, .. }) = opens(f) else {
                panic!("{f}")
            };
            args["file_path"].clone()
        };
        for (f, is) in [
            ("a.jpg", "Photos/a.jpg"),
            ("Trip/b.PNG", "Photos/Trip/b.PNG"),
            ("Photos/a.jpg", "Photos/a.jpg"),
            ("photos/Trip/b.PNG", "Photos/Trip/b.PNG"),
            ("done.jpg", "Out/done.jpg"),
        ] {
            assert_eq!(real(f), json!(at(&p, is)), "{f}");
        }
        for d in ["Trip", "Photos", "Photos/Trip"] {
            assert!(run(&p, "list_folder", json!({ "path": d })).is_ok(), "{d}");
        }
        for f in [
            "Private/d.jpg",
            "../Private/d.jpg",
            "Trip/../../Private/d.jpg",
            "Photos/../../Private/d.jpg",
            "/a.jpg",
            "C:a.jpg",
            "a.jpg:stream",
            "Trip",
            "notes.txt",
            "..",
            ".",
        ] {
            assert!(opens(f).is_err(), "{f}");
        }
        assert!(run(&p, "list_folder", json!({ "path": "Private" })).is_err());
        // What is outside answers like what is nowhere.
        assert_eq!(opens("Private/d.jpg"), opens("Nowhere/d.jpg"));
        // A name that two shared places have is not guessed.
        std::fs::copy(p.root.join("Photos/a.jpg"), p.root.join("Out/a.jpg")).unwrap();
        assert!(opens("a.jpg").unwrap_err().contains("More than one"));
        assert!(opens(&at(&p, "Photos/a.jpg")).is_ok());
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
        // With no path the engine looks through what it was started with, and is told of no other place.
        for none in [json!({}), json!({ "path": "" }), json!({ "path": " " })] {
            let Ok(Decision::Run { args, .. }) = run(&p, "list_folder", none) else {
                panic!()
            };
            assert_eq!(Value::Object(args), json!({}));
        }
        let nothing = Shared {
            folders: vec![],
            ..p.shared.clone()
        };
        let Ok(Decision::Answer(a)) = decide("list_folder", &Map::new(), &nothing) else {
            panic!()
        };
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
    fn a_name_further_down_is_found_when_there_is_only_one() {
        let p = place("deeper");
        for d in [
            "Photos/2026/June/Harbor",
            "Photos/2025/Lake",
            "Photos/2026/Lake",
            "Photos/.hid/Attic",
        ] {
            std::fs::create_dir_all(p.root.join(d)).unwrap();
        }
        for f in [
            "Photos/2026/June/Harbor/boat.jpg",
            "Photos/2025/Lake/dock.jpg",
            "Photos/2026/Lake/dock.jpg",
            "Photos/2026/Lake/dock.txt",
            "Photos/.hid/Attic/old.jpg",
        ] {
            std::fs::write(p.root.join(f), "x").unwrap();
        }
        let path_of = |verb: &str, field: &str, raw: &str| {
            run(&p, verb, json!({ field: raw })).map(|d| match d {
                Decision::Run { args, .. } => args[field].as_str().unwrap().to_string(),
                _ => panic!(),
            })
        };
        let folder = |raw: &str| path_of("list_folder", "path", raw);
        let photo = |raw: &str| path_of("open_photo", "file_path", raw);
        assert_eq!(folder("harbor"), Ok(at(&p, "Photos/2026/June/Harbor")));
        assert_eq!(folder("June/Harbor"), Ok(at(&p, "Photos/2026/June/Harbor")));
        for raw in ["boat.jpg", "BOAT", "Harbor/boat.jpg", "harbor/boat"] {
            assert_eq!(
                photo(raw),
                Ok(at(&p, "Photos/2026/June/Harbor/boat.jpg")),
                "{raw}"
            );
        }
        // A file's name behind the word for an added photo is that file, held to the same folders.
        assert_eq!(
            photo("upload:boat.jpg"),
            Ok(at(&p, "Photos/2026/June/Harbor/boat.jpg"))
        );
        for raw in [
            "upload:old.jpg",
            "upload:boat",
            "upload:../boat.jpg",
            "sample:boat.jpg",
        ] {
            assert!(photo(raw).is_err(), "{raw}");
        }
        // Several: the answer names them, and picks none.
        for why in [folder("Lake").unwrap_err(), photo("dock").unwrap_err()] {
            assert!(why.contains(&at(&p, "Photos/2025/Lake")), "{why}");
            assert!(why.contains(&at(&p, "Photos/2026/Lake")), "{why}");
            assert!(!why.contains("dock.txt"), "{why}");
        }
        assert_eq!(
            photo("2025/Lake/dock.jpg"),
            Ok(at(&p, "Photos/2025/Lake/dock.jpg"))
        );
        // Hidden, outside, or only like the end of a name: the same answer as for nothing at all.
        let nowhere = folder("Nowhere").unwrap_err();
        assert_eq!(nowhere, NOT_SHARED);
        for raw in ["Attic", "Private", "arbor", "../Private", "boat.jpg"] {
            assert_eq!(folder(raw).unwrap_err(), nowhere, "{raw}");
        }
        for raw in ["old.jpg", "d.jpg", "oat.jpg", "Private/d.jpg", "Harbor"] {
            assert_eq!(photo(raw).unwrap_err(), nowhere, "{raw}");
        }
    }

    #[test]
    fn small_pictures_need_the_switch_for_previews() {
        let mut p = place("sheet");
        assert!(run(&p, "list_folder", json!({ "sheet": true })).is_ok());
        p.shared.allow.preview = false;
        let why = run(&p, "list_folder", json!({ "sheet": true })).unwrap_err();
        assert!(why.contains("previews is switched off"), "{why}");
        for args in [
            json!({ "sheet": false }),
            json!({ "find": "boat", "page": 2 }),
        ] {
            assert!(run(&p, "list_folder", args).is_ok());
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
        assert!(run(&p, "list_folder", json!({"path": "way-out"})).is_err());
        std::fs::create_dir_all(p.root.join("Private/Safe")).unwrap();
        assert!(run(&p, "list_folder", json!({"path": "Safe"})).is_err());
        assert!(run(&p, "open_photo", json!({"file_path": "d.jpg"})).is_err());
        assert!(run(&p, "open_photo", json!({"file_path": "way-out/d.jpg"})).is_err());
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
        assert!(run(&p, "export_photo", json!({})).is_err());
    }

    /// The arguments the engine would get.
    fn given(p: &Place, verb: &str, args: Value) -> Map<String, Value> {
        match run(p, verb, args) {
            Ok(Decision::Run { args, .. }) => args,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_batch_reads_only_shared_photos_and_writes_only_to_the_output_folder() {
        let p = place("batch");
        let folder = at(&p, "Photos");
        let of = |more: Value| {
            let mut a = json!({ "op": "run", "source_folder": folder });
            for (k, v) in more.as_object().unwrap() {
                a[k] = v.clone();
            }
            a
        };
        let a = given(&p, "batch", of(json!({})));
        // The photos straight in it, by name; the engine is told no folder to look in.
        assert_eq!(
            a["input_files"],
            json!([
                at(&p, "Photos/a.jpg"),
                at(&p, "Photos/phone.HEIC"),
                at(&p, "Photos/raw.CR2")
            ])
        );
        assert!(!a.contains_key("source_folder"));
        assert_eq!(a["output_folder"], json!(at(&p, "Out")));
        assert_eq!(a["chunk_size"], 10);
        for (size, is) in [(3, 3), (10, 10), (11, 10)] {
            let a = given(&p, "batch", of(json!({ "chunk_size": size })));
            assert_eq!(a["chunk_size"], is);
        }
        // A folder by name, inside the output folder: a new one, or one that is there for the calls after the first.
        let named = of(json!({ "output_folder": "spring 4x5" }));
        for _ in 0..2 {
            let a = given(&p, "batch", named.clone());
            assert_eq!(a["output_folder"], json!(at(&p, "Out/spring 4x5")));
            std::fs::create_dir_all(p.root.join("Out/spring 4x5")).unwrap();
        }
        for bad in [
            "../Private",
            "a/b",
            "..",
            ".hidden",
            "con",
            "spring.",
            "done.jpg",
            "x:y",
        ] {
            assert!(
                run(&p, "batch", of(json!({ "output_folder": bad }))).is_err(),
                "{bad}"
            );
        }
        assert!(
            run(
                &p,
                "batch",
                of(json!({ "output_folder": at(&p, "Private") }))
            )
            .is_err()
        );
        for (field, value) in [
            ("input_files", json!([at(&p, "Photos/a.jpg")])),
            ("source_folder", json!(at(&p, "Private"))),
            ("source_folder", json!(at(&p, "Photos2"))),
            ("source_folder", json!(at(&p, "Photos/a.jpg"))),
            ("overwrite", json!(true)),
            ("raw", json!({})),
        ] {
            assert!(
                run(&p, "batch", of(json!({ field: value }))).is_err(),
                "{field}"
            );
        }
        for files in [
            json!([]),
            json!("a.jpg"),
            json!([7]),
            json!([at(&p, "Photos/a.jpg"), at(&p, "Private/d.jpg")]),
            json!([at(&p, "Photos/notes.txt")]),
            json!([at(&p, "Photos/Trip")]),
            json!(["storage:0123456789abcdef0123456789abcdef"]),
        ] {
            let a = json!({ "op": "run", "input_files": files });
            assert!(run(&p, "batch", a).is_err(), "{files}");
        }
        assert!(run(&p, "batch", json!({ "op": "export_action" })).is_err());
    }

    #[test]
    fn a_call_takes_so_many_photos_and_no_more() {
        let p = place("many");
        let trip = p.root.join("Photos/Trip");
        for n in 0..MAX_FILES {
            std::fs::write(trip.join(format!("{n}.jpg")), "x").unwrap();
        }
        let a = json!({ "op": "run", "source_folder": at(&p, "Photos/Trip") });
        assert!(run(&p, "batch", a.clone()).unwrap_err().contains("200"));
        std::fs::remove_file(trip.join("0.jpg")).unwrap();
        let files = given(&p, "batch", a)["input_files"].clone();
        assert_eq!(files.as_array().unwrap().len(), MAX_FILES);
    }

    #[test]
    fn work_on_many_photos_needs_both_edits_and_saving() {
        let mut p = place("both");
        let calls = [
            (
                "batch",
                json!({ "op": "run", "source_folder": at(&p, "Photos") }),
            ),
            ("edit_set", json!({ "op": "refit", "set": "ab12" })),
        ];
        for (edit, save) in [(true, false), (false, true), (false, false)] {
            (p.shared.allow.edit, p.shared.allow.save) = (edit, save);
            for (verb, args) in &calls {
                let why = run(&p, verb, args.clone()).unwrap_err();
                assert!(why.contains("switched off"), "{why}");
            }
            assert!(run(&p, "edit_set", json!({ "op": "status", "set": "ab12" })).is_ok());
        }
    }

    #[test]
    fn a_set_gets_a_folder_that_was_not_there() {
        let p = place("set");
        let start = |out: Option<&str>| {
            let mut a = json!({ "op": "start", "mindset": "romantic", "sources": [at(&p, "Photos/a.jpg"), at(&p, "Photos/raw.CR2")] });
            if let Some(out) = out {
                a["out"] = out.into();
            }
            a
        };
        assert_eq!(
            given(&p, "edit_set", start(Some("Vienna")))["out"],
            json!(at(&p, "Out/Vienna"))
        );
        assert_eq!(
            given(&p, "edit_set", start(None))["out"],
            json!(at(&p, "Out/Photo set 1"))
        );
        for d in ["Vienna", "Photo set 1"] {
            std::fs::create_dir(p.root.join("Out").join(d)).unwrap();
        }
        assert!(run(&p, "edit_set", start(Some("Vienna"))).is_err());
        assert_eq!(
            given(&p, "edit_set", start(None))["out"],
            json!(at(&p, "Out/Photo set 2"))
        );
        // What goes on with a set names no folder and gets none.
        let refit = json!({ "op": "refit", "set": "ab12" });
        assert_eq!(Value::Object(given(&p, "edit_set", refit.clone())), refit);
    }

    #[test]
    fn a_plan_is_of_one_photo_of_several_or_of_none() {
        let p = place("plan");
        let none = |a: Value| about_no_photo("plan_edit", a.as_object().unwrap());
        assert!(none(json!({ "op": "find", "request": "warm" })));
        assert!(none(
            json!({ "op": "review", "documents": ["pc:1", "pc:2"] })
        ));
        assert!(!none(json!({ "op": "review", "documents": [] })));
        assert!(!none(json!({ "op": "plan" })));
        assert!(none(json!({ "op": "plan", "job": "design" })));
        assert!(!none(json!({ "op": "plan", "job": "food" })));
        assert!(!none(json!({ "op": "review", "job": "design" })));
        assert!(!none(
            json!({ "op": "plan", "job": "design", "documents": [] })
        ));
        assert!(!none(
            json!({ "op": "plan", "job": "design", "document": "pc:1" })
        ));
        assert!(!none(json!({ "op": "find", "document": "pc:1" })));
        let skies = |a: Value| about_no_photo("replace_sky", a.as_object().unwrap());
        assert!(skies(json!({ "op": "list_skies" })));
        assert!(!skies(json!({ "op": "replace", "sky": "Blue Sky 002" })));
        for (documents, good) in [
            (json!(["pc:1", "pc:2"]), true),
            (json!(["ps:1", "pc:2"]), false),
            (json!({ "a": "pc:1" }), false),
            (json!("pc:1"), false),
        ] {
            let r = run(
                &p,
                "plan_edit",
                json!({ "op": "review", "documents": documents }),
            );
            assert_eq!(r.is_ok(), good, "{documents}");
        }
        // The list of what was asked goes to the engine as it was written, for one photo and for several.
        let points = json!([{ "goal": "The cup is white", "check": "neutral" }]);
        for photos in [
            json!({ "document": "pc:1" }),
            json!({ "documents": ["pc:1", "pc:2"] }),
        ] {
            let mut plan = photos.as_object().unwrap().clone();
            plan.insert("op".into(), json!("plan"));
            plan.insert("checklist".into(), points.clone());
            assert_eq!(
                given(&p, "plan_edit", Value::Object(plan))["checklist"],
                points
            );
        }
        for op in ["save", "build", "delete", "questions"] {
            assert!(run(&p, "my_mindset", json!({ "op": op, "name": "mine" })).is_err());
        }
        assert!(run(&p, "my_mindset", json!({ "op": "show", "name": "mine" })).is_ok());
    }

    #[test]
    fn a_slip_in_any_step_is_heard_of_before_the_first_is_done() {
        let p = place("steps");
        let good = json!({ "tool": "crop", "args": { "aspect": "4:5" } });
        let steps = |s: Value| run(&p, STEPS, json!({ "steps": [good, s] }));
        let Ok(Decision::Steps(s)) = steps(json!({ "tool": "status" })) else {
            panic!("not steps");
        };
        assert_eq!((s.calls.len(), s.go_on, s.full), (2, false, false));
        for bad in [
            json!({ "tool": "execute_script", "args": { "script": "1" } }),
            json!({ "tool": "run_steps", "args": { "steps": [good] } }),
            json!({ "tool": "batch", "args": { "op": "run" } }),
            json!({ "tool": "edit_set", "args": { "op": "status" } }),
            json!({ "tool": "open_photo", "args": { "raw_setup": {} } }),
            json!({ "tool": "develop", "args": { "op": "open_raw" } }),
            json!({ "tool": "crop", "args": [] }),
            json!({ "tool": "crop", "args": {}, "editor": "gimp" }),
            json!({ "args": {} }),
            json!("crop"),
        ] {
            let why = steps(bad.clone()).unwrap_err();
            assert!(why.starts_with("Step 2: "), "{bad}: {why}");
        }
        for a in [
            json!({}),
            json!({ "steps": [] }),
            json!({ "steps": vec![good.clone(); MAX_STEPS + 1] }),
            json!({ "steps": [good], "on_error": "rollback" }),
            json!({ "steps": [good], "return": "all" }),
            json!({ "steps": [good], "vars": {} }),
        ] {
            assert!(run(&p, STEPS, a.clone()).is_err(), "{a}");
        }
        assert!(run(&p, STEPS, json!({ "steps": vec![good.clone(); MAX_STEPS] })).is_ok());
    }
}
