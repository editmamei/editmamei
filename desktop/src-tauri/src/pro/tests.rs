//! Pro from the account against the fake account of connect/tests.rs and a license that lives in a folder of the test.

use super::*;
use crate::connect::tests::{
    Fake, changing_hands, fake, linked, undeletable, unlinked, unreadable,
};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

const KEY: &str = "EDIT-00000000-AAAA-BBBB-CCCC-A1B2C3A1B2C3";

fn said(code: i32, stderr: &str) -> CliOutput {
    CliOutput {
        code,
        stdout: String::new(),
        stderr: stderr.into(),
    }
}

/// The engine's license as the app sees it: a file with an activation id, and a service that hands out places.
struct Fixture {
    dir: PathBuf,
    works: StdMutex<Option<bool>>,
    /// Answers `works` gives first, before it says what is so.
    first: StdMutex<Vec<Option<bool>>>,
    /// The keys it was asked to activate.
    keys: StdMutex<Vec<String>>,
    /// What `activate` answers instead of doing it.
    refuses: StdMutex<Option<CliOutput>>,
    /// `activate` stores the license, and then does not end well.
    breaks: bool,
    /// The check of the license is what finds out that this computer was taken off it.
    finds_removal: std::sync::atomic::AtomicBool,
    /// `deactivate`: the service does not hear of it, or nothing happens at all.
    unheard: bool,
    stuck: bool,
    deactivated: AtomicU32,
    /// Signalled when an activation begins, which then takes this long.
    activating: Arc<tokio::sync::Notify>,
    slow_ms: u64,
}

impl Fixture {
    fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("editmamei-pro-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self {
            dir,
            works: StdMutex::new(Some(false)),
            keys: StdMutex::default(),
            first: StdMutex::default(),
            refuses: StdMutex::default(),
            breaks: false,
            finds_removal: std::sync::atomic::AtomicBool::new(false),
            unheard: false,
            stuck: false,
            deactivated: AtomicU32::new(0),
            activating: Arc::default(),
            slow_ms: 0,
        }
    }
    /// A license that is here before the test begins, as if pasted.
    fn has(&self, activation: &str, works: bool) {
        self.store(activation);
        *self.works.lock().unwrap() = Some(works);
    }
    fn store(&self, activation: &str) {
        let rec = json!({ "key": KEY, "activation_id": activation });
        std::fs::write(self.dir.join("license.json"), rec.to_string()).unwrap();
    }
    fn keys(&self) -> Vec<String> {
        self.keys.lock().unwrap().clone()
    }
    fn deactivations(&self) -> u32 {
        self.deactivated.load(Ordering::SeqCst)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl License for Fixture {
    async fn works(&self) -> Option<bool> {
        if self.finds_removal.swap(false, Ordering::SeqCst) {
            let id = self.activation().unwrap();
            let rec = json!({ "activation_id": id, "activation_removed": true });
            std::fs::write(self.dir.join("license.json"), rec.to_string()).unwrap();
            *self.works.lock().unwrap() = Some(false);
        }
        let first = self.first.lock().unwrap().pop();
        first.unwrap_or(*self.works.lock().unwrap())
    }
    async fn activate(&self, key: &Key) -> Result<CliOutput, String> {
        self.activating.notify_one();
        tokio::time::sleep(Duration::from_millis(self.slow_ms)).await;
        self.keys.lock().unwrap().push(key.0.clone());
        if let Some(no) = self.refuses.lock().unwrap().take() {
            return Ok(no);
        }
        self.has(&format!("act-{}", self.keys().len()), true);
        if self.breaks {
            return Err("The editing engine did not finish. Try again.".into());
        }
        Ok(said(0, ""))
    }
    async fn deactivate(&self) -> Result<CliOutput, String> {
        self.deactivated.fetch_add(1, Ordering::SeqCst);
        if self.stuck {
            return Err("The editing engine could not be run.".into());
        }
        let _ = std::fs::remove_file(self.dir.join("license.json"));
        *self.works.lock().unwrap() = Some(false);
        Ok(if self.unheard {
            said(1, "Deactivate failed: network")
        } else {
            said(0, "")
        })
    }
    fn activation(&self) -> Option<String> {
        id_in(&self.dir.join("license.json"))
    }
    fn removed(&self) -> bool {
        removed_in(&self.dir.join("license.json"))
    }
    fn mark_file(&self) -> Option<PathBuf> {
        Some(self.dir.join("config").join(MARK_FILE))
    }
}

fn answers(f: &Fake, status: u16, body: Value) {
    f.state.lock().unwrap().pro = Some((status, body));
}
fn has_pro(f: &Fake) {
    answers(f, 200, json!({ "pro": true, "key": KEY }));
}
fn asked(f: &Fake) -> usize {
    f.state.lock().unwrap().pro_asked.len()
}

#[tokio::test]
async fn signing_in_turns_pro_on_and_signing_out_turns_it_off() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert_eq!(here.keys(), [KEY]);
    assert_eq!(f.state.lock().unwrap().pro_asked, ["Bearer at1"]);
    assert!(from_account(&here));

    let out = pro.sign_out(&connect, &here).await.unwrap();
    assert_eq!(out.pro, Some(Left::Off));
    assert_eq!(here.deactivations(), 1);
    assert!(!from_account(&here) && !here.mark_file().unwrap().exists());
    let shown = serde_json::to_value(&out).unwrap();
    assert_eq!(
        shown,
        json!({ "linked": false, "message": null, "old": false, "pro": "off" })
    );
}

#[tokio::test]
async fn neither_the_window_nor_the_note_ever_has_the_key() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    let found = pro.turn_on(&connect, &here).await;
    assert_eq!(serde_json::to_value(found).unwrap(), json!("on"));
    let note = std::fs::read_to_string(here.mark_file().unwrap()).unwrap();
    assert_eq!(note, r#"{"activation_id":"act-1"}"#);

    // An engine that failed and printed the key: the window still hears one word, and nothing is noted.
    let here = Fixture::new();
    *here.refuses.lock().unwrap() = Some(said(1, &format!("Activation failed: {KEY}")));
    let found = pro.turn_on(&connect, &here).await;
    assert_eq!(serde_json::to_value(found).unwrap(), json!("failed"));
    assert!(!here.mark_file().unwrap().exists());
}

#[tokio::test]
async fn a_license_the_engine_stored_is_the_accounts_even_when_the_engine_broke_off() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let mut here = Fixture::new();
    here.breaks = true;
    let pro = ProState::default();
    // It works, so Pro is on whatever became of the rest.
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert!(from_account(&here));
    let out = pro.sign_out(&connect, &here).await.unwrap();
    assert_eq!((out.pro, here.deactivations()), (Some(Left::Off), 1));
}

#[tokio::test]
async fn an_app_closed_during_the_activation_still_knows_whose_it_is() {
    let f = fake().await;
    has_pro(&f);
    for before in [None, Some("ended")] {
        let (connect, _) = linked(&f).await;
        let mut here = Fixture::new();
        if let Some(id) = before {
            here.has(id, false);
        }
        here.slow_ms = 60_000;
        let pro = ProState::default();
        tokio::select! {
            _ = pro.turn_on(&connect, &here) => panic!("the activation takes a minute"),
            () = here.activating.notified() => {}
        }
        // What was here is still pasted; what the engine stored after the app was gone is not.
        assert!(!from_account(&here));
        here.has("act-late", true);
        assert!(from_account(&here));

        // A key pasted next is the person's own, also when the engine breaks off after storing it.
        let pro = ProState::default();
        let refused = pro
            .paste(&here, async {
                here.store("pasted");
                Err("The editing engine did not finish. Try again.".into())
            })
            .await;
        assert!(refused.is_err());
        assert!(!from_account(&here));
    }
}

#[tokio::test]
async fn pro_is_on_only_when_the_license_works_afterwards() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    for (after, want) in [
        (Some(true), Found::On),
        (Some(false), Found::Failed),
        (None, Found::On),
    ] {
        let (pro, here) = (ProState::default(), Fixture::new());
        // The last is taken first: nothing here before, then the verdict after the activation.
        *here.first.lock().unwrap() = vec![after, Some(false)];
        assert_eq!(pro.turn_on(&connect, &here).await, want);
    }
}

#[tokio::test]
async fn a_license_that_only_could_not_be_checked_at_first_is_not_replaced() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    here.has("pasted", true);
    *here.first.lock().unwrap() = vec![Some(false)];
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Already);
    assert_eq!((asked(&f), here.keys().len()), (1, 0));
    assert_eq!(here.activation().as_deref(), Some("pasted"));
    assert!(!from_account(&here));

    *here.first.lock().unwrap() = vec![None, Some(false)];
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Unchecked);
    assert!(here.keys().is_empty());
}

#[tokio::test]
async fn a_sign_out_that_fails_changes_nothing_about_pro() {
    let f = fake().await;
    has_pro(&f);
    let (_, store) = linked(&f).await;
    let connect = undeletable(&f, &store);
    let (pro, here) = (ProState::default(), Fixture::new());
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert!(pro.sign_out(&connect, &here).await.is_err());
    assert_eq!(here.deactivations(), 0);
    assert!(connect.status().linked && from_account(&here));
}

#[tokio::test]
async fn a_license_that_works_is_left_alone_and_the_account_is_not_asked() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    here.has("pasted", true);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Already);
    assert_eq!((asked(&f), here.keys().len()), (0, 0));
    // It was pasted, so signing out leaves it.
    let out = pro.sign_out(&connect, &here).await.unwrap();
    assert_eq!((out.pro, here.deactivations()), (None, 0));
    assert_eq!(here.activation().as_deref(), Some("pasted"));
}

#[tokio::test]
async fn a_license_that_has_ended_is_replaced_by_the_accounts() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    here.has("ended", false);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert_eq!(here.activation().as_deref(), Some("act-1"));
    assert!(from_account(&here));
}

#[tokio::test]
async fn a_pasted_activation_that_was_only_checked_again_stays_pasted() {
    struct SameAgain(Fixture);
    impl License for SameAgain {
        async fn works(&self) -> Option<bool> {
            self.0.works().await
        }
        async fn activate(&self, _: &Key) -> Result<CliOutput, String> {
            *self.0.works.lock().unwrap() = Some(true);
            Ok(said(0, ""))
        }
        async fn deactivate(&self) -> Result<CliOutput, String> {
            self.0.deactivate().await
        }
        fn activation(&self) -> Option<String> {
            self.0.activation()
        }
        fn removed(&self) -> bool {
            self.0.removed()
        }
        fn mark_file(&self) -> Option<PathBuf> {
            self.0.mark_file()
        }
    }
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), SameAgain(Fixture::new()));
    here.0.has("pasted", false);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert!(!from_account(&here));
    assert_eq!(pro.sign_out(&connect, &here).await.unwrap().pro, None);
}

#[tokio::test]
async fn the_accounts_own_activation_checked_again_stays_the_accounts() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    here.has("act-1", false);
    note(&here, "act-1");
    // The engine stores the same activation again.
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert_eq!(here.activation().as_deref(), Some("act-1"));
    assert!(from_account(&here));
}

#[tokio::test]
async fn a_note_left_open_claims_nothing_activated_after_the_next_question() {
    let f = fake().await;
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    note_begun(&here, None, false);
    here.has("act-late", true);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Already);
    assert!(from_account(&here));
    here.store("terminal");
    assert!(!from_account(&here));
}

#[tokio::test]
async fn only_the_accounts_own_no_is_a_no() {
    let f = fake().await;
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    // No such address: an account service from before this, or one with it switched off.
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Unchecked);
    for (status, body, want) in [
        (200, json!({ "pro": false }), Found::None),
        (200, json!({ "pro": true }), Found::Unchecked),
        (200, json!({ "pro": true, "key": "" }), Found::Unchecked),
        (
            200,
            json!({ "pro": true, "key": "--json" }),
            Found::Unchecked,
        ),
        (200, json!({ "pro": true, "key": "a b" }), Found::Unchecked),
        (200, json!({ "pro": "no" }), Found::Unchecked),
        (200, json!([]), Found::Unchecked),
        (403, json!({ "error": "not_allowed" }), Found::Unchecked),
        (
            429,
            json!({ "error": "too_many_requests" }),
            Found::Unchecked,
        ),
        (503, json!({ "pro": false }), Found::Unchecked),
    ] {
        answers(&f, status, body.clone());
        assert_eq!(pro.turn_on(&connect, &here).await, want, "{status} {body}");
    }
    assert!(here.keys().is_empty());
}

#[tokio::test]
async fn an_unknown_license_state_asks_nobody() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    *here.works.lock().unwrap() = None;
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Unchecked);
    assert_eq!((asked(&f), here.keys().len()), (0, 0));
}

#[tokio::test]
async fn says_when_both_places_are_taken_and_when_activating_failed() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    let full = "Activation failed: This license is already on its maximum of 2 devices.\n[2030-01-01T00:00:00.000Z] [ERROR] [CLI] activate failed: seat_limit_reached";
    *here.refuses.lock().unwrap() = Some(said(1, full));
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Full);
    *here.refuses.lock().unwrap() = Some(said(1, "Activation failed: Could not reach it"));
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Failed);
    assert!(!from_account(&here));
}

#[tokio::test]
async fn a_sign_in_that_ran_out_is_renewed_and_one_that_ended_leaves_pro_on() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    // The account no longer takes the token: renewed once, and asked again.
    f.state.lock().unwrap().access = "another".into();
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
    assert_eq!(
        f.state.lock().unwrap().pro_asked,
        ["Bearer at1", "Bearer at2"]
    );
    // Now the whole sign-in is over. Nobody signed out, so Pro stays.
    {
        let mut s = f.state.lock().unwrap();
        s.access = "another".into();
    }
    f.end_sign_in();
    *here.works.lock().unwrap() = Some(false);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::SignedOut);
    assert!(!connect.status().linked);
    assert_eq!(here.deactivations(), 0);
    assert!(from_account(&here));
}

#[tokio::test]
async fn a_keychain_that_cannot_be_read_is_no_sign_out() {
    let f = fake().await;
    has_pro(&f);
    let here = Fixture::new();
    *here.works.lock().unwrap() = Some(false);
    let found = ProState::default().turn_on(&unreadable(&f), &here).await;
    assert_eq!(found, Found::Unchecked);
    assert!(here.keys().is_empty() && f.state.lock().unwrap().pro_asked.is_empty());
}

#[tokio::test]
async fn pro_of_one_person_is_never_turned_on_for_the_next() {
    // The question is refused while the other person signs in, or the answer still comes, with the key of the one before.
    for takes in ["theirs", "mine"] {
        let f = fake().await;
        has_pro(&f);
        let connect = changing_hands(&f, takes);
        let (pro, here) = (ProState::default(), Fixture::new());
        assert_eq!(pro.turn_on(&connect, &here).await, Found::SignedOut);
        assert_eq!(f.state.lock().unwrap().pro_asked, ["Bearer mine"]);
        assert!(here.keys().is_empty() && !from_account(&here));
        // The question for them goes with their own sign-in.
        f.state.lock().unwrap().access = "theirs".into();
        assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
        assert_eq!(f.state.lock().unwrap().pro_asked[1..], ["Bearer theirs"]);
    }
}

#[tokio::test]
async fn what_one_person_is_told_about_pro_is_not_the_answer_for_the_next() {
    for (status, said) in [(200, json!({ "pro": false })), (503, json!({}))] {
        let f = fake().await;
        answers(&f, status, said);
        let connect = changing_hands(&f, "mine");
        let (pro, here) = (ProState::default(), Fixture::new());
        assert_eq!(pro.turn_on(&connect, &here).await, Found::SignedOut);
        assert_eq!(f.state.lock().unwrap().pro_asked, ["Bearer mine"]);
    }
}

#[tokio::test]
async fn nobody_signed_in_asks_nothing() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = unlinked(&f);
    let (pro, here) = (ProState::default(), Fixture::new());
    assert_eq!(pro.turn_on(&connect, &here).await, Found::SignedOut);
    assert_eq!(asked(&f), 0);
}

#[tokio::test]
async fn a_sign_out_during_the_question_ends_it_and_nothing_is_turned_on() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let started = {
        let mut s = f.state.lock().unwrap();
        s.pro_delay_ms = 30_000;
        s.pro_started.clone()
    };
    let (pro, here) = (ProState::default(), Fixture::new());
    let (found, out) = tokio::join!(pro.turn_on(&connect, &here), async {
        started.notified().await;
        // As `connect_unlink` does it. What the person did themselves is "stopped", also once their sign-in is over.
        connect.end_work();
        tokio::time::timeout(Duration::from_secs(10), pro.sign_out(&connect, &here))
            .await
            .expect("the sign-out waited for the account")
            .unwrap()
    });
    assert_eq!((found, out.pro), (Found::Stopped, None));
    assert!(here.keys().is_empty() && !connect.status().linked);
}

#[tokio::test]
async fn a_sign_out_during_the_activation_waits_for_it_and_turns_it_off_again() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let mut here = Fixture::new();
    here.slow_ms = 200;
    let pro = ProState::default();
    let (found, out) = tokio::join!(pro.turn_on(&connect, &here), async {
        here.activating.notified().await;
        pro.sign_out(&connect, &here).await.unwrap()
    });
    assert_eq!((found, out.pro), (Found::On, Some(Left::Off)));
    assert_eq!(here.activation(), None);
}

#[tokio::test]
async fn two_questions_at_once_take_one_place() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    let both = tokio::join!(pro.turn_on(&connect, &here), pro.turn_on(&connect, &here));
    assert_eq!(both, (Found::On, Found::Already));
    assert_eq!(here.keys().len(), 1);
}

#[tokio::test]
async fn a_pasted_key_goes_first_and_makes_pro_the_persons_own() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let started = {
        let mut s = f.state.lock().unwrap();
        s.pro_delay_ms = 30_000;
        s.pro_started.clone()
    };
    let (pro, here) = (ProState::default(), Fixture::new());
    let pasted = Key("PASTED-KEY".into());
    let (found, out) = tokio::join!(pro.turn_on(&connect, &here), async {
        started.notified().await;
        pro.paste(&here, here.activate(&pasted)).await.unwrap()
    });
    assert_eq!((found, out.code), (Found::Stopped, 0));
    assert_eq!(here.keys(), ["PASTED-KEY"]);

    // The same key pasted over the account's keeps its activation, and is the person's own from then on.
    note(&here, &here.activation().unwrap());
    assert!(from_account(&here));
    pro.paste(&here, async { Ok(said(1, "no")) }).await.unwrap();
    assert!(from_account(&here), "a refused key changes nothing");
    pro.paste(&here, async { Ok(said(0, "")) }).await.unwrap();
    assert!(!from_account(&here));
}

#[tokio::test]
async fn an_activation_made_since_is_not_the_accounts() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    pro.turn_on(&connect, &here).await;
    // Activated again in a terminal, where the app does not see it.
    here.store("terminal");
    assert_eq!(pro.sign_out(&connect, &here).await.unwrap().pro, None);
    assert_eq!(here.activation().as_deref(), Some("terminal"));
}

#[tokio::test]
async fn a_sign_out_always_signs_out_and_says_what_became_of_pro() {
    for (unheard, stuck, want) in [
        (true, false, Left::OffHereOnly),
        (false, true, Left::StillOn),
    ] {
        let f = fake().await;
        has_pro(&f);
        let (connect, _) = linked(&f).await;
        let mut here = Fixture::new();
        (here.unheard, here.stuck) = (unheard, stuck);
        let pro = ProState::default();
        pro.turn_on(&connect, &here).await;
        let out = pro.sign_out(&connect, &here).await.unwrap();
        assert_eq!(out.pro, Some(want));
        assert!(!out.status.linked);
        // Still on: the next sign-out tries again.
        assert_eq!(from_account(&here), stuck);
    }
}

#[tokio::test]
async fn deactivating_by_hand_forgets_where_pro_came_from() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    pro.turn_on(&connect, &here).await;
    assert_eq!(pro.deactivate(&here).await.unwrap().code, 0);
    assert!(!here.mark_file().unwrap().exists());
    assert!(connect.status().linked);
}

#[tokio::test]
async fn a_start_turns_pro_on_for_someone_signed_in_and_asks_again_at_the_next() {
    let f = fake().await;
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    answers(&f, 200, json!({ "pro": false }));
    for _ in 0..2 {
        assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::None);
    }
    has_pro(&f);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::On);
    assert!(from_account(&here));
    // On by now: the account is left alone.
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Already);
    assert_eq!((asked(&f), here.keys().len()), (3, 1));
    // The license ended, and the account has another.
    *here.works.lock().unwrap() = Some(false);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::On);
}

#[tokio::test]
async fn the_account_hears_which_questions_are_the_apps_own() {
    let f = fake().await;
    answers(&f, 200, json!({ "pro": false }));
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    pro.turn_on_at_start(&connect, &here).await;
    pro.turn_on(&connect, &here).await;
    // The mark is still there when the sign-in had to be renewed first.
    f.state.lock().unwrap().access = "another".into();
    pro.turn_on_at_start(&connect, &here).await;
    let queries = f.state.lock().unwrap().pro_queries.clone();
    assert_eq!(queries, ["at=start", "", "at=start", "at=start"]);
}

#[tokio::test]
async fn a_start_takes_back_no_place_the_person_gave_up() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    for how in [
        "here",
        "a pasted key, here",
        "a pasted key, the engine broke off",
        "terminal",
        "a pasted key, terminal",
        "a pasted key, terminal, and another one refused",
        "a key pasted since the start, terminal",
        "portal",
        "a pasted key, portal",
    ] {
        let (pro, mut here) = (ProState::default(), Fixture::new());
        if how == "a pasted key, the engine broke off" {
            // Nothing looked before the person deactivated it.
            here.has("pasted", true);
        } else if how == "a key pasted since the start, terminal" {
            let pasted = Key("PASTED-KEY".into());
            pro.paste(&here, here.activate(&pasted)).await.unwrap();
        } else if how.starts_with("a pasted key") {
            here.has("pasted", true);
            assert!(!look(&here), "{how}");
        } else {
            assert_eq!(pro.turn_on(&connect, &here).await, Found::On, "{how}");
        }
        match how {
            "terminal" | "a pasted key, terminal" | "a key pasted since the start, terminal" => {
                here.deactivate().await.unwrap();
            }
            "a pasted key, terminal, and another one refused" => {
                here.deactivate().await.unwrap();
                pro.paste(&here, async { Ok(said(1, "no")) }).await.unwrap();
            }
            "a pasted key, the engine broke off" => {
                here.stuck = true;
                assert!(pro.deactivate(&here).await.is_err());
                here.stuck = false;
                // It had taken the license away by then.
                here.deactivate().await.unwrap();
            }
            "portal" | "a pasted key, portal" => {
                let id = here.activation().unwrap();
                let rec = json!({ "activation_id": id, "activation_removed": true });
                std::fs::write(here.dir.join("license.json"), rec.to_string()).unwrap();
                *here.works.lock().unwrap() = Some(false);
            }
            _ => {
                pro.deactivate(&here).await.unwrap();
            }
        }
        let before = (asked(&f), here.keys().len());
        for _ in 0..2 {
            let found = pro.turn_on_at_start(&connect, &here).await;
            assert_eq!(found, Found::Waits, "{how}");
        }
        assert_eq!((asked(&f), here.keys().len()), before, "{how}");
        // The person's own yes turns it on, and starts count again.
        assert_eq!(pro.turn_on(&connect, &here).await, Found::On, "{how}");
        *here.works.lock().unwrap() = Some(false);
        let found = pro.turn_on_at_start(&connect, &here).await;
        assert_eq!(found, Found::On, "{how}");
    }
}

#[tokio::test]
async fn a_key_pasted_after_a_deactivation_lets_starts_ask_again() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    here.has("pasted", true);
    pro.deactivate(&here).await.unwrap();
    pro.paste(&here, async { Ok(said(1, "no")) }).await.unwrap();
    assert!(held(&here), "a refused key changes nothing");
    let pasted = Key("PASTED-KEY".into());
    pro.paste(&here, here.activate(&pasted)).await.unwrap();
    assert!(!held(&here));
    // It ended, and the account has one that works.
    *here.works.lock().unwrap() = Some(false);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::On);
}

#[tokio::test]
async fn asking_by_hand_lets_starts_ask_again_also_when_there_is_no_pro_yet() {
    let f = fake().await;
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    // Deactivated in a terminal.
    here.has("gone", true);
    see(&here);
    here.deactivate().await.unwrap();
    answers(&f, 200, json!({ "pro": false }));
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Waits);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::None);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::None);
}

#[tokio::test]
async fn asking_by_hand_overrules_a_removal_in_the_portal_until_the_next_one() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    let removed = |id: &str| {
        let rec = json!({ "activation_id": id, "activation_removed": true });
        std::fs::write(here.dir.join("license.json"), rec.to_string()).unwrap();
        *here.works.lock().unwrap() = Some(false);
    };
    removed("act-old");
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Waits);
    // Both places are taken when the person asks. They free one, and the next start finds it.
    *here.refuses.lock().unwrap() = Some(said(1, "activate failed: seat_limit_reached"));
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Full);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::On);
    removed(&here.activation().unwrap());
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Waits);

    // The same when nobody knew of the removal until the person asked.
    let here = Fixture::new();
    here.has("act-old", true);
    look(&here);
    here.finds_removal.store(true, Ordering::SeqCst);
    *here.refuses.lock().unwrap() = Some(said(1, "activate failed: seat_limit_reached"));
    assert_eq!(pro.turn_on(&connect, &here).await, Found::Full);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::On);
}

#[tokio::test]
async fn a_start_does_not_repeat_an_activation_that_failed_and_does_repeat_a_refused_one() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    let refuse = |why: &str| *here.refuses.lock().unwrap() = Some(said(1, why));
    // Both places taken: the refusal took none, and one may be free next time.
    refuse("activate failed: seat_limit_reached");
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Full);
    refuse("Activation failed: Could not store it");
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Failed);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Waits);
    assert_eq!(here.keys().len(), 2);
    assert_eq!(pro.turn_on(&connect, &here).await, Found::On);
}

#[tokio::test]
async fn a_start_does_not_repeat_an_activation_the_app_was_closed_in() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let mut here = Fixture::new();
    here.slow_ms = 60_000;
    let closed = ProState::default();
    tokio::select! {
        _ = closed.turn_on_at_start(&connect, &here) => panic!("the activation takes a minute"),
        () = here.activating.notified() => {}
    }
    let pro = ProState::default();
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Waits);
    // The engine stored it after all. It works, so nothing waits for the person any more.
    here.has("act-late", true);
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Already);
    assert!(!held(&here));
}

#[tokio::test]
async fn a_start_that_cannot_keep_a_failure_activates_nothing() {
    let f = fake().await;
    has_pro(&f);
    let (connect, _) = linked(&f).await;
    let (pro, here) = (ProState::default(), Fixture::new());
    // A file where the app's folder should be.
    std::fs::write(here.dir.join("config"), "").unwrap();
    assert_eq!(pro.turn_on_at_start(&connect, &here).await, Found::Failed);
    assert!(here.keys().is_empty());
}

#[test]
fn reads_the_engines_verdict_and_nothing_else_as_one() {
    let out = |code, stdout: &str| CliOutput {
        code,
        stdout: stdout.into(),
        stderr: String::new(),
    };
    assert_eq!(entitled(&out(0, r#"{"entitled":true}"#)), Some(true));
    assert_eq!(
        entitled(&out(0, r#"{"activated":false,"entitled":false}"#)),
        Some(false)
    );
    for bad in ["", "not json", "{}", r#"{"entitled":"yes"}"#] {
        assert_eq!(entitled(&out(0, bad)), None, "{bad}");
    }
    assert_eq!(entitled(&out(1, r#"{"entitled":true}"#)), None);
}
