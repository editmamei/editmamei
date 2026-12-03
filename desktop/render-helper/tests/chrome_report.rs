//! Not a gate. With EDITMAMEI_RENDER_REPORT_DIR set, renders the fixture pages with the helper, saves the PNGs, and (when a
//! Chrome or Chromium is found, or CHROME_BIN names one) renders the same pages there and writes how far apart the two
//! are. WebKit and Blink differ in small ways; the report shows how much. Without the variable this test does nothing.

mod common;

use common::*;
use serde_json::json;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const PAGES: [(&str, u32, u32); 2] = [("layout.html", 300, 200), ("compare.html", 400, 300)];

fn chrome() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CHROME_BIN") {
        return Some(PathBuf::from(p));
    }
    [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
    ]
    .iter()
    .map(PathBuf::from)
    .find(|p| p.is_file())
}

fn chrome_png(bin: &Path, page: &Path, w: u32, h: u32, out: &Path, profile: &Path) -> bool {
    let status = Command::new(bin)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--force-device-scale-factor=1",
            "--default-background-color=00000000",
            "--no-first-run",
        ])
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg(format!("--window-size={w},{h}"))
        .arg(format!("--screenshot={}", out.display()))
        .arg(format!(
            "file:///{}",
            page.display()
                .to_string()
                .replace(std::path::MAIN_SEPARATOR, "/")
                .trim_start_matches('/')
        ))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    matches!(status, Ok(s) if s.success()) && out.is_file()
}

/// Differences over a white backdrop: (share of pixels differing by more than 16 in any channel, mean absolute difference).
fn compare(a: &Image, b: &Image) -> (f64, f64, Vec<u8>) {
    let flat = |p: [u8; 4]| {
        let al = p[3] as f64 / 255.0;
        [0, 1, 2].map(|i| (p[i] as f64 * al + 255.0 * (1.0 - al)).round() as i32)
    };
    let mut over = 0usize;
    let mut sum = 0i64;
    let mut visual = Vec::with_capacity(a.rgba.len());
    for y in 0..a.height {
        for x in 0..a.width {
            let (pa, pb) = (flat(a.at(x, y)), flat(b.at(x, y)));
            let d: Vec<i32> = (0..3).map(|i| (pa[i] - pb[i]).abs()).collect();
            sum += d.iter().map(|v| *v as i64).sum::<i64>();
            if d.iter().any(|v| *v > 16) {
                over += 1;
                visual.extend_from_slice(&[255, 0, 0, 255]);
            } else {
                visual.extend_from_slice(&[255, 255, 255, 255]);
            }
        }
    }
    let n = (a.width * a.height) as f64;
    (over as f64 / n, sum as f64 / (n * 3.0), visual)
}

fn write_png(path: &Path, w: u32, h: u32, rgba: &[u8]) {
    let file = std::fs::File::create(path).unwrap();
    let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(rgba).unwrap();
}

#[test]
fn writes_the_report_when_asked() {
    let Ok(dir) = std::env::var("EDITMAMEI_RENDER_REPORT_DIR") else {
        return;
    };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let _g = serial();
    let browser = chrome();
    let mut report = String::new();
    let _ = writeln!(
        report,
        "helper backend vs {}",
        browser
            .as_ref()
            .map(|b| b.display().to_string())
            .unwrap_or_else(|| "(no Chrome found: helper images only)".into())
    );
    let work = std::env::temp_dir().join(format!("editmamei-render-report-{}", std::process::id()));
    std::fs::create_dir_all(&work).unwrap();
    for (name, w, h) in PAGES {
        let stem = name.trim_end_matches(".html");
        let mut helper = Helper::spawn();
        let opened = helper.open(&fixture(name), w, h, 1.0, json!({}));
        assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
        let ours = helper.capture();
        write_png(
            &dir.join(format!("{stem}-helper.png")),
            ours.width,
            ours.height,
            &ours.rgba,
        );
        let _ = writeln!(
            report,
            "{name}: helper capture {}x{} (alpha: {})",
            ours.width, ours.height, ours.had_alpha
        );
        let Some(bin) = &browser else { continue };
        let page = work.join(name);
        std::fs::write(&page, fixture(name)).unwrap();
        let shot = dir.join(format!("{stem}-chrome.png"));
        if !chrome_png(bin, &page, w, h, &shot, &work.join("profile")) {
            let _ = writeln!(report, "{name}: Chrome could not render it");
            continue;
        }
        let theirs = Image::decode(&std::fs::read(&shot).unwrap());
        if (theirs.width, theirs.height) != (ours.width, ours.height) {
            let _ = writeln!(
                report,
                "{name}: sizes differ, helper {}x{} vs Chrome {}x{}",
                ours.width, ours.height, theirs.width, theirs.height
            );
            continue;
        }
        let (share, mean, visual) = compare(&ours, &theirs);
        write_png(
            &dir.join(format!("{stem}-diff.png")),
            ours.width,
            ours.height,
            &visual,
        );
        let _ = writeln!(report, "{name}: {:.2}% of pixels differ by more than 16, mean absolute difference {:.2} of 255", share * 100.0, mean);
    }
    std::fs::write(dir.join("report.txt"), &report).unwrap();
    println!("{report}");
    let _ = std::fs::remove_dir_all(&work);
}
