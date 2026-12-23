//! The line to the relay: one outbound WebSocket, opened from here and never answered from outside. It says who this
//! computer is, takes signed calls, and gives back what they did, in messages of its own (`FromRelay`).

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tauri::Url;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const SUBPROTOCOL: &str = "editmamei-relay.v1";
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);
const PING_EVERY: Duration = Duration::from_secs(25);
/// Nothing heard for this long: the line is dead, whatever the network says.
const SILENT: Duration = Duration::from_secs(70);
/// The largest message a relay may send: a grant and a little.
const MAX_IN: usize = 300 * 1024;
/// The largest answer the relay carries.
pub const MAX_OUT: usize = 6 * 1024 * 1024 - 1024;

#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "t", rename_all = "lowercase", deny_unknown_fields)]
pub enum FromRelay {
    Ready { now: u64, renew_by: u64 },
    Renewed { renew_by: u64 },
    Execute { id: String, grant: String },
    Cancel { id: String },
    Bye { why: String },
}

/// What the line tells its owner.
pub enum Event {
    Up,
    Execute { id: String, grant: String },
    Cancel { id: String },
}

/// Why a line ended.
#[derive(Debug, PartialEq, Clone)]
pub enum End {
    /// The network, or the relay restarting: try again.
    Lost,
    /// The relay does not know this computer (it was removed), or its clock is wrong.
    Unknown,
    Removed,
    /// The same computer connected again somewhere else.
    Replaced,
    /// The relay is switched off.
    Off,
    /// This version is older than the relay lets in.
    TooOld,
    /// Kept out for a while, for breaking the protocol.
    Blocked,
    /// The person's plan does not include it now.
    NoPlan,
    /// The person turned it off.
    Asked,
}

type Tls = tokio_rustls::client::TlsStream<TcpStream>;

/// `wss://` only: where to connect, or None.
fn target(url: &Url) -> Option<(String, u16)> {
    let host = url.host_str()?.trim_matches(['[', ']']).to_string();
    (url.scheme() == "wss").then(|| (host, url.port_or_known_default().unwrap_or(443)))
}

async fn open(url: &Url, proof: &str) -> Result<WebSocketStream<Tls>, End> {
    let (host, port) = target(url).ok_or(End::Lost)?;
    let mut request = url.as_str().into_client_request().map_err(|_| End::Lost)?;
    let h = request.headers_mut();
    let mut bearer = HeaderValue::from_str(&format!("Bearer {proof}")).map_err(|_| End::Lost)?;
    bearer.set_sensitive(true);
    h.insert("authorization", bearer);
    h.insert(
        "sec-websocket-protocol",
        HeaderValue::from_static(SUBPROTOCOL),
    );

    let tcp = TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|_| End::Lost)?;
    let _ = tcp.set_nodelay(true);
    // The same library and the same system trust as the app's other requests; the provider is named, not guessed.
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let verifier =
        rustls_platform_verifier::Verifier::new(provider.clone()).map_err(|_| End::Lost)?;
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| End::Lost)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(host).map_err(|_| End::Lost)?;
    let tls = tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|_| End::Lost)?;
    let limits = WebSocketConfig::default()
        .max_message_size(Some(MAX_IN))
        .max_frame_size(Some(MAX_IN));
    match tokio_tungstenite::client_async_with_config(request, tls, Some(limits)).await {
        Ok((ws, res)) => {
            let agreed = res
                .headers()
                .get("sec-websocket-protocol")
                .is_some_and(|v| v == SUBPROTOCOL);
            if agreed { Ok(ws) } else { Err(End::Lost) }
        }
        Err(WsError::Http(res)) => Err(match res.status().as_u16() {
            401 => End::Unknown,
            402 => End::NoPlan,
            403 => End::Blocked,
            503 => End::Off,
            _ => End::Lost,
        }),
        Err(_) => Err(End::Lost),
    }
}

/// Resolves when `quit` is set. Whoever could set it being gone counts as set.
pub async fn asked(quit: &mut watch::Receiver<bool>) {
    let _ = quit.wait_for(|q| *q).await;
}

/// Runs one connection to its end. `proof` makes a fresh one-time proof; `outbox` carries answers to send; `quit`
/// closes it.
pub async fn run(
    url: &Url,
    proof: impl Fn() -> Result<String, String>,
    hello: Value,
    outbox: &mut mpsc::Receiver<String>,
    quit: &mut watch::Receiver<bool>,
    on: impl Fn(Event),
) -> End {
    let Ok(first) = proof() else { return End::Lost };
    let ws = tokio::select! {
        r = tokio::time::timeout(OPEN_TIMEOUT, open(url, &first)) => match r {
            Ok(Ok(ws)) => ws,
            Ok(Err(e)) => return e,
            Err(_) => return End::Lost,
        },
        _ = asked(quit) => return End::Asked,
    };
    talk(ws, proof, hello, outbox, quit, on).await
}

/// The conversation, once the connection is open.
async fn talk<S: AsyncRead + AsyncWrite + Unpin>(
    ws: WebSocketStream<S>,
    proof: impl Fn() -> Result<String, String>,
    hello: Value,
    outbox: &mut mpsc::Receiver<String>,
    quit: &mut watch::Receiver<bool>,
    on: impl Fn(Event),
) -> End {
    // Answers left over from the last connection are for calls the relay has already given up on.
    while outbox.try_recv().is_ok() {}
    let (mut tx, mut rx) = ws.split();
    let mut heard = Instant::now();
    let mut ping = tokio::time::interval(PING_EVERY);
    ping.reset();
    let mut up = false;
    let mut renew_at = Instant::now() + Duration::from_secs(24 * 3600);
    // From now to a little before the relay wants a new proof.
    let renewal = |left_ms: u64| {
        Instant::now() + Duration::from_millis((left_ms.saturating_sub(120_000)).max(5_000))
    };
    let mut last_now = 0u64;
    loop {
        let out: Message = tokio::select! {
            _ = asked(quit) => {
                let _ = tokio::time::timeout(Duration::from_secs(2), tx.close()).await;
                return End::Asked;
            }
            _ = ping.tick() => {
                if heard.elapsed() > SILENT {
                    return End::Lost;
                }
                Message::text("ping")
            }
            _ = tokio::time::sleep_until(renew_at) => {
                renew_at = Instant::now() + Duration::from_secs(60);
                match proof() {
                    Ok(p) => Message::text(json!({"t":"renew","proof":p}).to_string()),
                    Err(_) => return End::Lost,
                }
            }
            Some(text) = outbox.recv(), if up => Message::text(text),
            m = rx.next() => {
                heard = Instant::now();
                let text = match m {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => continue,
                    Some(Ok(Message::Binary(_) | Message::Close(_)) | Err(_)) | None => return End::Lost,
                };
                if text.as_str() == "pong" {
                    continue;
                }
                match serde_json::from_str::<FromRelay>(&text) {
                    Ok(FromRelay::Ready { now, renew_by }) if !up => {
                        up = true;
                        last_now = now;
                        renew_at = renewal(renew_by.saturating_sub(now));
                        on(Event::Up);
                        Message::text(hello.to_string())
                    }
                    Ok(FromRelay::Renewed { renew_by }) if up => {
                        // Measured from the last time it told: only ever too early.
                        let left = renew_by.saturating_sub(last_now).min(15 * 60_000);
                        last_now = renew_by.saturating_sub(left);
                        renew_at = renewal(left);
                        continue;
                    }
                    Ok(FromRelay::Execute { id, grant }) if up => {
                        on(Event::Execute { id, grant });
                        continue;
                    }
                    Ok(FromRelay::Cancel { id }) => {
                        on(Event::Cancel { id });
                        continue;
                    }
                    Ok(FromRelay::Bye { why }) => return match why.as_str() {
                        "removed" => End::Removed,
                        "replaced" => End::Replaced,
                        "off" => End::Off,
                        "update" => End::TooOld,
                        "protocol" => End::Blocked,
                        "plan" => End::NoPlan,
                        _ => End::Lost,
                    },
                    // Not something this version knows: not guessed at.
                    _ => return End::Lost,
                }
            }
        };
        // A large answer on a slow line can take a while: off means off at once.
        tokio::select! {
            r = tokio::time::timeout(Duration::from_secs(60), tx.send(out)) => {
                if !matches!(r, Ok(Ok(()))) {
                    return End::Lost;
                }
            }
            _ = asked(quit) => return End::Asked,
        }
    }
}

/// How long to wait before try `n` (from 0), a little uneven so computers do not all come back at once.
pub fn wait_before(n: u32) -> Duration {
    let base = [1u64, 2, 5, 10, 20, 30, 60][(n as usize).min(6)] * 1000;
    let mut b = [0u8; 1];
    let _ = getrandom::fill(&mut b);
    Duration::from_millis(base + base * u64::from(b[0]) / 1024)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_messages_with_known_fields_are_read() {
        let read = |t: &str| serde_json::from_str::<FromRelay>(t).ok();
        assert_eq!(
            read(r#"{"t":"execute","id":"a","grant":"b"}"#),
            Some(FromRelay::Execute {
                id: "a".into(),
                grant: "b".into()
            })
        );
        for no in [
            r#"{"t":"execute","id":"a"}"#,
            r#"{"t":"execute","id":"a","grant":"b","as":"admin"}"#,
            r#"{"t":"run","id":"a"}"#,
            r#"{"id":"a"}"#,
            "[]",
            "pong",
        ] {
            assert_eq!(read(no), None, "{no}");
        }
    }

    #[test]
    fn it_connects_with_tls_only() {
        let at = |u: &str| target(&u.parse().unwrap());
        assert_eq!(
            at("wss://relay.invalid/v1/connect"),
            Some(("relay.invalid".into(), 443))
        );
        assert_eq!(at("ws://relay.invalid/v1/connect"), None);
        assert_eq!(at("https://relay.invalid/"), None);
    }

    type End2 = WebSocketStream<tokio::io::DuplexStream>;

    /// A line over memory: this computer's side runs, the relay's side is handed back.
    async fn line(
        on: impl Fn(Event) + Send + 'static,
    ) -> (
        End2,
        mpsc::Sender<String>,
        watch::Sender<bool>,
        tokio::task::JoinHandle<End>,
    ) {
        use tokio_tungstenite::tungstenite::protocol::Role;
        let (a, b) = tokio::io::duplex(1 << 20);
        let ours = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let relay = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        let (out, mut outbox) = mpsc::channel(4);
        let (quit, mut asked) = watch::channel(false);
        let task = tokio::spawn(async move {
            let proof = || Ok("proof".to_string());
            talk(
                ours,
                proof,
                json!({"t":"hello"}),
                &mut outbox,
                &mut asked,
                on,
            )
            .await
        });
        (relay, out, quit, task)
    }

    /// The next message that is not a ping.
    async fn read(relay: &mut End2) -> Value {
        loop {
            match relay.next().await.unwrap().unwrap() {
                Message::Text(t) if t.as_str() == "ping" => {
                    relay.send(Message::text("pong")).await.unwrap();
                }
                Message::Text(t) => return serde_json::from_str(&t).unwrap(),
                _ => {}
            }
        }
    }

    async fn tell(relay: &mut End2, m: Value) {
        relay.send(Message::text(m.to_string())).await.unwrap();
    }

    const RENEW_MS: u64 = 15 * 60_000;

    #[tokio::test(start_paused = true)]
    async fn a_line_says_hello_and_carries_calls_both_ways() {
        let (heard, mut events) = mpsc::unbounded_channel();
        let on = move |e: Event| {
            let _ = heard.send(match e {
                Event::Up => "up".to_string(),
                Event::Execute { id, grant } => format!("execute {id} {grant}"),
                Event::Cancel { id } => format!("cancel {id}"),
            });
        };
        let (mut relay, out, quit, task) = line(on).await;
        tell(
            &mut relay,
            json!({"t":"ready","now":5,"renew_by":5 + RENEW_MS}),
        )
        .await;
        assert_eq!(read(&mut relay).await["t"], "hello");
        tell(&mut relay, json!({"t":"execute","id":"c1","grant":"g"})).await;
        tell(&mut relay, json!({"t":"cancel","id":"c1"})).await;
        for expected in ["up", "execute c1 g", "cancel c1"] {
            assert_eq!(events.recv().await.unwrap(), expected);
        }
        out.send(json!({"t":"result"}).to_string()).await.unwrap();
        assert_eq!(read(&mut relay).await["t"], "result");
        quit.send_replace(true);
        assert_eq!(task.await.unwrap(), End::Asked);
    }

    #[tokio::test(start_paused = true)]
    async fn a_line_renews_itself_before_its_time_and_again() {
        let (mut relay, _out, _quit, _task) = line(|_| {}).await;
        tell(&mut relay, json!({"t":"ready","now":0,"renew_by":RENEW_MS})).await;
        read(&mut relay).await;
        let mut by = RENEW_MS;
        for _ in 0..3 {
            let began = Instant::now();
            assert_eq!(read(&mut relay).await["t"], "renew");
            let took = began.elapsed().as_millis() as u64;
            assert!((RENEW_MS - 180_000..RENEW_MS).contains(&took), "{took}");
            by += took;
            tell(&mut relay, json!({"t":"renewed","renew_by":by})).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_line_ends_the_way_the_relay_says() {
        for (why, end) in [
            ("removed", End::Removed),
            ("replaced", End::Replaced),
            ("off", End::Off),
            ("update", End::TooOld),
            ("protocol", End::Blocked),
            ("plan", End::NoPlan),
            ("expired", End::Lost),
        ] {
            let (mut relay, _out, _quit, task) = line(|_| {}).await;
            tell(&mut relay, json!({"t":"bye","why":why})).await;
            assert_eq!(task.await.unwrap(), end, "{why}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_line_that_says_what_it_should_not_ends() {
        let ready = json!({"t":"ready","now":0,"renew_by":RENEW_MS});
        let call = json!({"t":"execute","id":"c1","grant":"g"});
        for said in [
            vec![json!({"t":"run"})],
            // A call before it is ready.
            vec![call],
            vec![ready.clone(), ready],
        ] {
            let (mut relay, _out, _quit, task) = line(|e| {
                assert!(!matches!(e, Event::Execute { .. }));
            })
            .await;
            for m in said {
                tell(&mut relay, m).await;
            }
            assert_eq!(task.await.unwrap(), End::Lost);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_line_that_goes_silent_ends() {
        let (mut relay, _out, _quit, task) = line(|_| {}).await;
        tell(&mut relay, json!({"t":"ready","now":0,"renew_by":RENEW_MS})).await;
        let began = Instant::now();
        assert_eq!(task.await.unwrap(), End::Lost);
        let took = began.elapsed();
        assert!(took > SILENT && took <= SILENT + PING_EVERY, "{took:?}");
    }

    #[test]
    fn the_wait_grows_and_stops_growing() {
        assert!(wait_before(0) < Duration::from_secs(2));
        assert!(
            wait_before(50) >= Duration::from_secs(60) && wait_before(50) < Duration::from_secs(80)
        );
    }
}
