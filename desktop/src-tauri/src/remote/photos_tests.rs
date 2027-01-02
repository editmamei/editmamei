use super::*;
use crate::connect::{Endpoints, KeyringStore};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const ID: &str = "0011223344aabbcc";
const JPEG: &[u8] = b"\xff\xd8\xff\xe0 the bytes of a photo";

/// One request as it arrived.
pub(in crate::remote) struct Seen {
    pub(in crate::remote) first: String,
    pub(in crate::remote) proof: String,
    pub(in crate::remote) bearer: String,
    pub(in crate::remote) name: String,
    from: String,
    pub(in crate::remote) hash: String,
    pub(in crate::remote) album: String,
    pub(in crate::remote) body: Vec<u8>,
}

pub(in crate::remote) struct Account {
    pub(in crate::remote) connect: Arc<ConnectState>,
    pub(in crate::remote) key: DeviceKey,
    pub(in crate::remote) seen: Arc<Mutex<Vec<Seen>>>,
    pub(in crate::remote) out: PathBuf,
}

impl Drop for Account {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.out);
    }
}

pub(in crate::remote) fn answer(status: u16, name: &str, len: usize, body: &[u8]) -> Vec<u8> {
    let head = format!(
        "HTTP/1.1 {status} X\r\nContent-Length: {len}\r\nX-Upload-Filename: {name}\r\nConnection: close\r\n\r\n"
    );
    [head.as_bytes(), body].concat()
}

/// An account that gives these answers, one a request, the last one for good.
pub(in crate::remote) async fn account(tag: &str, answers: Vec<Vec<u8>>) -> Account {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let seen: Arc<Mutex<Vec<Seen>>> = Arc::default();
    let all = seen.clone();
    tokio::spawn(async move {
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (mut buf, mut tmp) = (Vec::new(), [0u8; 4096]);
            let end = loop {
                let n = sock.read(&mut tmp).await.unwrap();
                buf.extend_from_slice(&tmp[..n]);
                if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break p + 4;
                }
            };
            let head = String::from_utf8_lossy(&buf[..end]).into_owned();
            let field = |k: &str| {
                head.lines()
                    .find_map(|l| {
                        l.split_once(": ")
                            .filter(|(n, _)| n.eq_ignore_ascii_case(k))
                    })
                    .map(|(_, v)| v.to_string())
                    .unwrap_or_default()
            };
            let len: usize = field("content-length").parse().unwrap_or(0);
            while buf.len() < end + len {
                let n = sock.read(&mut tmp).await.unwrap();
                buf.extend_from_slice(&tmp[..n]);
            }
            let n = {
                let mut all = all.lock().unwrap();
                all.push(Seen {
                    first: head.lines().next().unwrap().into(),
                    proof: field("x-computer-auth"),
                    bearer: field("authorization"),
                    name: field("x-auth-filename"),
                    from: field("x-made-from"),
                    hash: field("x-photo-hash"),
                    album: field("x-photo-album"),
                    body: buf[end..].to_vec(),
                });
                all.len() - 1
            };
            let _ = sock.write_all(&answers[n.min(answers.len() - 1)]).await;
            let _ = sock.shutdown().await;
        }
    });
    let endpoints = Endpoints::new(&base).unwrap();
    let store = Arc::new(KeyringStore::for_endpoints(&endpoints));
    let out = std::env::temp_dir().join(format!("editmamei-photos-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&out);
    std::fs::create_dir_all(&out).unwrap();
    Account {
        connect: Arc::new(ConnectState::new(endpoints, store)),
        key: DeviceKey::generate().unwrap(),
        seen,
        out: local_path(&out.to_string_lossy()).unwrap(),
    }
}

/// An account that sends these bytes at the first request, then each piece after its wait, and leaves the line open.
pub(in crate::remote) async fn trickle(
    first: Vec<u8>,
    then: Vec<(Duration, &'static [u8])>,
) -> ConnectState {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let _ = sock.write_all(&first).await;
        for (wait, piece) in then {
            tokio::time::sleep(wait).await;
            let _ = sock.write_all(piece).await;
        }
        std::future::pending::<()>().await
    });
    to(&base)
}

/// The service at this address.
pub(in crate::remote) fn to(base: &str) -> ConnectState {
    let endpoints = Endpoints::new(base).unwrap();
    let store = Arc::new(KeyringStore::for_endpoints(&endpoints));
    ConnectState::new(endpoints, store)
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut all: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    all.sort();
    all
}

impl Account {
    pub(in crate::remote) fn me(&self) -> Me<'_> {
        Me {
            connect: &self.connect,
            key: &self.key,
            device: "dev_1",
            user: "u1",
        }
    }
    async fn get(&self) -> Result<PathBuf, String> {
        self.me().get(ID, &self.out).await
    }
    /// What is in the folder for photos from the account.
    fn files(&self) -> Vec<String> {
        let mut all: Vec<String> = std::fs::read_dir(self.out.join(FOLDER))
            .map(|d| {
                d.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        all.sort();
        all
    }
}

pub(in crate::remote) fn claims(proof: &str) -> serde_json::Value {
    use base64::Engine as _;
    let part = proof.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(part)
        .unwrap();
    serde_json::from_slice(&raw).unwrap()
}

#[tokio::test]
async fn a_photo_arrives_byte_for_byte_and_the_request_is_signed_for_it_alone() {
    let a = account("whole", vec![answer(200, "Beach-1.jpg", JPEG.len(), JPEG)]).await;
    let file = a.get().await.unwrap();
    assert_eq!(file, a.out.join(FOLDER).join("Beach-1.jpg"));
    assert_eq!(std::fs::read(&file).unwrap(), JPEG);
    let seen = a.seen.lock().unwrap();
    let path = format!("/desktop/photos/{ID}");
    assert_eq!(seen[0].first, format!("GET {path} HTTP/1.1"));
    let c = claims(&seen[0].proof);
    assert_eq!(
        [&c["iss"], &c["sub"], &c["htm"], &c["htu"], &c["aud"]],
        [
            "dev_1",
            "u1",
            "GET",
            path.as_str(),
            a.connect.origin().as_str()
        ]
    );
}

#[tokio::test]
async fn a_photo_never_takes_the_place_of_another() {
    let a = account("names", vec![answer(200, "a.jpg", JPEG.len(), JPEG)]).await;
    for _ in 0..3 {
        a.get().await.unwrap();
    }
    assert_eq!(a.files(), ["a (2).jpg", "a (3).jpg", "a.jpg"]);
}

#[tokio::test]
async fn a_name_from_outside_is_only_ever_a_name() {
    for (given, made) in [
        ("..%2F..%2Fup.jpg", "_.._up.jpg"),
        ("..%5C..%5Cup.jpg", "_.._up.jpg"),
        ("C%3A%5Cx.jpg", "C__x.jpg"),
        ("x.jpg%3Ahidden.jpg", "x.jpg_hidden.jpg"),
        ("con.jpg", "_con.jpg"),
        ("con.a.jpg", "_con.a.jpg"),
        ("%2Ehidden.jpg", "hidden.jpg"),
        ("%C3%89t%C3%A9.JPG", "\u{c9}t\u{e9}.jpg"),
        ("", "photo.jpg"),
        // Its bytes say what it is.
        ("a.png", "a.jpg"),
        ("a.jpeg", "a.jpeg"),
    ] {
        let a = account("name", vec![answer(200, given, JPEG.len(), JPEG)]).await;
        a.get().await.unwrap();
        assert_eq!(a.files(), [made], "{given}");
        assert_eq!(std::fs::read_dir(&a.out).unwrap().count(), 1);
    }
}

#[tokio::test]
async fn what_is_no_photo_or_not_whole_leaves_nothing_behind() {
    let html = b"<html>this is no photo</html>";
    let avif = b"\0\0\0\x18ftypavif\0\0\0\0mif1avif";
    let raw = b"II*\0 a raw file begins as a TIFF does";
    let sigma = b"FOVb and what follows it";
    for (what, a) in [
        ("html", answer(200, "a.jpg", html.len(), html)),
        ("avif", answer(200, "a.heic", avif.len(), avif)),
        ("no such raw", answer(200, "a.raf", raw.len(), raw)),
        (
            "a raw that is a JPEG",
            answer(200, "a.nef", JPEG.len(), JPEG),
        ),
        ("sigma", answer(200, "a.x3f", sigma.len(), sigma)),
        ("a program", answer(200, "a.exe", JPEG.len(), JPEG)),
        ("empty", answer(200, "a.jpg", 0, b"")),
        ("cut off", answer(200, "a.jpg", JPEG.len() + 1, JPEG)),
        (
            "too large",
            answer(200, "a.jpg", MAX_BYTES as usize + 1, JPEG),
        ),
        ("gone", answer(404, "", 0, b"")),
        ("refused", answer(401, "", 0, b"")),
        // Nobody is followed to another address.
        (
            "sent on",
            b"HTTP/1.1 302 X\r\nLocation: http://127.0.0.1:9/\r\nContent-Length: 0\r\n\r\n"
                .to_vec(),
        ),
    ] {
        let a = account("bad", vec![a]).await;
        assert!(a.get().await.is_err(), "{what}");
        assert!(a.files().is_empty(), "{what}");
    }
}

#[tokio::test]
async fn a_photo_from_a_phone_keeps_its_kind() {
    for (given, made) in [
        ("IMG_1.HEIC", "IMG_1.heic"),
        ("IMG_1.heif", "IMG_1.heif"),
        ("DSC_1.HIF", "DSC_1.hif"),
        ("IMG_1.jpg", "IMG_1.heic"),
    ] {
        for brand in HEIF {
            let mut b = b"\0\0\0\x18ftyp".to_vec();
            b.extend_from_slice(brand);
            b.extend_from_slice(b"\0\0\0\0mif1heic");
            let a = account("phone", vec![answer(200, given, b.len(), &b)]).await;
            a.get().await.unwrap();
            assert_eq!(a.files(), [made], "{given}");
        }
    }
}

#[tokio::test]
async fn a_raw_file_keeps_its_name_when_its_bytes_agree() {
    for (given, made, head) in [
        ("DSC_1.NEF", "DSC_1.nef", &b"MM\0*\0\0\0\x08"[..]),
        ("a.dng", "a.dng", b"II*\0\x08\0\0\0"),
        ("a.CR3", "a.cr3", b"\0\0\0\x18ftypcrx \0\0\0\x01"),
        ("a.RAF", "a.raf", b"FUJIFILMCCD-RAW 0201"),
        ("a.orf", "a.orf", b"IIRO\x08\0\0\0"),
        ("a.rw2", "a.rw2", b"IIU\0\x18\0\0\0"),
        ("a.crw", "a.crw", b"II\x1a\0\0\0HEAPCCDR"),
        ("a.mrw", "a.mrw", b"\0MRM\0\0\0\0"),
    ] {
        let a = account("raw", vec![answer(200, given, head.len(), head)]).await;
        a.get().await.unwrap();
        assert_eq!(a.files(), [made], "{given}");
    }
}

#[test]
fn a_photo_may_weigh_what_the_limit_says_and_not_a_byte_more() {
    let dir = std::env::temp_dir().join(format!("editmamei-photos-size-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let dir = local_path(&dir.to_string_lossy()).unwrap();
    let mut f = New::create(&dir, "a.jpg", JPEG, MAX_BYTES).unwrap();
    f.size = MAX_BYTES - 1;
    assert!(f.write(b"x").is_ok());
    assert!(f.write(b"x").is_err());
    assert_eq!(names_in(&dir).len(), 1);
    drop(f);
    assert!(names_in(&dir).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn stopping_while_it_arrives_leaves_nothing_behind() {
    let a = account("stop", vec![answer(200, "a.jpg", JPEG.len(), JPEG)]).await;
    // It says there is more, and the line stays open.
    let slow = trickle(answer(200, "a.jpg", JPEG.len() + 10, JPEG), vec![]).await;
    let me = Me {
        connect: &slow,
        ..a.me()
    };
    let cut = tokio::time::timeout(Duration::from_millis(500), me.get(ID, &a.out)).await;
    assert!(cut.is_err());
    assert!(a.files().is_empty());
}

#[tokio::test]
async fn an_app_that_ends_while_a_photo_arrives_leaves_no_file_with_its_name() {
    let a = account("ends", vec![answer(200, "a.jpg", JPEG.len(), JPEG)]).await;
    let begun = || {
        let mut new = New::create(&a.out, "a.jpg", JPEG, 99).unwrap();
        new.write(JPEG).unwrap();
        new
    };
    drop(begun());
    assert!(names_in(&a.out).is_empty());
    // Nothing is cleaned up when the app ends at once.
    std::mem::forget(begun());
    let left = names_in(&a.out);
    assert_eq!(left.len(), 1);
    assert!(policy::photo_file_name(&left[0]).is_none(), "{left:?}");
    // What is of no use any more goes at a later start, and nothing else does.
    for other in ["a.part", ".editmamei-1.part", "b.jpg"] {
        std::fs::write(a.out.join(other), b"x").unwrap();
    }
    let later = SystemTime::now() + Duration::from_secs(3600);
    stored::sweep(&a.out, SystemTime::now());
    assert_eq!(names_in(&a.out).len(), 4);
    stored::sweep(&a.out, later);
    assert_eq!(names_in(&a.out), [".editmamei-1.part", "a.part", "b.jpg"]);
}

#[tokio::test]
async fn a_name_that_was_taken_while_the_photo_arrived_keeps_its_file() {
    let a = account("meanwhile", vec![answer(200, "a.jpg", 0, b"")]).await;
    let mut new = New::create(&a.out, "a.jpg", JPEG, 99).unwrap();
    new.write(JPEG).unwrap();
    std::fs::write(a.out.join("a.jpg"), b"theirs").unwrap();
    assert_eq!(new.done().unwrap(), a.out.join("a (2).jpg"));
    assert_eq!(std::fs::read(a.out.join("a.jpg")).unwrap(), b"theirs");
    assert_eq!(std::fs::read(a.out.join("a (2).jpg")).unwrap(), JPEG);
    assert_eq!(names_in(&a.out), ["a (2).jpg", "a.jpg"]);
}

#[tokio::test]
async fn a_folder_that_is_a_link_to_elsewhere_takes_nothing() {
    let a = account("link", vec![answer(200, "a.jpg", JPEG.len(), JPEG)]).await;
    let away = a.out.join("away");
    std::fs::create_dir(&away).unwrap();
    let link = a.out.join(FOLDER);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&away, &link).unwrap();
    #[cfg(windows)]
    {
        // A junction needs no rights, unlike a symlink.
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&away)
            .output()
            .unwrap();
        assert!(made.status.success());
    }
    assert!(a.get().await.is_err());
    assert_eq!(std::fs::read_dir(&away).unwrap().count(), 0);
    assert!(a.seen.lock().unwrap().is_empty());
    // The link goes first, so clearing up cannot follow it.
    #[cfg(windows)]
    std::fs::remove_dir(&link).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(&link).unwrap();
}

/// Sends one file against these answers, with the waits between tries passing by themselves.
async fn put(tag: &str, answers: Vec<u16>) -> (Result<Kept, String>, Vec<Seen>) {
    let a = account(
        tag,
        answers.iter().map(|s| answer(*s, "", 0, b"")).collect(),
    )
    .await;
    let file = a.out.join("\u{c9}t\u{e9} 1.jpg");
    std::fs::write(&file, JPEG).unwrap();
    let r = a.me().put(ID, &file, Some(ID)).await;
    let seen = std::mem::take(&mut *a.seen.lock().unwrap());
    (r, seen)
}

#[tokio::test]
async fn a_finished_photo_is_sent_whole_under_its_name() {
    let (r, seen) = put("send", vec![201]).await;
    assert_eq!(r, Ok(Kept::There));
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].first, format!("PUT /desktop/photos/{ID} HTTP/1.1"));
    assert_eq!(seen[0].name, "%C3%89t%C3%A9%201.jpg");
    assert_eq!(seen[0].from, ID);
    assert_eq!(seen[0].body, JPEG);
    assert_eq!(claims(&seen[0].proof)["htm"], "PUT");
}

#[tokio::test]
async fn a_photo_of_any_size_arrives_as_it_is() {
    let a = account("pieces", vec![answer(201, "", 0, b"")]).await;
    for size in [0, 1, PIECE - 1, PIECE, PIECE + 1, 3 * PIECE + 7] {
        // No two pieces of it are the same.
        let bytes: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
        let file = a.out.join("a.jpg");
        std::fs::write(&file, &bytes).unwrap();
        assert_eq!(a.me().put(ID, &file, None).await, Ok(Kept::There));
        let seen = a.seen.lock().unwrap().pop().unwrap();
        assert!(seen.body == bytes, "{size}");
    }
}

#[tokio::test]
async fn it_says_when_the_storage_is_full() {
    for (said, kept) in [
        (
            &br#"{"source":"upload:x","storage_full":true}"#[..],
            Kept::StorageFull,
        ),
        (br#"{"source":"storage:x"}"#, Kept::There),
        (br#"{"storage_full":"#, Kept::There),
    ] {
        let a = account("full", vec![answer(201, "", said.len(), said)]).await;
        let file = a.out.join("a.jpg");
        std::fs::write(&file, JPEG).unwrap();
        assert_eq!(a.me().put(ID, &file, None).await, Ok(kept));
    }
}

#[tokio::test]
async fn a_computer_that_is_not_in_the_account_is_not_told_to_look_at_its_clock() {
    for (said, why) in [
        (&br#"{"error":"unknown_computer"}"#[..], NOT_IN),
        (br#"{"error":"bad_proof"}"#, "Check that its clock"),
        (b"", "Check that its clock"),
    ] {
        let a = account("why", vec![answer(401, "", said.len(), said)]).await;
        let file = a.out.join("a.jpg");
        std::fs::write(&file, JPEG).unwrap();
        for r in [
            a.get().await.unwrap_err(),
            a.me().put(ID, &file, None).await.unwrap_err(),
        ] {
            assert!(r.contains(why), "{r}");
        }
        assert_eq!(a.seen.lock().unwrap().len(), 2);
    }
}

#[tokio::test]
async fn sending_is_not_tried_again_when_that_is_no_use() {
    for s in [401, 403, 404, 413, 415] {
        let (r, seen) = put("no", vec![s, 201]).await;
        assert!(r.is_err(), "{s}");
        assert_eq!(seen.len(), 1, "{s}");
    }
}

#[tokio::test]
async fn sending_goes_on_after_a_broken_line_with_a_new_proof_each_time() {
    let a = account(
        "again",
        [503, 429, 400, 200].map(|s| answer(s, "", 0, b"")).to_vec(),
    )
    .await;
    let file = a.out.join("a.jpg");
    std::fs::write(&file, JPEG).unwrap();
    for _ in 0..3 {
        assert!(!a.me().put_once(ID, &file, None).await.unwrap_err().1);
    }
    assert_eq!(a.me().put_once(ID, &file, None).await, Ok(Kept::There));
    let gone = a.out.join("gone.jpg");
    assert!(a.me().put_once(ID, &gone, None).await.unwrap_err().1);
    let seen = a.seen.lock().unwrap();
    let one: std::collections::HashSet<String> = seen
        .iter()
        .map(|s| claims(&s.proof)["jti"].to_string())
        .collect();
    assert_eq!(one.len(), 4);
    assert!(seen.iter().all(|s| s.from.is_empty()));
    assert!(seen.iter().all(|s| s.first == seen[0].first));
}

#[test]
fn it_knows_after_a_restart_which_files_came_from_the_account() {
    let dir = std::env::temp_dir().join(format!("editmamei-origins-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (own, a, b) = (
        dir.join("remote-photos.json"),
        dir.join("a.jpg"),
        dir.join("a-edited.jpg"),
    );
    std::fs::write(&a, "x").unwrap();
    std::fs::write(&b, "x").unwrap();
    let mut o = Origins::default();
    assert_eq!(o.of(&own, &a), None);
    o.add(&own, &a, ID, true);
    o.add(&own, &b, ID, false);
    let mut next = Origins::default();
    assert_eq!(next.of(&own, &b).as_deref(), Some(ID));
    assert_eq!(next.of(&own, &dir.join("c.jpg")), None);
    // An edited one is never given for the photo itself, and neither is one the person took away.
    assert_eq!(next.copy(&own, ID), Some(a.clone()));
    std::fs::remove_file(&a).unwrap();
    assert_eq!(next.copy(&own, ID), None);
    for i in 0..MAX_ORIGINS {
        next.add(&own, &dir.join(format!("{i}.jpg")), ID, false);
    }
    assert_eq!(next.all.as_ref().unwrap().len(), MAX_ORIGINS);
    assert_eq!(next.of(&own, &b), None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ids_are_the_accounts_kind_and_never_the_same() {
    let (a, b) = (new_id().unwrap(), new_id().unwrap());
    assert!(
        a.len() == 32
            && a.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    );
    assert_ne!(a, b);
}
