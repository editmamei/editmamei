//! The Upgrade button and the privacy links. The window asks for nothing but "open the pricing page" or "open this
//! section of the privacy page": the addresses are fixed here, so no URL ever comes from the webview and the window
//! gets no opener permission.

/// Where every Upgrade button leads: Pro, on the pricing page.
pub const UPGRADE_URL: &str = "https://editmamei.com/pricing#pro";

/// The privacy policy on the website. Each link in the app opens one section of it.
pub const PRIVACY_URL: &str = "https://editmamei.com/privacy";

/// The sections the app links to. The window names one of these; the address itself stays here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PrivacySection {
    /// Usage statistics and diagnostic detail (Settings, General).
    Usage,
    /// Reports sent with Report a problem.
    Problems,
    /// What the chat sends to the AI provider you choose (Settings, AI providers).
    Chat,
}

impl PrivacySection {
    /// The section's anchor on the privacy page.
    fn anchor(self) -> &'static str {
        match self {
            PrivacySection::Usage => "usage-statistics",
            PrivacySection::Problems => "problem-reports",
            PrivacySection::Chat => "the-chat-and-your-ai-provider",
        }
    }
}

/// The full address of one section of the privacy policy.
pub fn privacy_url(section: PrivacySection) -> String {
    format!("{PRIVACY_URL}#{}", section.anchor())
}

/// Opens one section of the privacy policy in the default browser.
#[tauri::command]
pub fn open_privacy_page(section: PrivacySection) -> Result<(), String> {
    tauri_plugin_opener::open_url(privacy_url(section), None::<&str>).map_err(|_| {
        "The browser could not be opened. Go to editmamei.com/privacy yourself.".to_string()
    })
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

/// The person's Editmamei account on the web, one page for each thing the app leads to there.
const ACCOUNT_URL: &str = "https://connect.editmamei.com/account";

/// The account pages the app links to. The window names one of these; the address itself stays here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AccountPage {
    /// Where credits are bought.
    Credits,
    /// The sign-in, purchases, a copy of the data, deleting the account.
    Settings,
    /// The links that show photos to other people.
    PhotoLinks,
}

/// The full address of one account page.
pub fn account_url(page: AccountPage) -> String {
    let path = match page {
        AccountPage::Credits => "credits",
        AccountPage::Settings => "settings",
        AccountPage::PhotoLinks => "photos?view=links",
    };
    format!("{ACCOUNT_URL}/{path}")
}

/// Opens one page of the person's Editmamei account in the default browser.
#[tauri::command]
pub fn open_account_page(page: AccountPage) -> Result<(), String> {
    tauri_plugin_opener::open_url(account_url(page), None::<&str>).map_err(|_| {
        "The browser could not be opened. Go to connect.editmamei.com/account yourself.".to_string()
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

/// GIMP's own download page, which picks the right download for the computer. Linked when no photo editor is found.
pub const GIMP_DOWNLOAD_URL: &str = "https://www.gimp.org/downloads/";
/// GIMP on Flathub, the install the Linux engine finds.
pub const GIMP_FLATHUB_URL: &str = "https://flathub.org/apps/org.gimp.GIMP";

/// Where Get GIMP leads on this computer.
pub fn gimp_url() -> &'static str {
    if cfg!(target_os = "linux") {
        GIMP_FLATHUB_URL
    } else {
        GIMP_DOWNLOAD_URL
    }
}

/// Opens GIMP's download page in the default browser.
#[tauri::command]
pub fn open_gimp_download() -> Result<(), String> {
    tauri_plugin_opener::open_url(gimp_url(), None::<&str>)
        .map_err(|_| "The browser could not be opened. Go to gimp.org yourself.".to_string())
}

/// Editmamei Chat on the web, which edits without an editor on this computer.
pub const WEB_CHAT_URL: &str = "https://chat.editmamei.com";

/// Opens the web chat in the default browser.
#[tauri::command]
pub fn open_web_chat() -> Result<(), String> {
    tauri_plugin_opener::open_url(WEB_CHAT_URL, None::<&str>).map_err(|_| {
        "The browser could not be opened. Go to chat.editmamei.com yourself.".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_web_chat_opens_over_https() {
        assert_eq!(WEB_CHAT_URL, "https://chat.editmamei.com");
        let _: fn() -> Result<(), String> = open_web_chat;
    }

    #[test]
    fn get_gimp_opens_gimps_own_pages_over_https() {
        assert_eq!(GIMP_DOWNLOAD_URL, "https://www.gimp.org/downloads/");
        assert_eq!(GIMP_FLATHUB_URL, "https://flathub.org/apps/org.gimp.GIMP");
        let want = if cfg!(target_os = "linux") {
            GIMP_FLATHUB_URL
        } else {
            GIMP_DOWNLOAD_URL
        };
        assert_eq!(gimp_url(), want);
        let _: fn() -> Result<(), String> = open_gimp_download;
    }

    #[test]
    fn the_address_is_the_pricing_page_over_https() {
        assert_eq!(UPGRADE_URL, "https://editmamei.com/pricing#pro");
    }

    #[test]
    fn the_privacy_links_are_sections_of_the_website_policy() {
        assert_eq!(
            privacy_url(PrivacySection::Usage),
            "https://editmamei.com/privacy#usage-statistics"
        );
        assert_eq!(
            privacy_url(PrivacySection::Problems),
            "https://editmamei.com/privacy#problem-reports"
        );
        assert_eq!(
            privacy_url(PrivacySection::Chat),
            "https://editmamei.com/privacy#the-chat-and-your-ai-provider"
        );
        let _: fn(PrivacySection) -> Result<(), String> = open_privacy_page;
    }

    #[test]
    fn the_window_can_name_a_section_but_never_send_an_address() {
        let parse = |s: &str| serde_json::from_value::<PrivacySection>(serde_json::json!(s));
        assert_eq!(parse("usage").unwrap(), PrivacySection::Usage);
        assert_eq!(parse("problems").unwrap(), PrivacySection::Problems);
        assert_eq!(parse("chat").unwrap(), PrivacySection::Chat);
        for bad in ["https://evil.example", "Usage", "usage-statistics", ""] {
            assert!(parse(bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn the_editmamei_ai_privacy_link_is_its_own_policy_over_https() {
        assert_eq!(AI_PRIVACY_URL, "https://ai.editmamei.com/privacy");
        let _: fn() -> Result<(), String> = open_ai_privacy_page;
    }

    #[test]
    fn the_account_links_are_pages_of_the_account_and_the_window_names_only_those() {
        assert_eq!(
            account_url(AccountPage::Credits),
            "https://connect.editmamei.com/account/credits"
        );
        assert_eq!(
            account_url(AccountPage::Settings),
            "https://connect.editmamei.com/account/settings"
        );
        assert_eq!(
            account_url(AccountPage::PhotoLinks),
            "https://connect.editmamei.com/account/photos?view=links"
        );
        let parse = |s: &str| serde_json::from_value::<AccountPage>(serde_json::json!(s));
        assert_eq!(parse("credits").unwrap(), AccountPage::Credits);
        assert_eq!(parse("settings").unwrap(), AccountPage::Settings);
        for bad in ["https://evil.example", "Credits", "credits/../x", ""] {
            assert!(parse(bad).is_err(), "{bad} was accepted");
        }
        let _: fn(AccountPage) -> Result<(), String> = open_account_page;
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
