//! What the browser shows when it comes back from a sign-in. Each page is whole in itself: it loads nothing and runs nothing.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Page {
    /// The app has the sign-in.
    Done,
    /// The person, or the server, ended it.
    Denied,
    /// They signed in, and the app could not finish it.
    Failed,
    /// Not the address of a sign-in that is going on.
    Bad,
}

impl Page {
    fn words(self) -> (&'static str, &'static str) {
        match self {
            Page::Done => (
                "You’re signed in",
                "You can close this tab and go back to Editmamei Desktop.",
            ),
            Page::Denied => (
                "You’re not signed in",
                "The sign-in was not finished. You can close this tab, and start again in Editmamei Desktop whenever you like.",
            ),
            Page::Failed => (
                "That didn’t work",
                "The sign-in could not be finished. Close this tab and go back to Editmamei Desktop, which says what went wrong.",
            ),
            Page::Bad => (
                "This link doesn’t work any more",
                "Close this tab, and start the sign-in again in Editmamei Desktop.",
            ),
        }
    }

    pub fn html(self) -> String {
        let (title, text) = self.words();
        let b64 = |b: &[u8]| STANDARD.encode(b);
        let icon = b64(include_bytes!("../../icons/128x128.png"));
        let head = b64(include_bytes!(
            "../../../src/assets/fonts/editmamei-wink-bold.woff2"
        ));
        let body = b64(include_bytes!(
            "../../../src/assets/fonts/editmamei-wink-text-regular.woff2"
        ));
        PAGE.replace("{title}", title)
            .replace("{text}", text)
            .replace("{icon}", &icon)
            .replace("{head}", &head)
            .replace("{body}", &body)
    }
}

/// The colors are those of the app (src/app.css).
const PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>{title} - Editmamei Desktop</title>
<link rel="icon" href="data:image/png;base64,{icon}">
<style>
@font-face { font-family: "Editmamei Wink"; font-weight: 700; src: url(data:font/woff2;base64,{head}) format("woff2"); }
@font-face { font-family: "Editmamei Wink Text"; font-weight: 400; src: url(data:font/woff2;base64,{body}) format("woff2"); }
:root { --back: #faf8f3; --card: #faf9f5; --line: #e8e3d4; --ink: #143731; --soft: #1f4d44; }
@media (prefers-color-scheme: dark) { :root { --back: #0f2922; --card: #143731; --line: #1f4d44; --ink: #faf8f3; --soft: #e4eddd; } }
* { box-sizing: border-box; margin: 0; }
body { min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; background: var(--back); color: var(--ink); font: 400 1.0625rem/1.6 "Editmamei Wink Text", system-ui, sans-serif; }
main { width: 100%; max-width: 27rem; padding: 2.75rem 2.25rem; text-align: center; background: var(--card); border: 1px solid var(--line); border-radius: 1.25rem; }
img { display: block; width: 72px; height: 72px; margin: 0 auto 1.5rem; }
h1 { font: 700 1.75rem/1.2 "Editmamei Wink", system-ui, sans-serif; text-wrap: balance; }
p { margin-top: .75rem; color: var(--soft); text-wrap: balance; }
</style>
</head>
<body>
<main>
<img src="data:image/png;base64,{icon}" alt="Editmamei">
<h1>{title}</h1>
<p>{text}</p>
</main>
</body>
</html>
"#;
