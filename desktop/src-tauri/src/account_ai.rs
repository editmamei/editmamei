//! Editmamei AI on the person's own account: once they are signed in (connect.rs) the chat has models with no key to
//! paste, and their Editmamei credits pay for them.
//!
//! - The sign-in goes to one fixed address, `ai.editmamei.com`, and to five of its routes. The window names a kind of
//!   request and a model of the service's list, and gives a body; the address, the headers and the token are set here,
//!   and the token never reaches the window.
//! - The window gets each answer with its status: it decides what to say, and when to ask again after a "busy".
//! - Stop ends the wait, not a request already sent: the service finishes it and charges what it used, and a request that
//!   was not sent yet never is.
//!
//! Only a debug build reads `EDITMAMEI_AI_URL` (a staging service or a local fake); a release build ignores it.

use futures_util::future::{AbortRegistration, Abortable};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, Url};

use crate::ai::{AiState, anthropic_body, client};
use crate::connect::{ConnectState, SignIn};
use crate::error::AppError;
use crate::providers::{chat_body, collect_capped, responses_body};

const LIVE_BASE: &str = "https://ai.editmamei.com";
const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;
/// Longer than an answer takes: one this app gave up on is charged all the same. Stop is there before that.
const CHAT_TIMEOUT: Duration = Duration::from_secs(600);
/// For the small answers: the credits and the list of models.
const SHORT_TIMEOUT: Duration = Duration::from_secs(15);
/// What the person has left after an answer.
const CREDITS_LEFT: &str = "x-editmamei-credits-left";
/// The longest version tag the service reads.
const MAX_APP_TAG: usize = 16;

/// Names the model of a request, by its id in the service's list.
const PICKED: &str = "x-editmamei-model";

/// The kinds of request a model takes, by the names the service's list uses. Each has its one fixed route.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AccountApi {
    Chat,
    Messages,
    Responses,
}

/// An id of the service's list: it goes into a header, so nothing else does.
fn is_model_id(id: &str) -> bool {
    id.len() <= 28
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// One answer of the service, whatever its status.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Answer {
    pub status: u16,
    pub body: Value,
    pub credits_left: Option<f64>,
}

struct Ask {
    path: &'static str,
    /// The JSON body and the beta features it asks for; none for a GET.
    body: Option<(Vec<u8>, Option<String>)>,
    /// The model picked, for a chat request.
    model: Option<String>,
    timeout: Duration,
}

/// The request for a model's body from the window: known fields only, as for the person's own providers.
fn chat_ask(api: AccountApi, model: &str, body: &Value) -> Result<Ask, String> {
    if !is_model_id(model) {
        return Err("This is not a model of Editmamei AI.".into());
    }
    let (path, fields, betas) = match api {
        AccountApi::Chat => ("/v1/chat/completions", chat_body(body)?, None),
        AccountApi::Messages => {
            let (fields, betas) = anthropic_body(body)?;
            ("/v1/messages", fields, betas)
        }
        AccountApi::Responses => ("/v1/responses", responses_body(body)?, None),
    };
    let bytes = serde_json::to_vec(&Value::Object(fields))
        .map_err(|_| "The request could not be encoded.".to_string())?;
    Ok(Ask {
        path,
        body: Some((bytes, betas)),
        model: Some(model.to_string()),
        timeout: CHAT_TIMEOUT,
    })
}

fn get(path: &'static str) -> Ask {
    Ask {
        path,
        body: None,
        model: None,
        timeout: SHORT_TIMEOUT,
    }
}

/// Which release of the app asks. It says nothing about the person or the computer.
fn app_tag() -> String {
    let mut tag = format!("desktop-{}", env!("CARGO_PKG_VERSION"));
    tag.truncate(MAX_APP_TAG);
    tag
}

pub struct AccountAi {
    base: Url,
}

impl Default for AccountAi {
    fn default() -> Self {
        #[cfg(debug_assertions)]
        if let Ok(v) = std::env::var("EDITMAMEI_AI_URL")
            && let Ok(e) = crate::connect::Endpoints::new(&v)
        {
            return Self { base: e.at("/") };
        }
        Self::new(LIVE_BASE.parse().expect("the live address is valid"))
    }
}

impl AccountAi {
    fn new(base: Url) -> Self {
        Self { base }
    }

    fn at(&self, path: &str) -> Url {
        let mut u = self.base.clone();
        u.set_path(path);
        u
    }

    /// One request with this sign-in and no later one. A sign-in the service refuses is renewed once. `stopped` is asked
    /// right before each send.
    async fn ask(
        &self,
        account: &SignIn<'_>,
        ask: &Ask,
        stopped: &AtomicBool,
    ) -> Result<Answer, String> {
        // A sign-in made with a test server is never shown to the live service.
        if !account.account().is_live() && self.base.as_str().trim_end_matches('/') == LIVE_BASE {
            return Err("This sign-in is for a test server.".into());
        }
        let http = client(self.base.as_str(), 10, None)?;
        let mut token = account.access_token().await?;
        let mut renewed = false;
        loop {
            if stopped.load(Ordering::SeqCst) {
                return Err("Stopped.".into());
            }
            let mut req = match &ask.body {
                Some((bytes, betas)) => {
                    let r = http
                        .post(self.at(ask.path))
                        .header("content-type", "application/json")
                        .body(bytes.clone());
                    match betas {
                        Some(b) => r.header("anthropic-beta", b.as_str()),
                        None => r,
                    }
                }
                None => http.get(self.at(ask.path)),
            };
            if let Some(model) = &ask.model {
                req = req.header(PICKED, model.as_str());
            }
            req = req
                .timeout(ask.timeout)
                .bearer_auth(&token)
                .header("x-editmamei-app", app_tag());
            let res = req.send().await.map_err(|e| {
                if e.is_timeout() {
                    "Editmamei AI did not answer in time.".to_string()
                } else {
                    "Editmamei AI: The request could not be sent.".to_string()
                }
            })?;
            let status = res.status().as_u16();
            if status == 401 && !renewed {
                renewed = true;
                token = account.refresh(&token).await?;
                continue;
            }
            let credits_left = res
                .headers()
                .get(CREDITS_LEFT)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<f64>().ok())
                .filter(|n| n.is_finite());
            let bytes = collect_capped(res.bytes_stream(), MAX_ANSWER_BYTES)
                .await
                .map_err(|e| format!("Editmamei AI: {e}"))?;
            let body: Option<Value> = serde_json::from_slice(&bytes).ok();
            if status == 200 && body.is_none() {
                return Err("Editmamei AI sent an unreadable answer.".into());
            }
            return Ok(Answer {
                status,
                body: body.unwrap_or(Value::Null),
                credits_left,
            });
        }
    }
}

/// A failure with the code `signed_out` when there is no sign-in, or this one is over, so the window can offer one.
fn failure(account: &SignIn<'_>, message: String) -> AppError {
    if account.is_gone() {
        AppError::new("signed_out", message)
    } else {
        AppError::from(message)
    }
}

/// Sends `ask` as the signed-in person. `era`: with the sign-in of that number, which may be over; else the one there is.
async fn sent(
    app: AppHandle,
    ask: Ask,
    era: Option<u64>,
    stopped: Arc<AtomicBool>,
) -> Result<Answer, AppError> {
    let connect = app.state::<ConnectState>();
    let account = connect.sign_in_or_now(era);
    app.state::<AccountAi>()
        .ask(&account, &ask, &stopped)
        .await
        .map_err(|e| failure(&account, e))
}

/// Runs a request in a task of its own and waits for it until `reg` is aborted. The task goes on then: a renewal of the
/// sign-in finishes and is kept, and the flag the request gets says not to send it any more.
async fn stoppable<F, Fut>(reg: AbortRegistration, request: F) -> Result<Answer, AppError>
where
    F: FnOnce(Arc<AtomicBool>) -> Fut,
    Fut: Future<Output = Result<Answer, AppError>> + Send + 'static,
{
    let stopped = Arc::new(AtomicBool::new(false));
    // Started inside, so a request that was stopped already never starts.
    let waiting = async { tauri::async_runtime::spawn(request(stopped.clone())).await };
    match Abortable::new(waiting, reg).await {
        Ok(done) => done
            .map_err(|_| AppError::from("Editmamei AI: The request could not be sent."))
            .and_then(|r| r),
        Err(_) => {
            stopped.store(true, Ordering::SeqCst);
            Err(AppError::cancelled())
        }
    }
}

/// What the person has left, and what the account page shows beside it.
#[tauri::command]
pub async fn account_credits(app: AppHandle) -> Result<Answer, AppError> {
    sent(app, get("/v1/credits"), None, Arc::default()).await
}

/// The models the person can pick, as the service lists them. The window checks each entry.
#[tauri::command]
pub async fn account_models(app: AppHandle) -> Result<Answer, AppError> {
    sent(app, get("/v1/models"), None, Arc::default()).await
}

/// One model request, paid for with the person's credits. `ai_cancel` with the same id stops waiting for it. `era` is of the
/// sign-in the chat's turn began under (`library_era`): no step of it is paid for by another.
#[tauri::command]
pub async fn account_chat(
    app: AppHandle,
    state: State<'_, AiState>,
    id: String,
    api: AccountApi,
    model: String,
    body: Value,
    era: u64,
) -> Result<Answer, AppError> {
    // Before the body is encoded, which takes a moment with photos in it: a Stop in that time counts.
    let reg = state.register(&id)?;
    let out = match chat_ask(api, &model, &body) {
        Ok(ask) => stoppable(reg, |stopped| sent(app, ask, Some(era), stopped)).await,
        Err(e) => Err(e.into()),
    };
    state.unregister(&id);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connect::tests::{changing_hands, fake, linked, unlinked, unreadable};
    use serde_json::json;

    fn go() -> AtomicBool {
        AtomicBool::new(false)
    }

    fn credits() -> Ask {
        get("/v1/credits")
    }

    fn hello() -> Value {
        json!({"model": "any", "messages": [{"role": "user", "content": "hi"}], "secret_field": 1})
    }

    /// The same for the Responses API.
    fn question() -> Value {
        json!({"model": "any", "input": [{"role": "user", "content": "hi"}], "secret_field": 1})
    }

    #[test]
    fn a_release_talks_to_the_live_service_and_names_its_version() {
        let ai = AccountAi::new(LIVE_BASE.parse().unwrap());
        assert_eq!(
            ai.at("/v1/credits").as_str(),
            "https://ai.editmamei.com/v1/credits"
        );
        let tag = app_tag();
        assert!(tag.starts_with("desktop-") && tag.len() <= MAX_APP_TAG);
        assert!(
            tag.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        );
    }

    #[test]
    fn the_window_names_a_kind_of_request_and_never_an_address() {
        let api = |s: &str| serde_json::from_value::<AccountApi>(json!(s)).ok();
        let path = |a, body: &Value| chat_ask(a, "some_model1", body).map(|ask| ask.path);
        for (name, body, route) in [
            ("chat", hello(), "/v1/chat/completions"),
            ("messages", hello(), "/v1/messages"),
            ("responses", question(), "/v1/responses"),
        ] {
            assert_eq!(path(api(name).unwrap(), &body).unwrap(), route);
        }
        for odd in ["https://evil.example", "/v1/credits", "Chat", ""] {
            assert_eq!(api(odd), None);
        }
        assert!(path(AccountApi::Messages, &json!({"model": "x"})).is_err());
        assert!(path(AccountApi::Responses, &hello()).is_err());
    }

    #[test]
    fn only_an_id_of_the_list_goes_into_the_request() {
        for id in ["a", "nova", "nova_2", &"a".repeat(28)] {
            let ask = chat_ask(AccountApi::Chat, id, &hello()).unwrap();
            assert_eq!(ask.model.as_deref(), Some(id));
        }
        let long = "a".repeat(29);
        for odd in [
            "",
            "Nova",
            "2nova",
            "no va",
            "nova\r\nx-a: b",
            "n\u{f6}va",
            "nova-2",
            &long,
        ] {
            assert!(
                chat_ask(AccountApi::Chat, odd, &hello()).is_err(),
                "{odd:?}"
            );
        }
    }

    #[test]
    fn only_known_fields_and_known_betas_are_sent() {
        let mut body = hello();
        body["betas"] = json!(["thinking-display-updates-2026-08-18", "made-up-2026-01-01"]);
        let (bytes, betas) = chat_ask(AccountApi::Messages, "haiku", &body)
            .unwrap()
            .body
            .unwrap();
        let sent: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(sent.get("secret_field").is_none() && sent.get("betas").is_none());
        assert_eq!(sent["stream"], false);
        assert_eq!(
            betas.as_deref(),
            Some("thinking-display-updates-2026-08-18")
        );
        let (bytes, betas) = chat_ask(AccountApi::Chat, "inkling", &body)
            .unwrap()
            .body
            .unwrap();
        let sent: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(sent.get("secret_field").is_none() && betas.is_none());
        // Nothing is kept there, and no tool runs there.
        let mut asked = question();
        asked["store"] = json!(true);
        asked["tools"] = json!([{"type": "web_search"}, {"type": "function", "name": "preview"}]);
        let (bytes, betas) = chat_ask(AccountApi::Responses, "luna", &asked)
            .unwrap()
            .body
            .unwrap();
        let sent: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(sent.get("secret_field").is_none() && betas.is_none());
        assert_eq!(
            (&sent["store"], &sent["stream"]),
            (&json!(false), &json!(false))
        );
        assert_eq!(
            sent["tools"],
            json!([{"type": "function", "name": "preview"}])
        );
    }

    #[tokio::test]
    async fn a_signed_in_question_reaches_the_responses_route() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let ai = AccountAi::new(f.base.parse().unwrap());
        let ask = chat_ask(AccountApi::Responses, "luna", &question()).unwrap();
        let out = ai.ask(&connect.sign_in(), &ask, &go()).await.unwrap();
        assert_eq!((out.status, out.credits_left), (200, Some(41.5)));
        let s = f.state.lock().unwrap();
        assert_eq!(s.ai_auth, vec!["Bearer at1"]);
        assert_eq!(s.ai_paths, vec!["/v1/responses"]);
        assert_eq!(s.ai_models, vec!["luna"]);
    }

    #[tokio::test]
    async fn the_list_is_read_with_the_sign_in_and_names_no_model() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let ai = AccountAi::new(f.base.parse().unwrap());
        let out = ai
            .ask(&connect.sign_in(), &get("/v1/models"), &go())
            .await
            .unwrap();
        assert_eq!(out.status, 200);
        let s = f.state.lock().unwrap();
        assert_eq!(s.ai_auth, vec!["Bearer at1"]);
        assert_eq!(s.ai_paths, vec!["/v1/models"]);
        assert_eq!(s.ai_models, vec![""]);
    }

    #[tokio::test]
    async fn an_answer_comes_with_the_credits_left_and_never_the_token() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let ai = AccountAi::new(f.base.parse().unwrap());
        let ask = chat_ask(AccountApi::Chat, "inkling", &hello()).unwrap();
        let out = ai.ask(&connect.sign_in(), &ask, &go()).await.unwrap();
        assert_eq!((out.status, out.credits_left), (200, Some(41.5)));
        assert!(!serde_json::to_string(&out).unwrap().contains("at1"));
        let s = f.state.lock().unwrap();
        assert_eq!(s.ai_auth, vec!["Bearer at1"]);
        assert_eq!(s.ai_app, vec![app_tag()]);
    }

    #[tokio::test]
    async fn a_refusal_is_an_answer_with_its_status_and_reason() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        f.state.lock().unwrap().ai_refusal = Some((
            429,
            json!({"error": {"code": "model_busy", "wait_ms": 4000, "people": 3}}),
        ));
        let ai = AccountAi::new(f.base.parse().unwrap());
        let ask = chat_ask(AccountApi::Messages, "haiku", &hello()).unwrap();
        let out = ai.ask(&connect.sign_in(), &ask, &go()).await.unwrap();
        assert_eq!(out.status, 429);
        assert_eq!(out.body["error"]["wait_ms"], 4000);
        assert_eq!(out.credits_left, None);
    }

    #[tokio::test]
    async fn a_sign_in_the_service_refuses_is_renewed_once() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        f.state.lock().unwrap().access = "elsewhere".into();
        let ai = AccountAi::new(f.base.parse().unwrap());
        let out = ai.ask(&connect.sign_in(), &credits(), &go()).await.unwrap();
        assert_eq!(out.status, 200);
        assert_eq!(
            f.state.lock().unwrap().ai_auth,
            vec!["Bearer at1", "Bearer at2"]
        );
        // refused again after the renewal: an answer like any other, not a loop, and the sign-in is kept
        f.state.lock().unwrap().ai_refusal =
            Some((401, json!({"error": {"code": "invalid_api_key"}})));
        let out = ai.ask(&connect.sign_in(), &credits(), &go()).await.unwrap();
        assert_eq!(out.status, 401);
        assert_eq!(f.state.lock().unwrap().ai_auth.len(), 4);
        assert!(connect.status().linked);
    }

    #[tokio::test]
    async fn without_a_sign_in_nothing_is_sent_and_the_failure_says_so() {
        let f = fake().await;
        let (connect, _) = unlinked(&f);
        let ai = AccountAi::new(f.base.parse().unwrap());
        let e = ai
            .ask(&connect.sign_in(), &credits(), &go())
            .await
            .unwrap_err();
        assert_eq!(failure(&connect.sign_in(), e).code, "signed_out");
        assert!(f.state.lock().unwrap().ai_auth.is_empty());
    }

    #[tokio::test]
    async fn a_keychain_that_cannot_be_read_is_not_the_end_of_the_sign_in() {
        let f = fake().await;
        let connect = unreadable(&f);
        let ai = AccountAi::new(f.base.parse().unwrap());
        let account = connect.sign_in();
        let e = ai.ask(&account, &credits(), &go()).await.unwrap_err();
        assert!(e.contains("keychain"), "{e}");
        assert_eq!(failure(&account, e.clone()), AppError::from(e.clone()));
        // Work whose sign-in is over hears that, whatever the keychain says.
        connect.end_work();
        assert_eq!(failure(&account, e).code, "signed_out");
        // The window still offers to sign in, and says why.
        let now = connect.status();
        assert!(!now.linked && now.message.unwrap().contains("keychain"));
    }

    #[tokio::test]
    async fn no_step_of_a_turn_is_paid_for_by_whoever_signs_in_next() {
        let f = fake().await;
        let app = changing_hands(&f, "theirs");
        let ai = AccountAi::new(f.base.parse().unwrap());
        let turn = app.sign_in();
        let step = chat_ask(AccountApi::Chat, "some_model1", &hello()).unwrap();
        // Refused while the other person signs in, so it would be sent again.
        let e = ai.ask(&turn, &step, &go()).await.unwrap_err();
        // Someone is signed in, and the turn is over all the same.
        assert!(app.status().linked);
        assert_eq!(failure(&turn, e).code, "signed_out");
        // The next step, asked for before the window has heard of it.
        let e = ai.ask(&app.sign_in_of(turn.era()), &step, &go()).await;
        assert!(e.is_err());
        assert_eq!(f.state.lock().unwrap().ai_auth, ["Bearer mine"]);
        // Their own turn goes with their own sign-in.
        let out = ai.ask(&app.sign_in(), &step, &go()).await.unwrap();
        assert_eq!(out.status, 200);
        assert_eq!(f.state.lock().unwrap().ai_auth[1..], ["Bearer theirs"]);
    }

    #[tokio::test]
    async fn a_request_stopped_before_it_was_sent_never_is() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let ai = AccountAi::new(f.base.parse().unwrap());
        assert!(
            ai.ask(&connect.sign_in(), &credits(), &AtomicBool::new(true))
                .await
                .is_err()
        );
        assert!(f.state.lock().unwrap().ai_auth.is_empty());
    }

    /// A credits request as the commands send one, for a test that stops it.
    fn asking(
        ai: &Arc<AccountAi>,
        connect: &Arc<ConnectState>,
    ) -> impl FnOnce(
        Arc<AtomicBool>,
    ) -> futures_util::future::BoxFuture<'static, Result<Answer, AppError>>
    + use<> {
        let (ai, connect) = (ai.clone(), connect.clone());
        move |stopped| {
            Box::pin(async move {
                ai.ask(&connect.sign_in(), &credits(), &stopped)
                    .await
                    .map_err(AppError::from)
            })
        }
    }

    #[tokio::test]
    async fn stop_while_the_sign_in_is_renewed_keeps_the_renewal_and_sends_nothing() {
        let f = fake().await;
        let (connect, store) = linked(&f).await;
        let started = f.slow_renewal(&store, 300);
        let (connect, ai) = (
            Arc::new(connect),
            Arc::new(AccountAi::new(f.base.parse().unwrap())),
        );
        let state = AiState::default();
        let waiting = tokio::spawn(stoppable(
            state.register("a").unwrap(),
            asking(&ai, &connect),
        ));
        started.notified().await;
        state.cancel("a");
        assert_eq!(waiting.await.unwrap().unwrap_err().code, "cancelled");
        // The renewal ends after that, and the request would have been next.
        tokio::time::sleep(Duration::from_millis(900)).await;
        assert!(f.state.lock().unwrap().ai_auth.is_empty());
        // The new sign-in was kept: the next request goes through with it.
        let out = stoppable(state.register("b").unwrap(), asking(&ai, &connect)).await;
        assert_eq!(out.unwrap().status, 200);
        assert_eq!(f.state.lock().unwrap().ai_auth, vec!["Bearer at2"]);
    }

    #[tokio::test]
    async fn a_stop_that_comes_before_its_request_still_stops_it() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let (connect, ai) = (
            Arc::new(connect),
            Arc::new(AccountAi::new(f.base.parse().unwrap())),
        );
        let state = AiState::default();
        state.cancel("a");
        let out = stoppable(state.register("a").unwrap(), asking(&ai, &connect)).await;
        assert_eq!(out.unwrap_err().code, "cancelled");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(f.state.lock().unwrap().ai_auth.is_empty());
        // Only that one: the id is forgotten with it, and another request is not touched.
        for id in ["a", "b"] {
            let out = stoppable(state.register(id).unwrap(), asking(&ai, &connect)).await;
            assert_eq!(out.unwrap().status, 200);
        }
    }

    #[tokio::test]
    async fn stop_during_an_answer_ends_the_wait_at_once() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let started = f.slow_answer(5_000);
        let (connect, ai) = (
            Arc::new(connect),
            Arc::new(AccountAi::new(f.base.parse().unwrap())),
        );
        let state = AiState::default();
        let waiting = tokio::spawn(stoppable(
            state.register("a").unwrap(),
            asking(&ai, &connect),
        ));
        started.notified().await;
        state.cancel("a");
        let out = tokio::time::timeout(Duration::from_secs(2), waiting).await;
        assert_eq!(out.unwrap().unwrap().unwrap_err().code, "cancelled");
    }

    #[tokio::test]
    async fn a_test_sign_in_never_goes_to_the_live_service() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let ai = AccountAi::new(LIVE_BASE.parse().unwrap());
        let e = ai
            .ask(&connect.sign_in(), &credits(), &go())
            .await
            .unwrap_err();
        assert!(e.contains("test server"));
    }

    #[tokio::test]
    async fn an_unreachable_service_does_not_sign_the_person_out() {
        let f = fake().await;
        let (connect, _) = linked(&f).await;
        let ai = AccountAi::new("http://127.0.0.1:9/".parse().unwrap());
        let e = ai
            .ask(&connect.sign_in(), &credits(), &go())
            .await
            .unwrap_err();
        assert_eq!(failure(&connect.sign_in(), e).code, "error");
    }
}
