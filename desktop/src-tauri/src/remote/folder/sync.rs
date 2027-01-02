//! Does what `plan` says, one thing at a time, and remembers each as soon as it is done, so that a stop at any moment
//! leaves nothing that the next look does not put right. What it does it does through `Here` and `There`: the disk and the
//! account.

use std::collections::{BTreeMap, BTreeSet};

use super::plan::{
    Act, Ask, Base, Cloud, Disk, How, Id, Known, KnownDir, Notes, Place, Plan, Why, plan,
};
use super::{Question, question};

/// The folder on this computer.
pub trait Here {
    /// What the account has now. The bytes of any other photo are only here, and stay.
    fn stored(&mut self, cloud: &Cloud);
    fn look(&mut self) -> Result<Disk, String>;
    /// Makes the folder of an album, or marks the ordinary one that has this name.
    fn make_dir(&mut self, album: &str, file: &str) -> Result<(), String>;
    /// Never over something that is there.
    fn rename_dir(&mut self, from: &str, to: &str) -> Result<(), String>;
    /// Whether it went: only an empty one does.
    fn remove_dir(&mut self, file: &str) -> bool;
    /// A file that stands for a photo, with nothing in it yet. `at`: its date, in milliseconds since 1970. When it was
    /// written, as the disk counts.
    fn create(&mut self, id: &str, at: &Place, bytes: u64, taken: i64) -> Result<u64, String>;
    /// Never over something that is there.
    fn rename(&mut self, from: &Place, to: &Place) -> Result<(), String>;
    /// Unless it is not (bytes, written) any more. One that has its bytes goes to where the person can get it back from.
    /// False: there is no such place for it, and it stays.
    fn remove(&mut self, at: &Place, was: (u64, u64)) -> Result<bool, String>;
    /// The file is this photo from now on, and the same as in the account. Unless it is not (bytes, written) any more.
    /// `hash`: what its bytes have to be, looked at while nobody can write to it; false when they are others. None only when
    /// nothing of it is here.
    fn bind(
        &mut self,
        id: &str,
        at: &Place,
        was: (u64, u64),
        hash: Option<&str>,
    ) -> Result<bool, String>;
    /// None while someone writes it, or when it is not (bytes, written) any more.
    fn hash(&mut self, at: &Place, was: (u64, u64)) -> Option<String>;
    /// The same, and None too when it does not say that it is what the account has.
    fn hash_if_clean(&mut self, at: &Place, was: (u64, u64)) -> Option<String>;
}

/// Why the account did not do something.
#[derive(Clone, Debug, PartialEq)]
pub enum Fail {
    /// It understood, and does not do it.
    No(String),
    /// Its storage has no room.
    Full,
    /// The file is not what it was. Look again.
    Changed,
    /// It could not be asked, or did not answer as expected. What to tell the person.
    Later(String),
    /// This computer is not in the account.
    Out,
    /// Nothing more is to be done: the folder is being switched off.
    Stop,
    /// The photos are in another storage than the one that is known. What is known says nothing about it.
    Other,
}

/// Which storage the folder is the same as.
#[derive(Clone, Debug, PartialEq)]
pub enum Reader {
    Of(Id),
    /// Neither it nor any photo is known: whichever it is, nothing can be gone from it.
    New,
    /// Not known, but photos are. The account then gives no list of a storage that took the place of another.
    Silent,
}

impl Reader {
    fn of(base: &Base) -> Self {
        match &base.library {
            Some(id) => Self::Of(id.clone()),
            None if base.photos.is_empty() => Self::New,
            None => Self::Silent,
        }
    }
}

pub struct Sending<'a> {
    pub id: &'a str,
    pub at: &'a Place,
    pub was: (u64, u64),
    pub album: Option<&'a str>,
    /// The photo it is a new version of.
    pub from: Option<&'a str>,
    pub hash: Option<&'a str>,
}

/// The person's photo storage.
pub trait There {
    /// All of it, or None when it is as it was at the last answer.
    fn look(&mut self, again: bool, who: &Reader) -> Result<Option<Cloud>, Fail>;
    /// The id the photo has now: another one when this very file is stored already.
    fn send(&mut self, s: Sending) -> Result<Id, Fail>;
    /// The name it has now.
    fn rename(&mut self, id: &str, name: &str) -> Result<String, Fail>;
    fn rearrange(&mut self, id: &str, from: Option<&str>, to: Option<&str>) -> Result<(), Fail>;
    fn trash(&mut self, ids: &[Id]) -> Result<(), Fail>;
    /// Its id and its name.
    fn new_album(&mut self, name: &str) -> Result<(Id, String), Fail>;
    fn rename_album(&mut self, album: &str, name: &str) -> Result<String, Fail>;
    fn drop_album(&mut self, album: &str) -> Result<(), Fail>;
    fn new_id(&mut self) -> Result<Id, Fail>;
    /// What the bytes of a photo are, for one that came without a hash: all of it is read. `Fail::Changed`: it is not there.
    fn hash(&mut self, id: &str, bytes: u64) -> Result<String, Fail>;
    /// The folder is being switched off: nothing more is begun.
    fn stopped(&self) -> bool;
}

/// What a look came to.
#[derive(Debug, Default)]
pub struct Done {
    pub ask: Option<Ask>,
    pub left: Vec<(Place, Why)>,
    /// Look again soon: something changed, or has to be seen twice.
    pub soon: bool,
    /// Photos that are here or stand for one.
    pub photos: usize,
}

/// How long a photo that went counts, in seconds.
pub const DAY: u64 = 24 * 60 * 60;
/// So many looks in a row a file that cannot go is tried soon again. After that it is at the usual pace, and the person is told.
const TRIES: u32 = 3;

#[derive(Default)]
pub struct Sync {
    pub base: Base,
    notes: Notes,
    /// Every file as it was at the last look.
    last: BTreeMap<Place, (u64, u64)>,
    /// The photos that files said they are then.
    said: BTreeSet<Id>,
    /// The account as it is, for as long as nothing here changed it.
    cloud: Option<Cloud>,
    asked: Option<Ask>,
    /// The time of this look, in seconds since 1970.
    now: u64,
    /// Photos on the list that the account did not give when it was asked for their bytes.
    unread: BTreeSet<Id>,
    /// Files that were to go and could not, and at how many looks in a row.
    held: BTreeMap<Place, u32>,
}

impl Sync {
    pub fn new(base: Base) -> Self {
        Self {
            base,
            ..Self::default()
        }
    }

    /// What waits for an answer. Not always what the last look that went well said: one that failed can have come to another.
    pub fn question(&self) -> Option<Question> {
        question(&self.asked)
    }

    /// The person's answer to `to`, and to nothing else. Yes: they go. No: they come back here, or stay here.
    pub fn answer(&mut self, yes: bool, to: Question, keep: &mut impl FnMut(&Base, bool)) {
        if self.question() != Some(to) {
            return;
        }
        let (ids, here) = match self.asked.take() {
            Some(Ask::Trash(ids)) => (ids, true),
            Some(Ask::Remove(ids)) => (ids, false),
            None => return,
        };
        self.base.open.retain(|id| !ids.contains(id));
        if yes {
            if !here {
                self.base.gone.clear();
            }
            self.notes.agreed.extend(ids);
            keep(&self.base, true);
            return;
        }
        // Nothing is known of them any more. Then one that is gone here is a new photo of the account, and the other way round.
        for id in ids {
            self.base.photos.remove(&id);
        }
        if here {
            // Their folders come back too.
            let missing = &self.notes.missing;
            self.base.dirs.retain(|album, _| !missing.contains(album));
        }
        keep(&self.base, true);
    }

    /// One look at both sides, and all that follows from it. `keep` saves what is known: at once, or (`false`) when it suits,
    /// for what the files themselves say too.
    pub fn round(
        &mut self,
        here: &mut impl Here,
        there: &mut impl There,
        poll: bool,
        now: u64,
        keep: &mut impl FnMut(&Base, bool),
    ) -> Result<Done, Fail> {
        self.now = now;
        // Neither a day old, nor of a day that is still to come, as when the clock was wrong.
        self.base.gone.retain(|_, t| t.abs_diff(now) < DAY);
        let who = Reader::of(&self.base);
        if (poll || self.cloud.is_none())
            && let Some(c) = there.look(self.cloud.is_none(), &who)?
        {
            if let (Reader::Of(known), Some(is)) = (&who, &c.library)
                && known != is
            {
                return Err(Fail::Other);
            }
            if c.library.is_some() && c.library != self.base.library {
                self.base.library = c.library.clone();
                keep(&self.base, true);
            }
            here.stored(&c);
            self.cloud = Some(c);
        }
        for (id, p) in self.cloud.iter().flat_map(|c| &c.photos) {
            // A photo never has other bytes than it had.
            if let (Some(k), Some(hash)) = (self.base.photos.get_mut(id), &p.hash) {
                k.hash.get_or_insert_with(|| hash.clone());
            }
        }
        let mut disk = here.look().map_err(Fail::Later)?;
        for f in &mut disk.files {
            f.steady = self.last.get(&f.at) == Some(&(f.bytes, f.written));
        }
        self.last = disk
            .files
            .iter()
            .map(|f| (f.at.clone(), (f.bytes, f.written)))
            .collect();
        self.said = disk.files.iter().filter_map(|f| f.id.clone()).collect();
        let cloud = self.cloud.clone().expect("it was read above");
        let Plan {
            acts,
            ask,
            open,
            left,
            missing,
            soon,
        } = plan(&self.base, &disk, &cloud, &self.notes);
        self.notes.missing = missing;
        if self.base.open != open {
            self.base.open = open;
            keep(&self.base, true);
        }
        let mut done = Done {
            ask: ask.clone(),
            left,
            soon,
            photos: 0,
        };
        self.asked = ask;
        let mut held = std::mem::take(&mut self.held);
        for act in acts {
            if there.stopped() {
                return Err(Fail::Stop);
            }
            let calm = matches!(act, Act::Weigh { .. });
            let goes = match &act {
                Act::Remove { at, .. } => Some(at.clone()),
                _ => None,
            };
            let r = self.act(act, &cloud, here, there, keep);
            if let (Some(at), Err(Fail::Changed)) = (goes, &r) {
                let tries = held.remove(&at).unwrap_or(0).saturating_add(1);
                self.held.insert(at.clone(), tries);
                if tries >= TRIES {
                    done.left.push((at, Why::InUse));
                    continue;
                }
            }
            done.soon |= !calm;
            match r {
                // The file or the photo is not what it was: the next look sees what it is.
                Ok(()) | Err(Fail::Changed) => {}
                Err(e) => return Err(e),
            }
        }
        done.photos = self.base.photos.len();
        Ok(done)
    }

    fn act(
        &mut self,
        act: Act,
        cloud: &Cloud,
        here: &mut impl Here,
        there: &mut impl There,
        keep: &mut impl FnMut(&Base, bool),
    ) -> Result<(), Fail> {
        // A disk that does not do one thing does not stop the others.
        fn disk<T>(r: Result<T, String>) -> Result<T, Fail> {
            r.map_err(|_| Fail::Changed)
        }
        let now = !matches!(
            act,
            Act::Create { .. }
                | Act::Bind { .. }
                | Act::Weigh { .. }
                | Act::Learn { .. }
                | Act::Forget { .. }
                | Act::ForgetDir { .. }
        );
        match act {
            Act::MakeDir { album, file } => {
                here.make_dir(&album, &file).map_err(Fail::Later)?;
                let name = cloud.albums.get(&album).cloned().unwrap_or(file.clone());
                self.base.dirs.insert(album, KnownDir { file, name });
            }
            Act::RenameDir { album, from, to } => {
                disk(here.rename_dir(&from, &to))?;
                let name = cloud.albums.get(&album).cloned().unwrap_or(to.clone());
                self.base.dirs.insert(album, KnownDir { file: to, name });
            }
            Act::RemoveDir { album, file } => {
                // With something of the person's in it, it stays as a folder of their own.
                here.remove_dir(&file);
                self.base.dirs.remove(&album);
            }
            Act::Create { id, at } => {
                if self.base.photos.contains_key(&id) {
                    return Ok(());
                }
                let p = &cloud.photos[&id];
                let written = here
                    .create(&id, &at, p.bytes, p.at)
                    .map_err(|_| Fail::Changed)?;
                let known = Known {
                    dir: self.album_of(&at),
                    file: at.file,
                    name: p.name.clone(),
                    bytes: p.bytes,
                    written,
                    mine: false,
                    hash: p.hash.clone(),
                    stays: None,
                };
                self.base.photos.insert(id, known);
            }
            Act::Move {
                id,
                from,
                to,
                dir,
                edit,
            } => {
                disk(here.rename(&from, &to))?;
                if let Some(k) = self.base.photos.get_mut(&id) {
                    k.dir = dir;
                    k.stays = None;
                    if !edit || k.file == from.file {
                        k.file = to.file;
                    }
                    if let Some(p) = cloud.photos.get(&id).filter(|_| !edit) {
                        k.name = p.name.clone();
                    }
                }
            }
            Act::Remove { id, at } => {
                let was = self.last.get(&at).copied().unwrap_or_default();
                let went = disk(here.remove(&at, was))?;
                // One that stayed was counted then, and one with a yes does not count.
                let known = self.base.photos.get(&id);
                // The yes was to this once: the account can have it again, and lose it again.
                let agreed = self.notes.agreed.remove(&id);
                if known.is_some_and(|k| k.stays.is_none()) && !agreed {
                    self.base.gone.insert(id.clone(), self.now);
                }
                if went {
                    self.base.photos.remove(&id);
                } else {
                    if let Some(k) = self.base.photos.get_mut(&id) {
                        k.stays = Some(at.clone());
                        // It tells the photo once the file lost its mark.
                        k.hash = k.hash.take().or_else(|| here.hash_if_clean(&at, was));
                    }
                    self.notes.refused.insert(at, (was.0, was.1, Why::NoBin));
                }
            }
            Act::Check {
                id,
                at,
                bytes,
                written,
            } => {
                let same = match self.hash_of(&id, bytes, cloud, there)? {
                    Some(hash) => here
                        .bind(&id, &at, (bytes, written), Some(&hash))
                        .map_err(|_| Fail::Changed)?,
                    None => false,
                };
                if let Some(k) = self.base.photos.get_mut(&id).filter(|_| !same) {
                    k.written = 0;
                }
            }
            Act::Weigh {
                id,
                at,
                bytes,
                written,
            } => {
                let hash = here.hash_if_clean(&at, (bytes, written));
                if let Some(k) = self.base.photos.get_mut(&id) {
                    k.hash = hash;
                }
            }
            Act::Bind {
                id,
                at,
                bytes,
                written,
            } => disk(here.bind(&id, &at, (bytes, written), None).map(|_| ()))?,
            Act::Send {
                at,
                bytes,
                written,
                dir,
                from,
                how,
            } => {
                return self.send(
                    at,
                    (bytes, written),
                    dir,
                    from,
                    how,
                    cloud,
                    here,
                    there,
                    keep,
                );
            }
            Act::Rename { id, name } => {
                self.cloud = None;
                let now = match there.rename(&id, &name) {
                    Ok(now) => now,
                    // The file keeps the name it was given here.
                    Err(Fail::No(_)) => match cloud.photos.get(&id) {
                        Some(p) => p.name.clone(),
                        None => return Ok(()),
                    },
                    Err(e) => return Err(e),
                };
                if let Some(k) = self.base.photos.get_mut(&id) {
                    (k.file, k.name) = (name, now);
                }
            }
            Act::Rearrange { id, from, to } => {
                self.cloud = None;
                match there.rearrange(&id, from.as_deref(), to.as_deref()) {
                    Ok(()) => {}
                    // The photo or the album went meanwhile: the next look sees which.
                    Err(Fail::No(_)) => return Ok(()),
                    Err(e) => return Err(e),
                }
                if let Some(k) = self.base.photos.get_mut(&id) {
                    k.dir = to;
                }
            }
            Act::Trash { ids } => {
                self.cloud = None;
                for some in ids.chunks(500) {
                    match there.trash(some) {
                        Ok(()) | Err(Fail::No(_)) => {}
                        Err(e) => return Err(e),
                    }
                    for id in some {
                        self.base.photos.remove(id);
                        self.base.old.remove(id);
                        self.notes.agreed.remove(id);
                    }
                    keep(&self.base, true);
                }
            }
            Act::NewAlbum { file } => {
                self.cloud = None;
                // Another album may have its name: this one gets a number, and the folder keeps the name it has.
                let numbered = (2..=9).map(|n| format!("{file} ({n})"));
                for name in std::iter::once(file.clone()).chain(numbered) {
                    match there.new_album(&name) {
                        Ok((album, name)) => {
                            here.make_dir(&album, &file).map_err(Fail::Later)?;
                            self.base.dirs.insert(album, KnownDir { file, name });
                            keep(&self.base, true);
                            return Ok(());
                        }
                        Err(Fail::No(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
                self.notes.no_album.insert(file);
            }
            Act::RenameAlbum { album, name } => {
                self.cloud = None;
                let now = match there.rename_album(&album, &name) {
                    Ok(now) => now,
                    // Another album has it: the folder keeps its name, and the album its own.
                    Err(Fail::No(_)) => match cloud.albums.get(&album) {
                        Some(n) => n.clone(),
                        None => return Ok(()),
                    },
                    Err(e) => return Err(e),
                };
                self.base.dirs.insert(
                    album,
                    KnownDir {
                        file: name,
                        name: now,
                    },
                );
            }
            Act::DropAlbum { album } => {
                self.cloud = None;
                match there.drop_album(&album) {
                    Ok(()) | Err(Fail::No(_)) => self.base.dirs.remove(&album),
                    Err(e) => return Err(e),
                };
            }
            Act::Learn { id, known } => {
                self.base.photos.insert(id, known);
            }
            Act::Forget { id } => {
                self.base.photos.remove(&id);
            }
            Act::ForgetDir { album } => {
                self.base.dirs.remove(&album);
            }
        }
        keep(&self.base, now);
        Ok(())
    }

    /// The album whose folder this is in.
    fn album_of(&self, at: &Place) -> Option<Id> {
        let dir = at.dir.as_deref()?;
        let (album, _) = self.base.dirs.iter().find(|(_, d)| d.file == dir)?;
        Some(album.clone())
    }

    /// What the bytes of a known photo are. The account is asked for them when nobody knows, once.
    fn hash_of(
        &mut self,
        id: &Id,
        bytes: u64,
        cloud: &Cloud,
        there: &mut impl There,
    ) -> Result<Option<String>, Fail> {
        let Some(k) = self.base.photos.get_mut(id) else {
            return Ok(None);
        };
        if k.hash.is_none() && cloud.photos.get(id).is_some_and(|p| p.bytes == bytes) {
            match there.hash(id, bytes) {
                Ok(hash) => k.hash = Some(hash),
                // On the list twice and not to be had: what is here counts as something else, so that it is kept.
                Err(Fail::Changed) if !self.unread.insert(id.clone()) => {}
                Err(e) => {
                    self.cloud = None;
                    return Err(e);
                }
            }
        }
        Ok(k.hash.clone())
    }

    #[allow(clippy::too_many_arguments)]
    fn send(
        &mut self,
        at: Place,
        was: (u64, u64),
        dir: Option<Id>,
        from: Option<Id>,
        how: How,
        cloud: &Cloud,
        here: &mut impl Here,
        there: &mut impl There,
        keep: &mut impl FnMut(&Base, bool),
    ) -> Result<(), Fail> {
        let hash = here.hash(&at, was).ok_or(Fail::Changed)?;
        if let Some(id) = &from {
            self.hash_of(id, was.0, cloud, there)?;
        }
        let is = |id: &Id| cloud.photos.get(id).and_then(|p| p.hash.as_ref()) == Some(&hash);
        let known = |name: String, mine: bool| Known {
            dir: dir.clone(),
            file: at.file.clone(),
            name,
            bytes: was.0,
            written: was.1,
            mine,
            hash: Some(hash.clone()),
            stays: None,
        };
        let was_sent =
            |id: &Id| self.base.photos.get(id).and_then(|k| k.hash.as_ref()) == Some(&hash);
        if let Some(id) = from.as_ref().filter(|id| is(id) || was_sent(id)) {
            // Saved again without a change.
            let mine = matches!(how, How::Version { mine: true });
            let name = self
                .base
                .photos
                .get(id)
                .map_or(at.file.clone(), |k| k.name.clone());
            if here.bind(id, &at, was, Some(&hash)) != Ok(true) {
                return Err(Fail::Changed);
            }
            let dir = self.base.photos.get(id).and_then(|k| k.dir.clone());
            let file = self
                .base
                .photos
                .get(id)
                .map_or(at.file.clone(), |k| k.file.clone());
            self.base.photos.insert(
                id.clone(),
                Known {
                    dir,
                    file,
                    ..known(name, mine)
                },
            );
            keep(&self.base, true);
            return Ok(());
        }
        // This very file is stored already: it was here before, or was sent and its answer never came.
        let taken = |id: &Id| {
            self.base.photos.contains_key(id)
                || self.base.old.contains(id)
                || self.said.contains(id)
        };
        let twin = cloud
            .photos
            .keys()
            .find(|id| is(id) && !taken(id))
            .map(|id| (id, &cloud.photos[id]));
        let (id, name) = if let Some((id, p)) = twin {
            (id.clone(), p.name.clone())
        } else {
            // A second file with the same bytes is a photo of its own, which the account would take for the first one.
            let copy = cloud.photos.keys().any(is);
            let mut refuse = |why| self.notes.refused.insert(at.clone(), (was.0, was.1, why));
            if was.0 > cloud.room {
                refuse(Why::NoRoom);
                return Ok(());
            }
            let new = there.new_id()?;
            let sending = Sending {
                id: &new,
                at: &at,
                was,
                album: dir.as_deref(),
                from: from.as_deref(),
                hash: (!copy).then_some(hash.as_str()),
            };
            self.cloud = None;
            match there.send(sending) {
                // It took it for one that was sent just now. The next look sees that one, and sends this one as its own.
                Ok(id) if self.base.photos.contains_key(&id) && !copy => return Err(Fail::Changed),
                Ok(id) if self.base.photos.contains_key(&id) => {
                    refuse(Why::Refused);
                    return Ok(());
                }
                Ok(id) => (id, at.file.clone()),
                Err(Fail::Full) => {
                    refuse(Why::NoRoom);
                    return Ok(());
                }
                Err(Fail::No(_)) => {
                    refuse(Why::Refused);
                    return Ok(());
                }
                Err(e) => return Err(e),
            }
        };
        if let Some(from) = from {
            self.base.photos.remove(&from);
            if how == (How::Version { mine: true }) {
                self.base.old.insert(from);
            }
        }
        let mine = matches!(how, How::Version { .. });
        self.base.photos.insert(id.clone(), known(name, mine));
        // Before the file is marked: a mark that is missing is made up for at the next look, a photo nobody knows of is not.
        keep(&self.base, true);
        // Without a mark too when it was written to since it was sent.
        match here.bind(&id, &at, was, Some(&hash)) {
            Ok(true) => Ok(()),
            _ => Err(Fail::Changed),
        }
    }

    /// Room may have been made, or a name come free: what was refused is tried again.
    pub fn again(&mut self) {
        self.notes.refused.clear();
        self.unread.clear();
        self.notes.no_album = BTreeSet::new();
    }
}
