//! The Upgrade button. The window asks for nothing but "open the upgrade page": the address is fixed here, so no
//! URL ever comes from the webview and the window gets no opener permission.

/// Where every Upgrade button leads.
pub const UPGRADE_URL: &str = "https://editmamei.com/pricing";

/// Opens the upgrade page in the default browser.
#[tauri::command]
pub fn open_upgrade_page() -> Result<(), String> {
    tauri_plugin_opener::open_url(UPGRADE_URL, None::<&str>).map_err(|_| {
        "The browser could not be opened. Go to editmamei.com/pricing yourself.".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_is_the_upgrade_page_over_https() {
        assert_eq!(UPGRADE_URL, "https://editmamei.com/pricing");
    }

    #[test]
    fn the_command_takes_no_address_from_the_window() {
        // A function pointer type with no parameters: nothing the webview sends can reach the opener.
        let _: fn() -> Result<(), String> = open_upgrade_page;
    }
}
