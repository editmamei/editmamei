//! What this computer is in the person's account. An account has several computers with its photos, and one of them has
//! remote control. Another computer can take that over, or the person can take this one out, while this app does not run:
//! so a computer that is refused asks why, with its own key, and says that instead of guessing.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;

use super::link::End;
use super::photos::{Me, NOT_IN, UNREACHED, is_out};
use super::stored;
use crate::connect::ConnectState;

const PATH: &str = "/desktop/devices/self";
const ASK: Duration = Duration::from_secs(20);
/// The most an answer may weigh.
const MAX: usize = 64 * 1024;
/// The longest name of a computer that is shown.
const NAME: usize = 60;

pub const ELSEWHERE: &str =
    "Another of your computers took over Remote control. To use it here again, turn it on here.";
/// At a start by itself, which knows only that this computer does not have it.
pub const NOT_HERE: &str =
    "Remote control is not on for this computer in your account. Turn it on here to use it.";
pub const TAKEN_OUT: &str =
    "This computer is not in your account any more. To use it again, turn it on here and sign in.";

/// As it was last heard. An entry that does not say it has remote control.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    #[default]
    Remote,
    /// In the account for its photos: another computer has remote control, or none.
    Photos,
    /// Not in the account. The key is kept, for when the person adds this computer again.
    Out,
}

/// What the account says about this computer.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Standing {
    In(Role),
    /// It could not check who is asking: the clock or the key here is wrong.
    Clock,
    /// It did not say.
    Unsure,
}

fn read(status: u16, said: &Value) -> Standing {
    match (status, said["remote"].as_bool()) {
        (200, Some(true)) => Standing::In(Role::Remote),
        (200, Some(false)) => Standing::In(Role::Photos),
        (401, _) if is_out(status, said) => Standing::In(Role::Out),
        (401, _) if said["error"] == "bad_proof" => Standing::Clock,
        _ => Standing::Unsure,
    }
}

pub async fn standing(me: &Me<'_>) -> Standing {
    let Ok(ask) = me.ask_at(reqwest::Method::GET, PATH, "") else {
        return Standing::Unsure;
    };
    let Ok(res) = ask.timeout(ASK).send().await else {
        return Standing::Unsure;
    };
    let status = res.status().as_u16();
    let said = stored::body(res, MAX).await;
    let said = said.and_then(|b| serde_json::from_slice(&b).ok());
    read(status, &said.unwrap_or_default())
}

pub const ANOTHERS: &str = "This computer is in another Editmamei account than the one you are signed in to, so its cloud photos are not shown. To use your own here, sign out on the Account page and take this computer out of the account there. Then sign in again and add it to yours.";
const NOT_CHECKED: &str = "Editmamei could not check whose cloud photos these are. Try again.";

/// Whether a sign-in to the app is of the person whose account this computer is in.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Whose {
    Theirs,
    Anothers,
    /// The sign-in is over.
    Ended,
}

/// `token`: the sign-in, sent beside this computer's own proof.
async fn whose(me: &Me<'_>, token: &str) -> Result<Whose, String> {
    let ask = me.ask_at(reqwest::Method::GET, PATH, "")?;
    let res = ask.bearer_auth(token).timeout(ASK).send().await;
    let res = res.map_err(|_| UNREACHED.to_string())?;
    let status = res.status().as_u16();
    let said = stored::body(res, MAX).await;
    let said: Value = said
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    match (status, said["same"].as_bool()) {
        (200, Some(true)) => Ok(Whose::Theirs),
        (200, Some(false)) => Ok(Whose::Anothers),
        // A Connect that does not compare them.
        (200, None) if said["remote"].is_boolean() && said.get("same").is_none() => {
            Ok(Whose::Theirs)
        }
        (401, _) if said["error"] == "invalid_token" => Ok(Whose::Ended),
        (401, _) if is_out(status, &said) => Err(NOT_IN.into()),
        _ => Err(NOT_CHECKED.into()),
    }
}

/// What an answer is about: this computer in its account, and one sign-in.
fn about(me: &Me<'_>, token: &str) -> [u8; 32] {
    Sha256::digest(format!("{}\n{}\n{token}", me.device, me.user)).into()
}

/// The last answer, for as long as the sign-in and this computer are the ones it was about.
#[derive(Default)]
pub struct Checked(tokio::sync::Mutex<Option<([u8; 32], bool)>>);

impl Checked {
    /// The photos of the account are only for the person it belongs to: the app keeps its sign-in apart from what this
    /// computer is in, and someone else may have signed in since. `app`: the sign-in. Without one the photos are nobody's to see:
    /// the window can go on showing a page for a while after a sign-in ended. Not to be dropped half way: it may renew the sign-in.
    pub async fn theirs(&self, me: &Me<'_>, app: &ConnectState) -> Result<(), String> {
        // A build for a test server has its sign-in elsewhere: the two cannot be compared, and the token is not that server's.
        if app.origin() != me.connect.origin() {
            return Ok(());
        }
        // One at a time: the others find the answer.
        let mut last = self.0.lock().await;
        let mut token = app.access_token().await?;
        let known = last.filter(|(of, _)| *of == about(me, &token));
        let same = if let Some((_, same)) = known {
            same
        } else {
            let mut is = whose(me, &token).await?;
            if is == Whose::Ended {
                token = app.refresh(Some(&token)).await?;
                is = whose(me, &token).await?;
            }
            if is == Whose::Ended {
                return Err(NOT_CHECKED.into());
            }
            *last = Some((about(me, &token), is == Whose::Theirs));
            is == Whose::Theirs
        };
        if same { Ok(()) } else { Err(ANOTHERS.into()) }
    }
}

/// The relay did not let this computer in, or sent it away. `Err`: it is over, and why. Else what it counts as: the relay
/// can be a moment behind the account, and a clock can be wrong for a moment, so both are tried again.
pub fn weigh(end: End, standing: Standing) -> Result<End, &'static str> {
    match standing {
        Standing::In(Role::Photos) => Err(ELSEWHERE),
        Standing::In(Role::Out) => Err(TAKEN_OUT),
        Standing::In(Role::Remote) | Standing::Clock => Ok(End::Unknown),
        Standing::Unsure => Ok(end),
    }
}

/// Signs that are not seen, and can turn the words around them the other way.
fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{e0000}'..='\u{e007f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// The name of a computer as the account has it, or None where that is no name.
pub fn name(v: &Value) -> Option<String> {
    let name: String = v.as_str()?.chars().filter(|c| !is_hidden(*c)).collect();
    let name: String = name.trim().chars().take(NAME).collect();
    (!name.is_empty()).then_some(name)
}

/// What adding this computer did to others. `said`: the account's answer.
pub fn others(said: &Value) -> Option<String> {
    let replaced = name(&said["replaced"])
        .map(|n| format!("This computer has remote control now, and \"{n}\" does not."));
    let dropped = name(&said["dropped"]).map(|n| {
        format!("Your account had no room for one more computer, so \"{n}\" was taken out of it.")
    });
    let all: Vec<String> = replaced.into_iter().chain(dropped).collect();
    (!all.is_empty()).then(|| all.join(" "))
}

#[cfg(test)]
mod tests {
    use super::super::photos::tests::{account, answer};
    use super::*;
    use crate::connect::tests::{fake, signed_in, signed_in_until_now, unlinked, unreadable};
    use serde_json::json;

    #[test]
    fn an_entry_that_does_not_say_has_remote_control() {
        #[derive(Deserialize)]
        struct Kept {
            #[serde(default)]
            place: Role,
        }
        let place = |v: Value| serde_json::from_value::<Kept>(v).unwrap().place;
        assert_eq!(place(json!({})), Role::Remote);
        assert_eq!(place(json!({ "place": "photos" })), Role::Photos);
        assert_eq!(place(json!({ "place": "out" })), Role::Out);
    }

    #[tokio::test]
    async fn the_account_is_asked_with_the_key_and_its_answer_is_told_apart() {
        for (status, said, is) in [
            (200, json!({ "remote": true }), Standing::In(Role::Remote)),
            (200, json!({ "remote": false }), Standing::In(Role::Photos)),
            (
                401,
                json!({ "error": "unknown_computer" }),
                Standing::In(Role::Out),
            ),
            (401, json!({ "error": "bad_proof" }), Standing::Clock),
            // Never taken for a computer that was removed.
            (401, json!({}), Standing::Unsure),
            (
                403,
                json!({ "error": "unknown_computer" }),
                Standing::Unsure,
            ),
            (404, json!({ "error": "not_found" }), Standing::Unsure),
            (503, json!({ "remote": false }), Standing::Unsure),
            (200, json!([]), Standing::Unsure),
        ] {
            let body = said.to_string();
            let a = account(
                "standing",
                vec![answer(status, "", body.len(), body.as_bytes())],
            )
            .await;
            assert_eq!(standing(&a.me()).await, is, "{status} {said}");
            let seen = a.seen.lock().unwrap();
            assert_eq!(seen[0].first, format!("GET {PATH} HTTP/1.1"));
            assert!(!seen[0].proof.is_empty());
        }
    }

    fn says(status: u16, said: Value) -> Vec<u8> {
        let body = said.to_string();
        answer(status, "", body.len(), body.as_bytes())
    }

    #[tokio::test]
    async fn photos_are_for_the_person_whose_account_this_computer_is_in() {
        let answers = vec![
            says(200, json!({ "remote": true, "plan": true, "same": true })),
            says(200, json!({ "remote": true, "plan": true, "same": false })),
        ];
        let a = account("whose", answers).await;
        let first = signed_in(&a.connect, &["first"]);
        let second = signed_in(&a.connect, &["second"]);
        let checked = Checked::default();
        // A yes is good for as long as the sign-in is the same.
        for _ in 0..3 {
            assert_eq!(checked.theirs(&a.me(), &first).await, Ok(()));
        }
        assert_eq!(a.seen.lock().unwrap().len(), 1);
        // Somebody else signs in, and nothing told this.
        for _ in 0..3 {
            let said = checked.theirs(&a.me(), &second).await;
            assert_eq!(said, Err(ANOTHERS.to_string()));
        }
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[1].first, format!("GET {PATH} HTTP/1.1"));
        assert_eq!(seen[1].bearer, "Bearer second");
        assert!(!seen[1].proof.is_empty());
    }

    #[tokio::test]
    async fn an_answer_is_not_kept_for_another_account() {
        let answers = vec![
            says(200, json!({ "remote": true, "same": true })),
            says(200, json!({ "remote": true, "same": false })),
        ];
        let a = account("whose-moved", answers).await;
        let app = signed_in(&a.connect, &["one"]);
        let checked = Checked::default();
        assert!(checked.theirs(&a.me(), &app).await.is_ok());
        let moved = Me {
            user: "u2",
            ..a.me()
        };
        let said = checked.theirs(&moved, &app).await;
        assert_eq!(said, Err(ANOTHERS.to_string()));
        // Another computer in the same account is asked for too.
        let device = Me {
            device: "dev_2",
            ..a.me()
        };
        let _ = checked.theirs(&device, &app).await;
        assert_eq!(a.seen.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn without_an_answer_no_photos_are_shown_and_it_is_asked_again() {
        let answers = vec![
            says(503, json!({ "error": "temporarily_unavailable" })),
            says(200, json!([])),
            says(200, json!({ "remote": true, "same": null })),
            says(401, json!({ "error": "unknown_computer" })),
            says(200, json!({ "remote": true, "same": true })),
        ];
        let a = account("whose-unsure", answers).await;
        let app = signed_in(&a.connect, &["one"]);
        let checked = Checked::default();
        for why in [NOT_CHECKED, NOT_CHECKED, NOT_CHECKED, NOT_IN] {
            assert_eq!(checked.theirs(&a.me(), &app).await, Err(why.to_string()));
        }
        assert_eq!(checked.theirs(&a.me(), &app).await, Ok(()));
    }

    #[tokio::test]
    async fn a_sign_in_that_is_over_is_renewed_once() {
        let over = || says(401, json!({ "error": "invalid_token" }));
        let yes = says(200, json!({ "remote": false, "same": true }));
        let a = account("whose-renewed", vec![over(), yes]).await;
        // The second look at the keychain finds the sign-in renewed.
        let app = signed_in(&a.connect, &["old", "new"]);
        assert_eq!(Checked::default().theirs(&a.me(), &app).await, Ok(()));
        let sent = |i: usize| a.seen.lock().unwrap()[i].bearer.clone();
        assert_eq!([sent(0), sent(1)], ["Bearer old", "Bearer new"]);

        let a = account("whose-over", vec![over()]).await;
        let app = signed_in(&a.connect, &["old", "new"]);
        let said = Checked::default().theirs(&a.me(), &app).await;
        assert_eq!(said, Err(NOT_CHECKED.to_string()));
        assert_eq!(a.seen.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_sign_in_that_ends_here_opens_nothing_however_often_it_is_tried() {
        let service = fake().await;
        let a = account("whose-ended", vec![says(500, json!({}))]).await;
        let at = super::super::photos::tests::to(&service.base);
        let me = Me {
            connect: &at,
            ..a.me()
        };
        let checked = Checked::default();
        // The service does not renew it, which deletes it here.
        let app = signed_in_until_now(&service);
        assert!(app.status().linked);
        for _ in 0..3 {
            assert!(checked.theirs(&me, &app).await.is_err());
            assert!(!app.status().linked);
        }
        assert!(checked.theirs(&me, &unlinked(&service).0).await.is_err());
        assert!(checked.theirs(&me, &unreadable(&service)).await.is_err());
    }

    #[tokio::test]
    async fn many_at_once_ask_once() {
        let yes = says(200, json!({ "remote": true, "same": true }));
        let a = account("whose-many", vec![yes]).await;
        let app = signed_in(&a.connect, &["one"]);
        let (checked, me) = (Checked::default(), a.me());
        let ask = || checked.theirs(&me, &app);
        let all = tokio::join!(ask(), ask(), ask());
        assert_eq!(all, (Ok(()), Ok(()), Ok(())));
        assert_eq!(a.seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_connect_that_does_not_compare_changes_nothing() {
        let older = says(200, json!({ "remote": true, "plan": true }));
        let a = account("whose-older", vec![older]).await;
        let app = signed_in(&a.connect, &["one"]);
        assert_eq!(Checked::default().theirs(&a.me(), &app).await, Ok(()));
        assert_eq!(a.seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_sign_in_to_another_server_is_not_sent() {
        let a = account("whose-elsewhere", vec![says(200, json!({}))]).await;
        let elsewhere = fake().await;
        let app = signed_in_until_now(&elsewhere);
        assert_eq!(Checked::default().theirs(&a.me(), &app).await, Ok(()));
        assert!(a.seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_refusal_ends_it_only_when_the_account_says_so() {
        for end in [End::Unknown, End::Removed] {
            let w = |s| weigh(end.clone(), s);
            assert_eq!(w(Standing::In(Role::Photos)), Err(ELSEWHERE));
            assert_eq!(w(Standing::In(Role::Out)), Err(TAKEN_OUT));
            assert_eq!(w(Standing::In(Role::Remote)), Ok(End::Unknown));
            assert_eq!(w(Standing::Clock), Ok(End::Unknown));
            assert_eq!(w(Standing::Unsure), Ok(end.clone()));
        }
    }

    #[test]
    fn what_became_of_other_computers_is_said_by_name() {
        assert_eq!(others(&json!({ "remote": true })), None);
        assert_eq!(others(&json!({ "replaced": "", "dropped": 7 })), None);
        let both = others(&json!({ "replaced": "Sample PC", "dropped": "Old PC" })).unwrap();
        assert!(both.contains("\"Sample PC\" does not"), "{both}");
        assert!(both.contains("\"Old PC\" was taken out"), "{both}");
        assert_eq!(name(&json!(" Sample\n PC ")).as_deref(), Some("Sample PC"));
        assert_eq!(name(&json!("a".repeat(100))).unwrap().len(), NAME);
        let turned = json!("\u{202e}Sample\u{200b} PC\u{2069}");
        assert_eq!(name(&turned).as_deref(), Some("Sample PC"));
        assert_eq!(name(&json!("\u{feff}\u{200d}")), None);
    }
}
