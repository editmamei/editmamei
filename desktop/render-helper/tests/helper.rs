//! Runs the built helper against fixture pages: size, scale and transparency of the capture, measured boxes, what the
//! page may and may not load, the time limit and the exit rules. Needs the platform's webview (WebView2 on Windows,
//! WKWebView on macOS).

mod common;

use common::*;
use serde_json::{json, Value};
use std::net::{TcpListener, UdpSocket};
use std::time::Duration;

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.01
}

fn assert_box(boxes: &Value, id: &str, x: f64, y: f64, w: f64, h: f64) {
    let b = &boxes[id];
    let got = (
        b["x"].as_f64().unwrap(),
        b["y"].as_f64().unwrap(),
        b["w"].as_f64().unwrap(),
        b["h"].as_f64().unwrap(),
    );
    assert!(
        near(got.0, x) && near(got.1, y) && near(got.2, w) && near(got.3, h),
        "box #{id} is {got:?}, expected {:?}",
        (x, y, w, h)
    );
}

fn close_to(a: u8, b: u8, tolerance: u8) -> bool {
    a.abs_diff(b) <= tolerance
}

fn render_layout(scale: f64) {
    let _g = serial();
    let mut h = Helper::spawn();
    let opened = h.open(&fixture("layout.html"), 300, 200, scale, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    assert_eq!(opened["result"]["loaded"], json!(true));

    // The page's own measurements: the layout is in CSS pixels whatever the scale.
    let m = h.evaluate(&fixture("measure.js"));
    assert_eq!(m["ok"], json!(true), "measure failed: {m}");
    let v = &m["result"]["value"];
    assert_eq!(
        v["size"],
        json!([300, 200]),
        "the page is 300 x 200 CSS pixels"
    );
    assert_box(&v["boxes"], "red", 10.0, 20.0, 100.0, 50.0);
    assert_box(&v["boxes"], "half", 150.0, 20.0, 40.0, 40.0);
    assert_box(&v["boxes"], "flow", 10.0, 100.0, 180.0, 40.0);
    assert_box(&v["boxes"], "l1", 10.0, 100.0, 180.0, 20.0);
    assert_box(&v["boxes"], "l2", 10.0, 120.0, 180.0, 20.0);

    // The capture: exactly width x scale by height x scale, transparent where nothing is drawn.
    let img = h.capture();
    assert_eq!(
        (img.width, img.height),
        ((300.0 * scale) as u32, (200.0 * scale) as u32),
        "capture size at scale {scale}"
    );
    assert!(img.had_alpha, "the PNG has an alpha channel");
    let px = |x: f64, y: f64| img.at((x * scale) as u32, (y * scale) as u32);
    assert_eq!(px(5.0, 5.0)[3], 0, "empty corner is transparent");
    assert_eq!(px(250.0, 150.0)[3], 0, "empty area is transparent");
    let red = px(60.0, 45.0);
    assert!(
        red[3] == 255 && close_to(red[0], 255, 12) && red[1] < 12 && red[2] < 12,
        "red box is opaque red, got {red:?}"
    );
    let half = px(170.0, 40.0);
    assert!(
        half[3] >= 120 && half[3] <= 136,
        "half-transparent box has alpha near 128, got {half:?}"
    );
    assert!(
        half[2] > half[0] + 100,
        "half-transparent box is blue, got {half:?}"
    );

    // A second capture of the same page is the same size (capturing leaves the page as it was).
    let again = h.capture();
    assert_eq!((again.width, again.height), (img.width, img.height));

    let closed = h.call(json!({"op": "close"}));
    assert_eq!(closed["ok"], json!(true));
    assert!(h.wait_exit(Duration::from_secs(30)).success());
}

#[test]
fn renders_at_scale_one() {
    render_layout(1.0);
}

#[test]
fn renders_at_scale_two() {
    render_layout(2.0);
}

#[test]
fn serves_its_assets_and_refuses_the_rest_of_its_own_origin() {
    let _g = serial();
    let mut h = Helper::spawn();
    let assets = json!({"/photo/dot.png": {"data": b64(&dot_png())}});
    let opened = h.open(&fixture("assets.html"), 100, 100, 1.0, assets);
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    let r = h.evaluate("[...document.images].map(i => ({ id: i.id, loaded: i.complete && i.naturalWidth > 0, w: i.naturalWidth }))");
    let imgs = r["result"]["value"]
        .as_array()
        .unwrap_or_else(|| panic!("unexpected answer {r}"))
        .clone();
    let by_id = |id: &str| imgs.iter().find(|i| i["id"] == id).unwrap().clone();
    assert_eq!(by_id("dot")["w"], json!(2), "the served asset loaded");
    assert_eq!(
        by_id("gone")["loaded"],
        json!(false),
        "an unknown path did not load"
    );
    assert_eq!(
        by_id("inline")["loaded"],
        json!(true),
        "an inline image loads"
    );
    let b = h.call(json!({"op": "blocked"}));
    let refused: Vec<String> = b["result"]["refused"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u.as_str().unwrap().to_string())
        .collect();
    assert!(
        refused.iter().any(|u| u.ends_with("/photo/missing.png")),
        "the unknown path is recorded: {refused:?}"
    );
    assert!(
        !refused.iter().any(|u| u.contains("dot.png")),
        "a served asset is not recorded: {refused:?}"
    );
}

#[test]
fn refuses_external_urls_and_other_origins_and_never_touches_the_network() {
    let _g = serial();
    // Something listening on the loopback: a page that reached it would show up as a connection.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let page = fixture("external.html").replace("__PORT__", &port.to_string());
    let mut h = Helper::spawn();
    let opened = h.open(&page, 100, 100, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");

    // The page's own script is forbidden by its policy.
    let ran = h.evaluate("String(window.__ran)");
    assert_eq!(
        ran["result"]["value"],
        json!("undefined"),
        "the page's own script did not run: {ran}"
    );

    let b = h.call(json!({"op": "blocked"}));
    assert_eq!(b["ok"], json!(true));
    let refused: Vec<String> = b["result"]["refused"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u.as_str().unwrap().to_string())
        .collect();
    for needle in [
        "example.invalid/a.png",
        "other.example/b.png",
        "compose.local.evil.example/c.png",
        "127.0.0.1",
    ] {
        assert!(
            refused.iter().any(|u| u.contains(needle)),
            "{needle} is recorded as refused: {refused:?}"
        );
    }
    assert!(
        !b["result"]["violations"].as_array().unwrap().is_empty(),
        "the policy reported violations"
    );

    std::thread::sleep(Duration::from_millis(500));
    assert!(
        matches!(listener.accept(), Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock),
        "nothing connected to the loopback listener"
    );
}

/// A video scene's policy: its own scripts run (they carry the nonce), and nothing else is allowed.
const SCENE_CSP: &str = "default-src 'none'; script-src 'nonce-leak'; style-src 'unsafe-inline' http://compose.local; img-src http://compose.local data: blob:; font-src http://compose.local data:; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";

#[test]
fn says_whether_it_can_seal_a_page_and_a_sealed_page_loads() {
    let _g = serial();
    let mut h = Helper::spawn();
    let s = h.call(json!({"op": "sealed"}));
    assert_eq!(s["ok"], json!(true), "{s}");
    // Windows and Linux always seal; the macOS runners are macOS 14 or later.
    assert_eq!(s["result"]["sealed"], json!(true), "{s}");
    let opened = h.open_with("<p>x</p>", 100, 100, CSP, json!({"seal": true}));
    assert_eq!(opened["ok"], json!(true), "{opened}");
    assert_eq!(opened["result"]["sealed"], json!(true), "{opened}");
}

/// This machine's own address on its network, if it has one: a route the proxy covers even where loopback is exempt.
fn lan_ip() -> Option<std::net::IpAddr> {
    // Connecting a UDP socket only picks a route; nothing is sent.
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    let ip = s.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// A scene policy that allows every request: with it, only the seal stands between the page and the network.
const OPEN_CSP: &str = "default-src * 'unsafe-inline' data: blob:; script-src 'nonce-leak' 'unsafe-inline'; connect-src *; img-src *; media-src *; font-src *; style-src * 'unsafe-inline'; frame-src *; worker-src *";

/// The test-only switch of a debug build that makes the macOS helper behave as if it could not seal a page.
#[cfg(all(target_os = "macos", debug_assertions))]
const UNSEALABLE: (&str, &str) = ("EDITMAMEI_RENDER_TEST_UNSEALABLE", "1");

/// This machine's network address, on CI only (a listener there makes a desktop firewall ask the person at the machine).
fn ci_lan_ip() -> Option<std::net::IpAddr> {
    lan_ip().filter(|_| std::env::var_os("CI").is_some())
}

/// Opens the hostile page aimed at listeners on `host` and says what reached them: a request line names the route; a
/// connection that sent nothing is a bare connection (a preconnect, or TURN before it speaks).
fn what_reaches(host: std::net::IpAddr) -> Vec<String> {
    what_reaches_with(host, SCENE_CSP, &[], true)
}

fn what_reaches_with(
    host: std::net::IpAddr,
    csp: &str,
    env: &[(&str, &str)],
    seal: bool,
) -> Vec<String> {
    // Listeners on this machine, by address: a request, a connection or a WebRTC packet that got out shows up here.
    let tcp = TcpListener::bind((host, 0)).unwrap();
    tcp.set_nonblocking(true).unwrap();
    let udp = UdpSocket::bind((host, 0)).unwrap();
    udp.set_nonblocking(true).unwrap();
    let page = fixture("leak.html")
        .replace("127.0.0.1", &host.to_string())
        .replace("__UPORT__", &udp.local_addr().unwrap().port().to_string())
        .replace("__PORT__", &tcp.local_addr().unwrap().port().to_string());
    let mut h = Helper::spawn_with(None, env);
    let opened = h.open_with(&page, 200, 200, csp, json!({"seal": seal}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");

    let probe = h.evaluate("JSON.stringify({tried: window.__tried, rtcMain: window.__rtcMain, rtcFrame: window.__rtcFrame})");
    assert_eq!(probe["ok"], json!(true), "{probe}");
    let text = probe["result"]["value"].as_str().unwrap_or("").to_string();
    eprintln!("leak probe ({host}): {text}");
    assert!(
        text.contains("fetch") && text.contains("rtc-frame"),
        "the page's script ran: {text}"
    );

    // Long enough for the ways that leave the page (after load), retries and WebRTC's candidate gathering.
    std::thread::sleep(Duration::from_secs(5));
    let left = h.evaluate("String(window.__left) + ' ' + JSON.stringify({tried: window.__tried, srcdoc: window.__rtcSrcdoc})");
    eprintln!("after load ({host}): {left}");
    assert!(
        left["result"]["value"]
            .as_str()
            .unwrap_or("")
            .starts_with("true"),
        "the ways off the page were tried: {left}"
    );
    let mut reached = Vec::new();
    while let Ok((mut conn, _)) = tcp.accept() {
        conn.set_nonblocking(false).unwrap();
        conn.set_read_timeout(Some(Duration::from_millis(500)))
            .unwrap();
        let mut first = [0u8; 200];
        let n = std::io::Read::read(&mut conn, &mut first).unwrap_or(0);
        let line = String::from_utf8_lossy(&first[..n])
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        reached.push(if line.is_empty() {
            format!("{host} tcp: a connection that sent {n} bytes")
        } else {
            format!("{host} tcp: {line}")
        });
    }
    let mut buf = [0u8; 1500];
    while let Ok((n, from)) = udp.recv_from(&mut buf) {
        reached.push(format!("{host} udp: {n} bytes from {from}"));
    }
    // The page is still the page: it was not navigated away.
    let here = h.evaluate("location.pathname");
    assert_eq!(here["result"]["value"], json!("/"), "{here}");
    reached
}

#[test]
fn a_scripted_page_reaches_nothing_by_any_route() {
    let _g = serial();
    let mut reached = what_reaches(std::net::Ipv4Addr::LOCALHOST.into());
    // A listener on the network address makes a desktop firewall ask the person at the machine, so that pass runs on CI
    // only (CI is set there).
    match ci_lan_ip() {
        Some(ip) => reached.extend(what_reaches(ip)),
        None => eprintln!("checked loopback only (the network-address pass runs on CI)"),
    }
    assert!(reached.is_empty(), "reached a listener: {reached:#?}");
}

/// A page with a red square in its top-left corner and a blue one in its bottom-right: a capture that was cut or squeezed
/// to fit a screen shows the wrong colour in a corner.
const CORNERS: &str = "<!doctype html><html><head><style>html,body{margin:0;width:100%;height:100%;background:#fff}#a,#b{position:fixed;width:40px;height:40px}#a{left:0;top:0;background:#f00}#b{right:0;bottom:0;background:#00f}</style></head><body><div id=a></div><div id=b></div></body></html>";

#[test]
fn captures_large_pages_whole() {
    let _g = serial();
    let mut wrong = Vec::new();
    for (w, hh, scale) in [
        (2048u32, 2048u32, 1.0f64),
        (1080, 1920, 2.0),
        (1920, 1080, 2.0),
        (3000, 2000, 1.0),
        (1600, 2600, 1.0),
        (4096, 4096, 1.0),
        // A preview's fractional scale (long side 1024): the height must round as the caller rounds it.
        (3000, 2000, 1024.0 / 3000.0),
        (2000, 3000, 1024.0 / 3000.0),
        (1366, 768, 1024.0 / 1366.0),
        (1080, 1350, 1024.0 / 1350.0),
    ] {
        let mut h = Helper::spawn();
        let opened = h.open(CORNERS, w, hh, scale, json!({}));
        if opened["ok"] != json!(true) {
            wrong.push(format!("{w}x{hh} @{scale}: open failed: {opened}"));
            continue;
        }
        let img = h.capture();
        let (ew, eh) = (
            (w as f64 * scale).round() as u32,
            (hh as f64 * scale).round() as u32,
        );
        if (img.width, img.height) != (ew, eh) {
            wrong.push(format!(
                "{w}x{hh} @{scale}: {}x{}, not {ew}x{eh}",
                img.width, img.height
            ));
            continue;
        }
        let at = |x: u32, y: u32| {
            let i = ((y * img.width + x) * 4) as usize;
            [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]]
        };
        let (tl, br) = (at(4, 4), at(ew - 5, eh - 5));
        if !(tl[0] > 200 && tl[2] < 60 && br[2] > 200 && br[0] < 60) {
            wrong.push(format!(
                "{w}x{hh} @{scale}: corners {tl:?} and {br:?}, not red and blue"
            ));
        }
    }
    assert!(wrong.is_empty(), "large captures: {wrong:#?}");
}

/// The helper's resident memory in MB, from `ps` (the page itself renders in WebKit's own processes, not counted here).
#[cfg(target_os = "macos")]
fn rss_mb(pid: u32) -> f64 {
    std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .ok()
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<f64>()
                .ok()
        })
        .map_or(0.0, |kb| kb / 1024.0)
}

/// Poster-size captures in one snapshot (36x24 in at 300 dpi is 10800x7200): the exact size with the right corners, and
/// how long and how much memory each took. The numbers go into the report CI uploads, pass or fail.
#[cfg(target_os = "macos")]
#[test]
fn captures_poster_sizes_whole() {
    let _g = serial();
    let mut lines = Vec::new();
    let mut wrong = Vec::new();
    for (w, hh) in [(8192u32, 8192u32), (10800, 7200)] {
        let mut h = Helper::spawn();
        let pid = h.child.id();
        let opened = h.open(CORNERS, w, hh, 1.0, json!({}));
        if opened["ok"] != json!(true) {
            wrong.push(format!("{w}x{hh}: open failed: {opened}"));
            continue;
        }
        let peak = std::sync::Arc::new(std::sync::Mutex::new(rss_mb(pid)));
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sampler = {
            let (peak, stop) = (peak.clone(), stop.clone());
            std::thread::spawn(move || {
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    let now = rss_mb(pid);
                    let mut p = peak.lock().unwrap();
                    *p = p.max(now);
                    drop(p);
                    std::thread::sleep(Duration::from_millis(50));
                }
            })
        };
        let t = std::time::Instant::now();
        let r = h.call(json!({"op": "capture"}));
        let took = t.elapsed();
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        sampler.join().unwrap();
        let peak = *peak.lock().unwrap();
        let Some(png) = r["result"]["png"].as_str() else {
            wrong.push(format!("{w}x{hh}: capture failed after {took:?}: {r}"));
            continue;
        };
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(png)
            .unwrap();
        let img = Image::decode(&bytes);
        let at = |x: u32, y: u32| {
            let i = ((y * img.width + x) * 4) as usize;
            [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]]
        };
        let ok_size = (img.width, img.height) == (w, hh);
        let corners = ok_size && {
            let (tl, br) = (at(4, 4), at(w - 5, hh - 5));
            tl[0] > 200 && tl[2] < 60 && br[2] > 200 && br[0] < 60
        };
        lines.push(format!(
            "{w}x{hh} @1: got {}x{}, corners {}, capture {:.2} s, helper peak {:.0} MB, PNG {:.1} MB",
            img.width,
            img.height,
            if corners { "right" } else { "WRONG" },
            took.as_secs_f64(),
            peak,
            bytes.len() as f64 / 1_048_576.0
        ));
        if !(ok_size && corners) {
            wrong.push(lines.last().unwrap().clone());
        }
    }
    let report = lines.join(
        "
",
    );
    eprintln!("{report}");
    if let Ok(dir) = std::env::var("EDITMAMEI_RENDER_VIDEO_DIR") {
        let dir = std::path::PathBuf::from(dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(format!("{}-poster-captures.txt", std::env::consts::ARCH)),
            format!(
                "{report}
{wrong:#?}
"
            ),
        )
        .unwrap();
    }
    assert!(wrong.is_empty(), "poster captures: {wrong:#?}");
}

#[test]
fn animation_frames_run_in_the_page() {
    let _g = serial();
    // A video seek waits for two animation frames; the helper's window is never on screen, and frames must still come.
    let mut h = Helper::spawn();
    let opened = h.open_with("<p>x</p>", 100, 100, CSP, json!({"seal": true}));
    assert_eq!(opened["ok"], json!(true), "{opened}");
    let t = std::time::Instant::now();
    let r = h.evaluate(
        "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))",
    );
    assert_eq!(r["result"]["value"], json!(1), "{r}");
    assert!(
        t.elapsed() < Duration::from_secs(5),
        "two frames took {:?}",
        t.elapsed()
    );
}

#[test]
fn a_sealed_page_reaches_nothing_even_where_its_policy_allows_it() {
    let _g = serial();
    // The page's own policy allows every request, so what stops them is the seal: on Windows the request interception
    // and resolver rules, on macOS the dead proxy, on Linux the content filter and the dead proxy. macOS never sends
    // loopback through a proxy (preconnect, the one way to a socket without a request, is off), so there the check is on
    // the network address, on CI. Linux's filter blocks loopback like any other address.
    let mut hosts: Vec<std::net::IpAddr> = ci_lan_ip().into_iter().collect();
    if cfg!(any(windows, target_os = "linux")) {
        hosts.push(std::net::Ipv4Addr::LOCALHOST.into());
    }
    if hosts.is_empty() {
        eprintln!("skipped: the network-address pass runs on CI");
        return;
    }
    let reached: Vec<String> = hosts
        .into_iter()
        .flat_map(|ip| what_reaches_with(ip, OPEN_CSP, &[], true))
        .collect();
    assert!(reached.is_empty(), "reached a listener: {reached:#?}");
}

/// The control for the test above: with no seal, a page whose policy allows it does reach the listener, so that test can
/// see a leak. The request is a script's fetch, which does not hold up the page's load while the listener stays silent.
// Needs the test-only switch, which only a debug build has.
#[cfg(all(target_os = "macos", debug_assertions))]
#[test]
fn an_unsealed_page_with_an_open_policy_does_reach_the_listener() {
    let _g = serial();
    let Some(ip) = ci_lan_ip() else {
        eprintln!("skipped: the network-address pass runs on CI");
        return;
    };
    let tcp = TcpListener::bind((ip, 0)).unwrap();
    tcp.set_nonblocking(true).unwrap();
    let page = format!(
        "<!doctype html><p>x</p><script nonce=leak>fetch('http://{ip}:{}/fetch', {{mode: 'no-cors'}}).catch(() => {{}})</script>",
        tcp.local_addr().unwrap().port()
    );
    let mut h = Helper::spawn_with(None, &[UNSEALABLE]);
    let opened = h.open_with(&page, 100, 100, OPEN_CSP, json!({"seal": false}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    let until = std::time::Instant::now() + Duration::from_secs(10);
    let mut line = String::new();
    while std::time::Instant::now() < until && line.is_empty() {
        if let Ok((mut conn, _)) = tcp.accept() {
            conn.set_nonblocking(false).unwrap();
            conn.set_read_timeout(Some(Duration::from_millis(500)))
                .unwrap();
            let mut first = [0u8; 200];
            let n = std::io::Read::read(&mut conn, &mut first).unwrap_or(0);
            line = String::from_utf8_lossy(&first[..n])
                .lines()
                .next()
                .unwrap_or("")
                .to_string();
        } else {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    assert!(
        line.starts_with("GET /fetch"),
        "an unsealed page's request arrives: {line:?}"
    );
}

// Needs the test-only switch, which only a debug build has.
#[cfg(all(target_os = "macos", debug_assertions))]
#[test]
fn a_mac_that_cannot_seal_says_so_and_refuses_a_sealed_page() {
    let _g = serial();
    let mut h = Helper::spawn_with(None, &[UNSEALABLE]);
    let s = h.call(json!({"op": "sealed"}));
    assert_eq!(s["result"]["sealed"], json!(false), "{s}");
    let opened = h.open_with("<p>x</p>", 100, 100, CSP, json!({"seal": true}));
    assert_eq!(opened["ok"], json!(false), "{opened}");
    assert!(
        opened["error"]
            .as_str()
            .unwrap_or("")
            .contains("could not be sealed"),
        "{opened}"
    );
}

#[test]
fn does_not_navigate_away() {
    let _g = serial();
    let mut h = Helper::spawn();
    let opened = h.open(&fixture("hang.html"), 100, 100, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    let _ = h.evaluate("(() => { location.href = 'https://example.invalid/away'; return 1; })()");
    std::thread::sleep(Duration::from_millis(1000));
    let r = h.evaluate("location.href");
    assert_eq!(
        r["result"]["value"],
        json!(format!("{ORIGIN}/")),
        "still on the page: {r}"
    );
}

#[test]
fn a_hung_page_times_out_and_the_helper_exits() {
    let _g = serial();
    let mut h = Helper::spawn();
    let opened = h.open(&fixture("hang.html"), 100, 100, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    let started = std::time::Instant::now();
    let id = h.send(
        json!({"op": "evaluate", "script": "(() => { while (true) {} })()", "timeoutMs": 1500}),
    );
    let r = h.answer(id, Duration::from_secs(15));
    assert_eq!(r["ok"], json!(false));
    assert!(r["error"].as_str().unwrap().contains("timeout"), "{r}");
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "answered near the limit, not at the caller's own timeout"
    );
    let status = h.wait_exit(Duration::from_secs(30));
    assert_eq!(status.code(), Some(3), "a timed-out helper exits with 3");
}

#[test]
fn exits_when_stdin_closes_and_removes_its_profile() {
    let _g = serial();
    let mut h = Helper::spawn();
    let opened = h.open(&fixture("hang.html"), 100, 100, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    let profile = opened["result"]["profile"]
        .as_str()
        .map(std::path::PathBuf::from);
    if let Some(p) = &profile {
        assert!(
            p.exists(),
            "the profile folder exists while the page is open"
        );
    }
    h.close_stdin();
    assert!(
        h.wait_exit(Duration::from_secs(30)).success(),
        "exits cleanly when its input ends"
    );
    if let Some(p) = profile {
        assert!(!p.exists(), "the profile folder is gone after exit");
    }
}

#[test]
fn close_removes_the_profile_too() {
    let _g = serial();
    let mut h = Helper::spawn();
    let opened = h.open(&fixture("hang.html"), 100, 100, 1.0, json!({}));
    let profile = opened["result"]["profile"]
        .as_str()
        .map(std::path::PathBuf::from);
    assert_eq!(h.call(json!({"op": "close"}))["ok"], json!(true));
    assert!(h.wait_exit(Duration::from_secs(30)).success());
    if let Some(p) = profile {
        assert!(!p.exists(), "the profile folder is gone after close");
    }
}

#[test]
fn refuses_requests_past_its_limits_and_stays_usable() {
    let _g = serial();
    let mut h = Helper::spawn();
    let doc = fixture("hang.html");
    for bad in [
        json!({"op": "open", "document": doc, "width": 100000, "height": 100, "origin": ORIGIN, "csp": CSP}),
        json!({"op": "open", "document": "x".repeat(9 * 1024 * 1024), "width": 100, "height": 100, "origin": ORIGIN, "csp": CSP}),
        json!({"op": "open", "document": doc, "width": 100, "height": 100, "origin": "https://example.com/path", "csp": CSP}),
        json!({"op": "open", "document": doc, "width": 100, "height": 100, "origin": ORIGIN, "csp": CSP, "assets": {"/a": {"data": "!!!"}}}),
        json!({"op": "evaluate", "script": "1"}),
        json!({"op": "nonsense"}),
    ] {
        let r = h.call(bad.clone());
        assert_eq!(r["ok"], json!(false), "{} must fail", bad["op"]);
        assert!(r["error"].is_string());
    }
    // Still alive and able to do the real thing.
    let opened = h.open(&doc, 100, 100, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
    let r = h.evaluate("1 + 1");
    assert_eq!(r["result"]["value"], json!(2));
    let again = h.open(&doc, 100, 100, 1.0, json!({}));
    assert_eq!(again["ok"], json!(false), "only one page per helper");
}

#[test]
fn a_bad_line_is_answered_and_the_helper_carries_on() {
    let _g = serial();
    let mut h = Helper::spawn();
    let id = h.send(json!({"op": "evaluate"}));
    let r = h.answer(id, Duration::from_secs(10));
    assert_eq!(r["ok"], json!(false));
}
