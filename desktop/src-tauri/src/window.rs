//! Where the main window may navigate, and links that leave it for the browser.

use tauri::Url;

/// A web link the user's browser may open: `http` or `https` without a user
/// name or password. Every other scheme stays blocked.
pub fn external_url(target: &str) -> Option<Url> {
    let url = Url::parse(target.trim()).ok()?;
    let web = matches!(url.scheme(), "http" | "https");
    (web && url.has_host() && url.username().is_empty() && url.password().is_none()).then_some(url)
}

/// Whether the main window may load `url` itself: the app's own pages, or the
/// development server while developing. Anything else opens externally.
pub fn may_navigate(url: &Url, dev_url: Option<&Url>) -> bool {
    if let Some(dev) = dev_url
        && url.origin() == dev.origin()
    {
        return true;
    }
    match url.scheme() {
        // macOS and Linux serve the app from `tauri://localhost`.
        "tauri" => url.host_str() == Some("localhost"),
        // Windows serves it from `http(s)://tauri.localhost`.
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        // Empty frames the interface creates for itself.
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        _ => false,
    }
}

/// Opens a web link in the user's browser. Refuses anything `external_url`
/// does not accept.
pub fn open_in_browser(target: &str) -> Result<(), String> {
    let url = external_url(target).ok_or_else(|| "Only web links can be opened.".to_string())?;
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    // `explorer.exe <url>` hands the link to the default browser without a
    // shell, so `&` and quotes in the URL stay literal.
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url.as_str())
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Decides one navigation of the main window: allowed links load in place,
/// web links go to the browser, and everything else is dropped.
pub fn handle_navigation(url: &Url, dev_url: Option<&Url>) -> bool {
    if may_navigate(url, dev_url) {
        return true;
    }
    if let Err(error) = open_in_browser(url.as_str()) {
        eprintln!("[luma] blocked navigation to {}: {error}", url.scheme());
    }
    false
}

pub mod commands {
    #[tauri::command]
    pub fn open_external_url(url: String) -> Result<(), String> {
        super::open_in_browser(&url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn external_url_accepts_http_and_https() {
        assert_eq!(
            external_url("https://example.com/a?b=1&c=2").map(String::from),
            Some("https://example.com/a?b=1&c=2".to_string())
        );
        assert!(external_url("http://example.com").is_some());
    }

    #[test]
    fn external_url_refuses_other_schemes_credentials_and_junk() {
        for target in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto:someone@example.com",
            "https://user@example.com",
            "https://user:secret@example.com",
            "https://:secret@example.com",
            "not a url",
            "",
            "tauri://localhost/index.html",
        ] {
            assert!(external_url(target).is_none(), "{target}");
        }
    }

    #[test]
    fn may_navigate_only_within_the_app() {
        assert!(may_navigate(&url("tauri://localhost/index.html"), None));
        assert!(may_navigate(&url("http://tauri.localhost/"), None));
        assert!(may_navigate(
            &url("https://tauri.localhost/index.html"),
            None
        ));
        assert!(may_navigate(&url("about:blank"), None));
        assert!(!may_navigate(&url("https://example.com"), None));
        assert!(!may_navigate(&url("tauri://evil/index.html"), None));
        assert!(!may_navigate(
            &url("http://tauri.localhost.evil.com/"),
            None
        ));
        assert!(!may_navigate(&url("file:///etc/passwd"), None));
        assert!(!may_navigate(&url("http://localhost:5173/"), None));
    }

    #[test]
    fn may_navigate_to_the_dev_server_in_development() {
        let dev = url("http://localhost:5173");
        assert!(may_navigate(
            &url("http://localhost:5173/src/index.html"),
            Some(&dev)
        ));
        assert!(!may_navigate(&url("http://localhost:5174/"), Some(&dev)));
        assert!(!may_navigate(&url("https://example.com"), Some(&dev)));
    }
}
