use super::super::photos::tests::{Account, account, answer, to, trickle};
use super::*;
use crate::connect::tests::{
    fake, holding, linked, signed_in, signed_in_until_now, someone_else, unlinked, unreadable,
};
use std::sync::{Arc, Mutex};
use tokio::io::AsyncReadExt;

const ID: &str = "0123456789abcdef0123456789abcdef";
const OTHER: &str = "ffffffffffffffffffffffffffffffff";
const JPEG: &[u8] = b"\xff\xd8\xff\xe0 the bytes of a photo";

fn says(status: u16, v: &Value) -> Vec<u8> {
    let b = v.to_string();
    answer(status, "", b.len(), b.as_bytes())
}

/// Someone who is signed in to the app at an account with these answers.
async fn person(tag: &str, answers: Vec<Vec<u8>>) -> (Account, ConnectState) {
    let a = account(tag, answers).await;
    let app = signed_in(&a.connect, &["mine"]);
    (a, app)
}

fn asked(v: Value) -> Result<Asked, String> {
    serde_json::from_value(v).map_err(|e| e.to_string())
}

fn in_dir(dir: &Path) -> Vec<String> {
    let all = std::fs::read_dir(dir).unwrap();
    let mut all: Vec<String> = all
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    all.sort();
    all
}

#[test]
fn the_page_may_ask_these_questions_and_no_others() {
    let every = [
        json!({ "do": "summary" }),
        json!({ "do": "list", "offset": 0, "limit": 100, "order": "newest", "trash": true, "album": ID, "search": "boat" }),
        json!({ "do": "ids" }),
        json!({ "do": "photo", "id": ID }),
        json!({ "do": "trash", "ids": [ID] }),
        json!({ "do": "restore", "ids": [ID] }),
        json!({ "do": "remove", "ids": [ID, OTHER] }),
        json!({ "do": "empty-trash" }),
        json!({ "do": "rename", "id": ID, "name": "Boat.jpg" }),
        json!({ "do": "arrange", "ids": [ID], "to": OTHER }),
        json!({ "do": "arrange", "ids": [ID], "from": OTHER }),
        json!({ "do": "album-create", "name": "Best" }),
        json!({ "do": "album-rename", "id": ID, "name": "Best" }),
        json!({ "do": "album-delete", "id": ID }),
        json!({ "do": "settings", "saveExports": false }),
    ];
    for question in every {
        let a = asked(question.clone()).unwrap();
        assert!(a.sound(), "{question}");
        // What is sent on is what was asked, field for field.
        assert_eq!(serde_json::to_value(&a).unwrap(), question);
    }
    for bad in [
        json!({ "do": "link-create", "album": ID }),
        json!({ "do": "" }),
        json!({ "id": ID }),
        // A field that this app does not know may turn the question into another one.
        json!({ "do": "remove", "ids": [ID], "except": [ID] }),
        json!({ "do": "list", "shared": true }),
        json!({ "do": "empty-trash", "before": 7 }),
        json!({ "do": "photo", "id": 7 }),
        json!({ "do": "list", "offset": -1 }),
    ] {
        assert!(asked(bad.clone()).is_err(), "{bad}");
    }
    let many = |n: usize| json!({ "do": "trash", "ids": vec![ID; n] });
    assert!(asked(many(500)).unwrap().sound());
    for bad in [
        many(501),
        many(0),
        json!({ "do": "photo", "id": "../folder" }),
        json!({ "do": "remove", "ids": [ID, "x"] }),
        json!({ "do": "arrange", "ids": [ID], "to": "x" }),
        json!({ "do": "list", "album": "x" }),
        json!({ "do": "album-create", "name": "a".repeat(1001) }),
    ] {
        assert!(!asked(bad.clone()).unwrap().sound(), "{bad}");
    }
}

#[tokio::test]
async fn a_question_goes_with_the_sign_in_of_the_app_and_its_answer_comes_back_as_it_is() {
    let yes = json!({ "ok": true, "changed": 1, "more": { "kept": [1] } });
    let refused = json!({ "ok": false, "error": "name_taken" });
    let (a, app) = person("lib-ask", vec![says(200, &yes), says(200, &refused)]).await;
    let q = asked(json!({ "do": "trash", "ids": [ID] })).unwrap();
    assert_eq!(ask(&app.sign_in(), &q).await, Ok(yes));
    assert_eq!(ask(&app.sign_in(), &q).await, Ok(refused));
    let bad = asked(json!({ "do": "trash", "ids": ["x"] })).unwrap();
    assert_eq!(ask(&app.sign_in(), &bad).await, Err(BAD));
    let seen = a.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].first, "POST /desktop/library HTTP/1.1");
    // Not the computer's own proof: the account takes no question of the page with it.
    assert_eq!((&*seen[0].bearer, &*seen[0].proof), ("Bearer mine", ""));
    let body: Value = serde_json::from_slice(&seen[0].body).unwrap();
    assert_eq!(body, json!({ "do": "trash", "ids": [ID] }));
}

#[tokio::test]
async fn what_goes_wrong_has_a_word_that_the_page_knows() {
    let q = Asked::Summary {};
    let page = says(200, &json!({ "html": "no answer of the library" }));
    for (status, word) in [
        (403, NOT_ALLOWED),
        (429, TRY_AGAIN),
        (500, TRY_AGAIN),
        (503, TRY_AGAIN),
    ] {
        let (_a, app) = person("lib-no", vec![answer(status, "", 0, b"")]).await;
        assert_eq!(ask(&app.sign_in(), &q).await, Err(word), "{status}");
    }
    let (_a, app) = person("lib-odd", vec![page, answer(200, "", 900, b"{}")]).await;
    assert_eq!(ask(&app.sign_in(), &q).await, Err(TRY_AGAIN));
    // Cut off on the way.
    assert_eq!(ask(&app.sign_in(), &q).await, Err(NETWORK));
    let mute = trickle(vec![], vec![]).await;
    let app = signed_in(&mute, &["mine"]);
    let id = tokio::time::timeout(STALL * 5, bytes(&app.sign_in(), ID, "small", 9)).await;
    assert_eq!(id.expect("it ends"), Err(NETWORK));
}

#[tokio::test]
async fn a_sign_in_that_is_not_taken_is_renewed_once_and_then_it_is_over() {
    let q = Asked::Summary {};
    let ok = json!({ "ok": true });
    let no = answer(401, "", 0, b"");
    let (a, _) = person("lib-renew", vec![no.clone(), says(200, &ok)]).await;
    // The keychain holds a newer one by then.
    let app = signed_in(&a.connect, &["old", "new"]);
    assert_eq!(ask(&app.sign_in(), &q).await, Ok(ok));
    let bearers = |a: &Account| -> Vec<String> {
        let seen = a.seen.lock().unwrap();
        seen.iter().map(|s| s.bearer.clone()).collect()
    };
    assert_eq!(bearers(&a), ["Bearer old", "Bearer new"]);

    let (a, _) = person("lib-over", vec![no]).await;
    let app = signed_in(&a.connect, &["old", "new"]);
    assert_eq!(ask(&app.sign_in(), &q).await, Err(SIGNED_OUT));
    assert_eq!(bearers(&a).len(), 2);

    let f = fake().await;
    assert_eq!(ask(&unlinked(&f).0.sign_in(), &q).await, Err(SIGNED_OUT));
    assert_eq!(
        ask(&signed_in_until_now(&f).sign_in(), &q).await,
        Err(SIGNED_OUT)
    );
    // Whoever is signed in still is.
    assert_eq!(ask(&unreadable(&f).sign_in(), &q).await, Err(TRY_AGAIN));
}

#[tokio::test]
async fn the_page_is_the_one_for_this_app_or_none() {
    let good = json!({ "contract": 1, "build": "abc", "html": "<!doctype html>" });
    let answers = vec![
        says(200, &good),
        says(200, &json!({ "contract": 2, "build": "abc", "html": "x" })),
        answer(404, "", 0, b""),
        answer(503, "", 0, b""),
        says(200, &json!({ "contract": 1 })),
    ];
    let (a, app) = person("lib-page", answers).await;
    let came = page(&app).await.unwrap();
    assert_eq!(serde_json::to_value(came).unwrap(), good);
    for word in [OLD_APP, OLD_APP, TRY_AGAIN, TRY_AGAIN] {
        assert_eq!(page(&app).await, Err(word));
    }
    let seen = a.seen.lock().unwrap();
    assert_eq!(seen[0].first, "GET /desktop/photos-page/1 HTTP/1.1");
    // Nobody needs to be signed in for it, and it is not told who asks.
    assert_eq!(seen[0].bearer, "");
}

#[tokio::test]
async fn a_picture_comes_whole_or_not_at_all() {
    let answers = vec![
        answer(200, "", JPEG.len(), JPEG),
        answer(200, "", JPEG.len() + 1, JPEG),
        answer(200, "", JPEG.len(), JPEG),
        answer(404, "", 0, b""),
    ];
    let (a, app) = person("lib-bytes", answers).await;
    let most = JPEG.len() as u64;
    assert_eq!(bytes(&app.sign_in(), ID, "file", most).await.unwrap(), JPEG);
    assert_eq!(
        bytes(&app.sign_in(), ID, "file", most + 1).await,
        Err(NETWORK)
    );
    assert_eq!(
        bytes(&app.sign_in(), ID, "file", most - 1).await,
        Err("too_large")
    );
    assert_eq!(
        bytes(&app.sign_in(), ID, "small", most).await,
        Err("not_found")
    );
    assert_eq!(bytes(&app.sign_in(), "../x", "small", most).await, Err(BAD));
    let seen = a.seen.lock().unwrap();
    assert_eq!(seen.len(), 4);
    let first = |part: &str| format!("GET /desktop/library/{ID}/{part} HTTP/1.1");
    assert_eq!(seen[0].first, first("file"));
    assert_eq!(seen[3].first, first("small"));
}

#[tokio::test]
async fn a_small_picture_that_the_page_made_is_given_to_the_photo() {
    let ok = json!({ "ok": true });
    let (a, app) = person("lib-small", vec![says(200, &ok)]).await;
    assert_eq!(set_small(&app.sign_in(), ID, JPEG.to_vec()).await, Ok(ok));
    let huge = [JPEG, &vec![0; MAX_SMALL]].concat();
    for (id, bytes) in [(ID, b"<svg>".to_vec()), (ID, huge), ("x", JPEG.to_vec())] {
        assert_eq!(set_small(&app.sign_in(), id, bytes).await, Err(BAD));
    }
    let seen = a.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    let first = format!("PUT /desktop/library/{ID}/small HTTP/1.1");
    assert_eq!((&seen[0].first, &*seen[0].body), (&first, JPEG));
}

fn photo(a: &Account, name: &str) -> Ready {
    let at = a.out.join(name);
    std::fs::write(&at, JPEG).unwrap();
    stored::ready(&at.to_string_lossy()).ok().unwrap()
}

#[tokio::test]
async fn an_added_photo_brings_its_name_its_hash_and_its_album() {
    let ok = json!({ "ok": true, "id": ID, "already": false });
    let full = json!({ "ok": false, "error": "library_full" });
    let (a, app) = person("lib-add", vec![says(200, &ok), says(200, &full)]).await;
    let photo = photo(&a, "Bäch 1.jpg");
    assert_eq!(add(&app.sign_in(), &photo, Some(OTHER)).await, Ok(ok));
    // Trying again makes no room.
    assert_eq!(add(&app.sign_in(), &photo, None).await, Ok(full));
    let seen = a.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    let first = &seen[0].first;
    let id = first.strip_prefix("PUT /desktop/library/").unwrap();
    assert!(is_id(id.strip_suffix("/file HTTP/1.1").unwrap()), "{first}");
    assert_eq!(seen[0].name, "B%C3%A4ch%201.jpg");
    assert_eq!((&seen[0].hash, &*seen[0].body), (&photo.hash, JPEG));
    assert_eq!((&*seen[0].album, &*seen[1].album), (OTHER, ""));
}

#[tokio::test]
async fn an_added_photo_whose_answer_was_lost_is_sent_again_as_the_same_one() {
    let ok = json!({ "ok": true, "id": ID, "already": false });
    let busy = json!({ "ok": false, "error": "busy" });
    let answers = vec![answer(503, "", 0, b""), says(200, &busy), says(200, &ok)];
    let (a, app) = person("lib-again", answers).await;
    let photo = photo(&a, "a.jpg");
    assert_eq!(add(&app.sign_in(), &photo, None).await, Ok(ok));
    {
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert!(seen.iter().all(|s| s.first == seen[0].first));
    }
    // Not for ever, and not once it is no use.
    let (b, app) = person("lib-down", vec![answer(503, "", 0, b"")]).await;
    assert_eq!(
        add(&app.sign_in(), &photo, None).await,
        Err(TRY_AGAIN.into())
    );
    assert_eq!(b.seen.lock().unwrap().len(), 3);
    let (b, app) = person("lib-forbidden", vec![answer(403, "", 0, b"")]).await;
    assert_eq!(
        add(&app.sign_in(), &photo, None).await,
        Err(NOT_ALLOWED.into())
    );
    assert_eq!(b.seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn saved_photos_go_beside_what_is_in_the_folder() {
    let one = |name: &str| answer(200, name, JPEG.len(), JPEG);
    let answers = vec![
        one("Beach.jpg"),
        one("Beach.jpg"),
        one("..%2F..%2Fcon.PSB"),
        one("run.exe"),
    ];
    let (a, app) = person("lib-save", answers).await;
    std::fs::write(a.out.join("Beach.jpg"), b"before").unwrap();
    let ids = vec![ID.to_string(); 3];
    save_all(&app.sign_in(), &ids, &a.out).await.unwrap();
    let names = in_dir(&a.out);
    assert_eq!(names.len(), 4, "{names:?}");
    assert!(names.contains(&"Beach (2).jpg".into()) && names.contains(&"Beach (3).jpg".into()));
    assert!(names.iter().any(|n| n.ends_with("con.psb")), "{names:?}");
    assert_eq!(std::fs::read(a.out.join("Beach.jpg")).unwrap(), b"before");
    let no = save_all(&app.sign_in(), &ids[..1], &a.out)
        .await
        .unwrap_err();
    assert_eq!(no.code, "unsupported_file");
    assert_eq!(in_dir(&a.out), names);
}

#[tokio::test]
async fn a_file_that_was_made_while_a_photo_came_keeps_its_name() {
    let (a, _) = person("lib-meanwhile", vec![answer(200, "", 0, b"")]).await;
    let first = answer(200, "Beach.jpg", JPEG.len() + 4, JPEG);
    let slow = trickle(first, vec![(STALL * 3 / 10, b"1234")]).await;
    let slow = signed_in(&slow, &["mine"]);
    let (slow, ids) = (slow.sign_in(), [ID.to_string()]);
    let theirs = async {
        while in_dir(&a.out).is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        std::fs::write(a.out.join("Beach.jpg"), b"theirs").unwrap();
    };
    let (saved, ()) = tokio::join!(save_all(&slow, &ids, &a.out), theirs);
    saved.unwrap();
    assert_eq!(in_dir(&a.out), ["Beach (2).jpg", "Beach.jpg"]);
    let read = |n: &str| std::fs::read(a.out.join(n)).unwrap();
    assert_eq!(read("Beach.jpg"), b"theirs");
    assert_eq!(read("Beach (2).jpg"), [JPEG, b"1234"].concat());
}

#[tokio::test]
async fn a_saved_photo_takes_the_place_of_a_file_only_once_it_is_whole() {
    let cut = answer(200, "", JPEG.len() + 5, JPEG);
    let all = answer(200, "", JPEG.len(), JPEG);
    let (a, app) = person("lib-place", vec![cut, all]).await;
    let to = a.out.join("mine.psb");
    std::fs::write(&to, b"before").unwrap();
    let coming = || async { begin(&app.sign_in(), ID, "file", 99).await.ok().unwrap() };
    assert_eq!(write(coming().await, &to).await.unwrap_err().code, NETWORK);
    assert_eq!(std::fs::read(&to).unwrap(), b"before");
    write(coming().await, &to).await.unwrap();
    assert_eq!(std::fs::read(&to).unwrap(), JPEG);
    assert_eq!(in_dir(&a.out), ["mine.psb"]);
    // Nowhere to put it: the app says so in a sentence, since the page has no word for it.
    let nowhere = a.out.join("no").join("a.jpg");
    let no = write(coming().await, &nowhere).await.unwrap_err();
    assert_eq!((no.code, &*no.message), ("error", DISK));
}

#[tokio::test]
async fn a_download_that_stalls_ends_a_slow_one_does_not_and_a_stopped_one_leaves_nothing() {
    let (a, _) = person("lib-stall", vec![answer(200, "", 0, b"")]).await;
    let to = a.out.join("a.jpg");
    let first = answer(200, "a.jpg", JPEG.len() + 4, JPEG);
    // Each piece comes before the wait is over, and all of them take longer than it.
    let every = STALL * 3 / 10;
    let pieces = b"1234".chunks(1).map(|b| (every, b)).collect();
    let slow = signed_in(&trickle(first.clone(), pieces).await, &["mine"]);
    let coming = begin(&slow.sign_in(), ID, "file", 99).await.ok().unwrap();
    write(coming, &to).await.unwrap();
    assert_eq!(std::fs::read(&to).unwrap(), [JPEG, b"1234"].concat());

    let silent = signed_in(&trickle(first.clone(), vec![]).await, &["mine"]);
    let coming = begin(&silent.sign_in(), ID, "file", 99).await.ok().unwrap();
    let ended = tokio::time::timeout(STALL * 5, write(coming, &to)).await;
    assert_eq!(ended.expect("it ends").unwrap_err().code, NETWORK);

    let silent = signed_in(&trickle(first, vec![]).await, &["mine"]);
    let coming = begin(&silent.sign_in(), ID, "file", 99).await.ok().unwrap();
    let cut = tokio::time::timeout(STALL / 2, write(coming, &to)).await;
    assert!(cut.is_err());
    assert_eq!(in_dir(&a.out), ["a.jpg"]);
}

#[test]
fn a_file_that_cannot_go_has_a_word_for_why() {
    let error = |why| refusal(why)["error"].clone();
    assert_eq!(error(NotReady::Kind), "unsupported_file");
    assert_eq!(error(NotReady::Large), "file_too_large");
    assert_eq!(error(NotReady::Unread), "unreadable");
}

#[tokio::test]
async fn an_upload_that_is_stopped_sends_no_more_of_the_photo() {
    const LARGE: usize = 48 * 1024 * 1024;
    let (read, stopped) = (tokio::sync::Notify::new(), tokio::sync::Notify::new());
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    // Takes a little of it, and the rest only once nobody wants it to go any more.
    let arrives = async {
        let (mut sock, _) = listener.accept().await.unwrap();
        let mut tmp = vec![0u8; 64 * 1024];
        let mut all = sock.read(&mut tmp).await.unwrap();
        read.notify_one();
        stopped.notified().await;
        while let Ok(n @ 1..) = sock.read(&mut tmp).await {
            all += n;
        }
        all
    };
    let app = signed_in(&to(&base), &["mine"]);
    let photo = Ready {
        name: "a.jpg".into(),
        bytes: vec![0; LARGE].into(),
        hash: String::new(),
    };
    let account = app.sign_in();
    let stop = async {
        tokio::select! {
            _ = add(&account, &photo, None) => panic!("it was not stopped"),
            _ = async {
                read.notified().await;
                tokio::time::sleep(photos::STALL / 5).await;
            } => {}
        }
        stopped.notify_one();
    };
    let both = async { tokio::join!(arrives, stop).0 };
    let all = tokio::time::timeout(photos::STALL * 20, both).await;
    // What the system had taken already still goes.
    let all = all.expect("the connection ends");
    assert!(all < LARGE / 2, "{all} of {LARGE} went");
}

#[tokio::test]
async fn what_one_person_began_never_goes_to_the_account_of_the_next() {
    let ok = json!({ "ok": true, "id": ID, "already": false });
    let (a, _) = person("lib-next", vec![answer(503, "", 0, b""), says(200, &ok)]).await;
    let app = holding(&a.connect, "mine");
    let photo = photo(&a, "a.jpg");
    let account = app.sign_in();
    let swap = async {
        // The account has it, and gives an answer after which it is sent again.
        while a.seen.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        someone_else(&app, "theirs");
    };
    let (said, ()) = tokio::join!(add(&account, &photo, None), swap);
    assert_eq!(said, Err(SIGNED_OUT.into()));
    // One that waited in the window all the while: its sign-in is asked for by its number.
    let late = app.sign_in_of(account.era());
    let sent = while_signed_in(&late, async { Ok(add(&late, &photo, None).await.unwrap()) });
    assert_eq!(sent.await.unwrap_err().code, SIGNED_OUT);
    // So is that of a chat's turn, for its questions and for the photo it opens.
    let q = Asked::Summary {};
    let turn = app.sign_in_or_now(Some(account.era()));
    assert_eq!(ask(&turn, &q).await, Err(SIGNED_OUT));
    assert_eq!(begin(&turn, ID, "file", 99).await.err(), Some(SIGNED_OUT));
    // A question that was only just asked, and one whose token is refused now.
    assert_eq!(ask(&account, &q).await, Err(SIGNED_OUT));
    assert!(account.refresh("mine").await.is_err());
    {
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].bearer, "Bearer mine");
    }
    // Their own work goes with their own sign-in.
    assert_eq!(ask(&app.sign_in_or_now(None), &q).await, Ok(ok));
    assert_eq!(a.seen.lock().unwrap()[1].bearer, "Bearer theirs");
}

#[tokio::test]
async fn a_photo_on_its_way_ends_with_the_sign_in() {
    let f = fake().await;
    let app = holding(&unlinked(&f).0, "mine");
    let done = while_signed_in(&app.sign_in(), async { Ok(1) }).await;
    assert_eq!(done.ok(), Some(1));

    let arrived = Arc::new(Mutex::new(false));
    let late = arrived.clone();
    let account = app.sign_in();
    let going = while_signed_in(&account, async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        *late.lock().unwrap() = true;
        Ok(())
    });
    let (ended, ()) = tokio::join!(going, async { app.end_work() });
    assert_eq!(ended.unwrap_err().code, SIGNED_OUT);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!*arrived.lock().unwrap());

    // Over between the first look and the work: none of it is done.
    let account = app.sign_in();
    someone_else(&app, "theirs");
    assert!(account.is_over());
    let none = while_signed_in(&account, async { Ok(()) }).await;
    assert_eq!(none.unwrap_err().code, SIGNED_OUT);

    // A sign-in that the server refuses is over for all that goes with it.
    let app = signed_in_until_now(&f);
    let account = app.sign_in();
    assert!(account.access_token().await.is_err());
    assert!(account.is_over());
    // Signed out, and nobody was told in time to stop it.
    let (app, _) = linked(&f).await;
    let account = app.sign_in();
    app.unlink().await.unwrap();
    assert!(account.is_over());
}

#[tokio::test]
async fn a_photo_that_is_gone_does_not_keep_the_others_from_being_saved() {
    let one = |name: &str| answer(200, name, JPEG.len(), JPEG);
    let answers = vec![
        one("a.jpg"),
        answer(404, "", 0, b""),
        one("b.jpg"),
        answer(500, "", 0, b""),
    ];
    let (a, app) = person("lib-some", answers).await;
    let ids = vec![ID.to_string(); 6];
    let why = save_all(&app.sign_in(), &ids, &a.out).await.unwrap_err();
    // The page has no word for it, and an account that is down is not asked for each of the rest.
    assert!(
        why.code == "error"
            && why.message.starts_with("2 of 6 ")
            && why.message.ends_with(&no(TRY_AGAIN).message),
        "{}",
        why.message
    );
    assert_eq!(in_dir(&a.out), ["a.jpg", "b.jpg"]);
    assert_eq!(a.seen.lock().unwrap().len(), 4);
}
