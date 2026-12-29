//! What the account answers, and what the folder takes it for.

use super::*;
use crate::remote::photos::tests::{Account, account, answer, trickle};

const A: &str = "0000000000000000000000000000000a";
const B: &str = "0000000000000000000000000000000b";
const L1: &str = "000000000000000000000000000000c1";
const L2: &str = "000000000000000000000000000000c2";
const ALBUM: &str = "000000000000000000000000000000a1";

/// The answers, each with its status.
async fn told(tag: &str, all: &[(u16, Value)]) -> Account {
    let all = all.iter().map(|(status, v)| {
        let body = v.to_string();
        answer(*status, "", body.len(), body.as_bytes())
    });
    account(&format!("line-{tag}"), all.collect()).await
}

/// Asks as the folder's own thread does.
async fn ask<T: Send + 'static>(a: &Account, f: impl FnOnce(&mut Line) -> T + Send + 'static) -> T {
    // Never to be switched off while it asks.
    let (keep, quit) = watch::channel(false);
    let mut line = Line {
        connect: a.connect.clone(),
        identity: Identity {
            device_id: "dev_1".into(),
            user: "u1".into(),
            key: a.key.to_text(),
            issuer: String::new(),
            relay: String::new(),
            grant_keys: Vec::new(),
            place: Default::default(),
        },
        root: a.out.clone(),
        quit,
        known: None,
        library: None,
    };
    let done = std::thread::spawn(move || f(&mut line));
    while !done.is_finished() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    drop(keep);
    done.join().unwrap()
}

/// What was asked for, each as its first line.
fn asked(a: &Account) -> Vec<String> {
    let seen = a.seen.lock().unwrap();
    seen.iter().map(|s| s.first.clone()).collect()
}

fn page(rev: u64, ids: &[&str], albums: &[&str], next: Option<&str>) -> (u16, Value) {
    let photos: Vec<Value> = ids
        .iter()
        .map(|id| json!({ "id": id, "name": "a.jpg", "bytes": 3, "original": null, "hash": null, "albums": albums, "addedAt": 5, "takenAt": null }))
        .collect();
    let of = |a: &&str| json!({ "id": a, "name": "Coast" });
    let albums: Vec<Value> = albums.iter().map(of).collect();
    (
        200,
        json!({ "rev": rev, "room": 9, "photos": photos, "albums": albums, "next": next }),
    )
}

#[tokio::test]
async fn a_list_is_of_one_moment_or_read_again() {
    let a = told(
        "pages",
        &[
            page(1, &[A], &[ALBUM], Some(A)),
            // Something changed between the two pages.
            page(2, &[], &[], None),
            page(2, &[A], &[ALBUM], Some(A)),
            page(2, &[B], &[ALBUM], None),
            page(2, &[], &[], None),
        ],
    )
    .await;
    let (first, second) = ask(&a, |l| {
        let who = Reader::Silent;
        (l.look(true, &who).unwrap().unwrap(), l.look(false, &who))
    })
    .await;
    assert_eq!(first.photos.keys().collect::<Vec<_>>(), [A, B]);
    assert_eq!((first.photos[A].at, first.room), (5, 9));
    assert_eq!(second, Ok(None));
    let get = |query: &str| format!("GET {PATH}{query} HTTP/1.1");
    let after = format!("?after={A}");
    let all = ["", &after, "", &after, "?known=2"];
    assert_eq!(asked(&a), all.map(get));
}

#[tokio::test]
async fn every_request_says_which_storage_it_is_about() {
    let of = |rev, ids: &[&str], next, library: &str| {
        let (status, mut v) = page(rev, ids, &[], next);
        v["library"] = json!(library);
        (status, v)
    };
    let a = told(
        "library",
        &[
            of(7, &[A], Some(A), L1),
            // Another storage took its place between the two pages.
            of(7, &[], None, L2),
            of(7, &[A], Some(A), L2),
            of(7, &[B], None, L2),
            of(7, &[], None, L2),
            of(7, &[A], None, L2),
            (200, json!({ "ok": true })),
        ],
    )
    .await;
    let (first, second, third) = ask(&a, |l| {
        let known = Reader::Of(L2.into());
        let first = l.look(true, &Reader::New).unwrap().unwrap();
        let second = l.look(false, &known);
        let third = l.look(false, &Reader::New).unwrap().unwrap();
        l.trash(&[A.to_string()]).unwrap();
        (first, second, third)
    })
    .await;
    assert_eq!(first.library.as_deref(), Some(L2));
    assert_eq!((first.photos.len(), third.photos.len()), (2, 1));
    assert_eq!(second, Ok(None));
    let after = format!("?after={A}&library=new");
    let known = format!("?known=7&library={L2}");
    // One that knows of none never says that it has a list.
    let gets = [
        "?library=new",
        &after,
        "?library=new",
        &after,
        &known,
        "?library=new",
    ];
    let mut all = gets.map(|q| format!("GET {PATH}{q} HTTP/1.1")).to_vec();
    all.push(format!("POST {PATH}?library={L2} HTTP/1.1"));
    assert_eq!(asked(&a), all);
}

#[tokio::test]
async fn another_storage_with_the_same_count_is_not_the_one_that_is_known() {
    let of = |library: Option<&str>| {
        let (status, mut v) = page(7, &[], &[], None);
        v["library"] = json!(library);
        (status, v)
    };
    let known = || Reader::Of(L1.into());
    let a = told(
        "count",
        &[
            of(Some(L1)),
            of(Some(L2)),
            of(None),
            (200, json!({ "ok": true })),
        ],
    )
    .await;
    let r = ask(&a, move |l| {
        l.look(true, &known()).unwrap().unwrap();
        let other = l.look(false, &known()).unwrap_err();
        // One that does not say which it is takes nothing back.
        let none = l.look(true, &known()).unwrap().unwrap();
        l.trash(&[A.to_string()]).unwrap();
        (other, none.library)
    })
    .await;
    assert_eq!(r, (Fail::Other, None));
    let last = asked(&a).pop().unwrap();
    assert_eq!(last, format!("POST {PATH}?library={L1} HTTP/1.1"));
}

#[tokio::test]
async fn another_storage_is_told_apart_from_a_plan_without_one() {
    let none = || Fail::Later(photos::NO_STORAGE.into());
    for (tag, status, said, is) in [
        (
            "other",
            403,
            json!({ "error": "other_library" }),
            Fail::Other,
        ),
        ("plan", 403, json!({ "error": "no_plan" }), none()),
        ("bare", 403, json!([]), none()),
        // Only a refusal says so.
        (
            "down",
            503,
            json!({ "error": "other_library" }),
            refused(503),
        ),
    ] {
        let a = told(tag, &[(status, said.clone()), (status, said)]).await;
        let r = ask(&a, |l| {
            (
                l.look(true, &Reader::Of(L1.into())).unwrap_err(),
                l.trash(&[A.to_string()]).unwrap_err(),
            )
        })
        .await;
        assert_eq!(r, (is.clone(), is), "{tag}");
    }
}

#[tokio::test]
async fn an_answer_that_is_no_list_is_never_an_empty_folder() {
    // A photo in an album that is not on the list: the two are not of one moment.
    let mut torn = page(1, &[A], &[ALBUM], None);
    torn.1["albums"] = json!([]);
    for (tag, answer) in [
        ("down", (503, json!({ "error": "x" }))),
        ("moved", (404, json!({}))),
        ("other", (200, json!({ "ok": true }))),
        (
            "photos",
            (200, json!({ "rev": 1, "albums": [], "next": null })),
        ),
        (
            "id",
            (
                200,
                json!({ "rev": 1, "room": 9, "photos": [], "albums": [], "next": null, "library": "a&b" }),
            ),
        ),
        ("torn", torn),
    ] {
        let a = told(tag, &[answer]).await;
        let r = ask(&a, |l| l.look(true, &Reader::New)).await;
        assert!(matches!(r, Err(Fail::Later(_))), "{tag}: {r:?}");
    }
    // One that says so is.
    let a = told("none", &[page(1, &[], &[], None)]).await;
    let none = ask(&a, |l| l.look(true, &Reader::New)).await;
    let none = none.unwrap().unwrap();
    assert!(none.photos.is_empty() && none.albums.is_empty());
}

#[tokio::test]
async fn why_a_file_did_not_go_is_told_apart() {
    let good = json!({ "source": format!("storage:{B}") });
    for (tag, status, said, is) in [
        ("made", 201, good.clone(), Ok(B.to_string())),
        ("there", 200, good, Ok(B.to_string())),
        (
            "full",
            413,
            json!({ "error": "storage_full" }),
            Err(Fail::Full),
        ),
        (
            "large",
            413,
            json!({ "error": "too_large" }),
            Err(Fail::No("refused".into())),
        ),
        ("kind", 415, json!({}), Err(Fail::No("refused".into()))),
        ("later", 503, json!({}), Err(refused(503))),
        (
            "clock",
            401,
            json!({ "error": "bad_proof" }),
            Err(refused(401)),
        ),
        (
            "out",
            401,
            json!({ "error": "unknown_computer" }),
            Err(Fail::Out),
        ),
        // Kept for a day only: nothing the folder can show.
        (
            "day",
            201,
            json!({ "source": "upload:0011223344aabbcc" }),
            Err(refused(200)),
        ),
    ] {
        let a = told(tag, &[(status, said)]).await;
        std::fs::write(a.out.join("a.jpg"), b"\xff\xd8\xff").unwrap();
        let file = std::fs::File::open(a.out.join("a.jpg")).unwrap();
        let was = super::super::shell::state(&file).unwrap();
        let send = move |l: &mut Line, was| {
            l.send(Sending {
                id: A,
                at: &Place::new(None, "a.jpg"),
                was,
                album: None,
                from: None,
                hash: None,
            })
        };
        assert_eq!(ask(&a, move |l| send(l, was)).await, is, "{tag}");
        // Another file by now: it is not sent at all.
        let r = ask(&a, move |l| send(l, (was.0, was.1 + 1))).await;
        assert_eq!((r, a.seen.lock().unwrap().len()), (Err(Fail::Changed), 1));
    }
}

#[tokio::test]
async fn why_a_change_was_not_made_is_told_apart() {
    for (tag, status, said, is) in [
        ("ok", 200, json!({ "ok": true }), Ok(())),
        (
            "no",
            200,
            json!({ "ok": false, "error": "not_found" }),
            Err(Fail::No("not_found".into())),
        ),
        (
            "busy",
            200,
            json!({ "ok": false, "error": "busy" }),
            Err(refused(503)),
        ),
        (
            "never",
            400,
            json!({}),
            Err(Fail::No("invalid_request".into())),
        ),
        ("odd", 200, json!([]), Err(refused(200))),
        ("down", 503, json!({}), Err(refused(503))),
        ("unsure", 401, json!({}), Err(refused(401))),
        (
            "gone",
            401,
            json!({ "error": "unknown_computer" }),
            Err(Fail::Out),
        ),
    ] {
        let a = told(tag, &[(status, said)]).await;
        let r = ask(&a, |l| l.trash(&[A.to_string()])).await;
        assert_eq!(r, is, "{tag}");
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen[0].first, format!("POST {PATH} HTTP/1.1"));
    }
}

#[tokio::test]
async fn a_refusal_that_never_ends_does_not_hold_up_the_folder() {
    let mut a = told("silent", &[(503, json!({}))]).await;
    let first = answer(401, "", 40, b"{");
    a.connect = Arc::new(trickle(first, Vec::new()).await);
    let r = ask(&a, |l| l.read(A, 3, |_| true)).await;
    assert_eq!(r, Err(Fail::Later(UNREACHED.into())));
}
