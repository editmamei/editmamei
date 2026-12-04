//! The Upgrade button and the privacy link. The window asks for nothing but "open the pricing page" or "open the
//! privacy page": the addresses are fixed here, so no URL ever comes from the webview and the window gets no opener
//! permission.

/// Where every Upgrade button leads.
pub const UPGRADE_URL: &str = "https://editmamei.com/pricing";

/// Where the Usage statistics line in Settings leads: the app's section of the privacy policy.
pub const PRIVACY_URL: &str =
    "https://github.com/editmamei/editmamei/blob/main/docs/privacy.md#the-editmamei-desktop-app";

/// Opens the privacy policy's section on the Desktop app in the default browser.
#[tauri::command]
pub fn open_privacy_page() -> Result<(), String> {
    tauri_plugin_opener::open_url(PRIVACY_URL, None::<&str>)
        .map_err(|_| "The browser could not be opened. Open docs/privacy.md in the Editmamei repository yourself.".to_string())
}

/// The Editmamei AI service's own privacy policy, linked beside that provider in Settings.
pub const AI_PRIVACY_URL: &str = "https://ai.editmamei.com/privacy";

/// Opens the Editmamei AI privacy policy in the default browser.
#[tauri::command]
pub fn open_ai_privacy_page() -> Result<(), String> {
    tauri_plugin_opener::open_url(AI_PRIVACY_URL, None::<&str>).map_err(|_| {
        "The browser could not be opened. Go to ai.editmamei.com/privacy yourself.".to_string()
    })
}

/// The website, linked from Settings, Updates and about.
pub const WEBSITE_URL: &str = "https://editmamei.com";

/// Opens editmamei.com in the default browser.
#[tauri::command]
pub fn open_website() -> Result<(), String> {
    tauri_plugin_opener::open_url(WEBSITE_URL, None::<&str>)
        .map_err(|_| "The browser could not be opened. Go to editmamei.com yourself.".to_string())
}

/// Opens the pricing page in the default browser.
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
    fn the_address_is_the_pricing_page_over_https() {
        assert_eq!(UPGRADE_URL, "https://editmamei.com/pricing");
    }

    #[test]
    fn the_privacy_link_is_the_apps_section_over_https() {
        assert!(PRIVACY_URL.starts_with("https://github.com/editmamei/editmamei/"));
        assert!(PRIVACY_URL.ends_with("/docs/privacy.md#the-editmamei-desktop-app"));
        let _: fn() -> Result<(), String> = open_privacy_page;
    }

    #[test]
    fn the_editmamei_ai_privacy_link_is_its_own_policy_over_https() {
        assert_eq!(AI_PRIVACY_URL, "https://ai.editmamei.com/privacy");
        let _: fn() -> Result<(), String> = open_ai_privacy_page;
    }

    #[test]
    fn the_website_link_is_the_home_page_over_https() {
        assert_eq!(WEBSITE_URL, "https://editmamei.com");
        let _: fn() -> Result<(), String> = open_website;
    }

    #[test]
    fn the_command_takes_no_address_from_the_window() {
        // A function pointer type with no parameters: nothing the webview sends can reach the opener.
        let _: fn() -> Result<(), String> = open_upgrade_page;
    }
}
