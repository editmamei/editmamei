//! What this computer is in the person's account. An account has several computers with its photos, and one of them has
//! remote control. Another computer can take that over, or the person can take this one out, while this app does not run:
//! so a computer that is refused asks why, with its own key, and says that instead of guessing.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

use super::link::End;
use super::photos::{Me, is_out};

const PATH: &str = "/desktop/devices/self";
const ASK: Duration = Duration::from_secs(20);
/// The longest name of a computer that is shown.
const NAME: usize = 60;

pub const ELSEWHERE: &str =
    "Another of your computers has remote control now. To use this one instead, turn it on here.";
pub const TAKEN_OUT: &str =
    "This computer is not in your account any more. To use it again, turn it on here and sign in.";

/// As it was last heard. What was kept before there was a choice had remote control.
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
    read(status, &res.json().await.unwrap_or_default())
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

/// The name of a computer as the account has it, or None where that is no name.
pub fn name(v: &Value) -> Option<String> {
    let name: String = v.as_str()?.chars().filter(|c| !c.is_control()).collect();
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
    use serde_json::json;

    #[test]
    fn a_place_that_was_kept_before_there_were_several_is_remote_control() {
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
    }
}
