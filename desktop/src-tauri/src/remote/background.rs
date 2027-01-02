//! While remote control is on, closing the window does not end the app: an icon beside the clock stays, and says so.
//! The icon is there whenever remote control is on or the window is closed, so the app never runs unseen.

use super::{Phase, RemoteState, turn_off};
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

const TRAY: &str = "remote";
const NAME: &str = "Editmamei Desktop";

/// What the icon says now.
#[derive(PartialEq, Clone, Debug)]
pub struct Look {
    line: &'static str,
    /// An edit is running, so it can be stopped.
    working: bool,
    can_turn_off: bool,
    folder: bool,
    newer: bool,
}

/// None: no icon.
///
/// `folder`: the photo folder is on. `asks`: it needs an answer, which it can also do while it is off. `newer`: a newer
/// version of the app was found. An open window says that itself.
fn look(
    phase: Phase,
    working: bool,
    folder: bool,
    asks: bool,
    newer: bool,
    window_open: bool,
) -> Option<Look> {
    if phase == Phase::Off && !folder && window_open {
        return None;
    }
    let line = match phase {
        Phase::Off | Phase::On if asks && !working => "Your photo folder has a question",
        Phase::Off if folder => "Your photo folder is on",
        Phase::Off => "Remote control is off",
        Phase::SignIn | Phase::Starting => "Remote control is starting",
        Phase::On if working => "An AI app is working here",
        Phase::On => "Remote control is on",
        Phase::Waiting => "Remote control is reconnecting",
        Phase::Stopping => "Remote control is turning off",
    };
    Some(Look {
        line,
        working,
        can_turn_off: !matches!(phase, Phase::Off | Phase::Stopping),
        folder,
        newer: newer && !window_open,
    })
}

/// Brings the icon up to date, soon. Never waits for the main thread: that one waits for this module when the app closes.
pub fn refresh(app: &AppHandle) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || draw(&a));
}

fn draw(app: &AppHandle) {
    let state = app.state::<RemoteState>();
    let (phase, working, newer) = {
        let now = state.now.lock().unwrap();
        (now.phase_ahead(), now.current.is_some(), now.newer)
    };
    let open = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(true));
    let (folder, asks) = super::folder::on_now(app);
    let new = look(phase, working, folder, asks, newer, open);
    let mut drawn = state.drawn.lock().unwrap();
    if *drawn == new {
        return;
    }
    let done = match &new {
        None => {
            app.remove_tray_by_id(TRAY);
            Ok(())
        }
        Some(l) => put(app, l),
    };
    // One that could not be drawn is tried again at the next change.
    if done.is_ok() {
        *drawn = new;
    }
}

fn put(app: &AppHandle, l: &Look) -> tauri::Result<()> {
    let item = |id: &str, text: &str, on: bool| MenuItem::with_id(app, id, text, on, None::<&str>);
    let line = item("line", l.line, false)?;
    let open = item("open", &format!("Open {NAME}"), true)?;
    let update = item("update", "A new version is ready. Open the app", true)?;
    let folder = item("folder", "Open the photo folder", l.folder)?;
    let stop = item("stop", "Stop this edit", l.working)?;
    let off = item("off", "Turn off Remote control", l.can_turn_off)?;
    let quit = item("quit", "Quit", true)?;
    let rule = PredefinedMenuItem::separator(app)?;
    let mut items: Vec<&dyn IsMenuItem<_>> = vec![&line, &rule, &open];
    if l.newer {
        items.push(&update);
    }
    if super::folder::HERE {
        items.push(&folder);
    }
    let rule = PredefinedMenuItem::separator(app)?;
    items.extend([&stop as &dyn IsMenuItem<_>, &off, &rule, &quit]);
    let menu = Menu::with_items(app, &items)?;
    let more = if l.newer {
        ". A new version is ready"
    } else {
        ""
    };
    let tip = format!("{NAME}: {}{more}", l.line);
    if let Some(t) = app.tray_by_id(TRAY) {
        t.set_menu(Some(menu))?;
        return t.set_tooltip(Some(tip));
    }
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .menu(&menu)
        .tooltip(tip)
        // In the menu bar of a Mac, a click opens the menu.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, e| chosen(app, e.id().as_ref()))
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
                && !cfg!(target_os = "macos")
            {
                crate::show_main(tray.app_handle());
            }
        });
    if cfg!(target_os = "macos") {
        // Its shape alone: macOS draws it dark or light, as the menu bar needs.
        tray = tray.icon_templated(tauri::include_image!("menu-bar-icon.png"));
    } else if let Some(i) = app.default_window_icon() {
        tray = tray.icon(i.clone());
    }
    tray.build(app).map(|_| ())
}

fn chosen(app: &AppHandle, id: &str) {
    match id {
        "open" | "update" => crate::show_main(app),
        "folder" => drop(super::folder::show_in_explorer(app)),
        "stop" => super::stop_edit(app),
        "off" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                turn_off(&app).await;
                // Nothing is left to do unseen, and the page says what became of the open photos.
                crate::show_main(&app);
            });
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// `hidden`: the window is gone, and the icon is what is left.
pub fn told_text(hidden: bool, remote: bool, folder: bool) -> String {
    let (on, off) = match (remote, folder) {
        (true, true) => ("Remote control and your photo folder are still on", "them"),
        (false, true) => ("Your photo folder is still on", "the photo folder"),
        _ => ("Remote control is still on", "Remote control"),
    };
    if !hidden {
        return format!(
            "{on}, so {NAME} keeps running, and its window stays here. To close it, turn off {off} first."
        );
    }
    let place = if cfg!(target_os = "macos") {
        "the menu bar"
    } else if cfg!(windows) {
        "the notification area, beside the clock"
    } else {
        "the system tray"
    };
    format!(
        "{on}, so {NAME} keeps running with its window closed. Its icon is in {place}: open the app or quit from there."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_icon_is_there_whenever_the_app_could_run_unseen() {
        use Phase::*;
        assert_eq!(look(Off, false, false, false, false, true), None);
        // The open window has the news itself.
        assert_eq!(look(Off, false, false, false, true, true), None);
        assert!(look(Off, false, true, false, false, true).is_some());
        for phase in [Off, SignIn, Starting, On, Waiting, Stopping] {
            assert!(
                look(phase, false, false, false, false, false).is_some(),
                "{phase:?}"
            );
            if phase != Off {
                assert!(
                    look(phase, false, false, false, false, true).is_some(),
                    "{phase:?}"
                );
            }
        }
    }

    #[test]
    fn it_offers_only_what_can_be_done_now() {
        let l = |p, w| look(p, w, false, false, false, false).unwrap();
        // The folder's question is not said over an edit, nor over a lost connection.
        let asks = |p, w| {
            look(p, w, true, true, false, false)
                .unwrap()
                .line
                .contains("question")
        };
        assert!(asks(Phase::Off, false) && asks(Phase::On, false));
        let off = look(Phase::Off, false, false, true, false, false).unwrap();
        assert!(off.line.contains("question") && !off.folder);
        assert!(!asks(Phase::On, true) && !asks(Phase::Waiting, false));
        assert!(l(Phase::On, true).working && l(Phase::On, true).can_turn_off);
        assert_ne!(l(Phase::On, true).line, l(Phase::On, false).line);
        assert!(l(Phase::Waiting, false).can_turn_off);
        assert!(!l(Phase::Stopping, false).can_turn_off);
        assert!(!l(Phase::Off, false).can_turn_off);
        // A new version is offered beside what goes on, not in its place, and only where no window offers it.
        let newer = |open| look(Phase::On, false, false, false, true, open).unwrap();
        assert!(newer(false).newer && newer(false).line == l(Phase::On, false).line);
        assert!(!newer(true).newer && !l(Phase::On, false).newer);
        // A lost connection is never called on.
        assert!(l(Phase::Waiting, false).line.contains("reconnecting"));
    }
}
