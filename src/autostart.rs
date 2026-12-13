//! Opt-in start of the Luma gateway at login.
//!
//! On macOS this is a per-user LaunchAgent. It runs `luma-core gateway` when
//! the user logs in and restarts it if it crashes, but not after a clean
//! `gateway stop`. Nothing is installed unless the user asks: the installer
//! and the desktop settings both ask first.

use anyhow::{Context, Result, bail};
use std::path::{Path, PathBuf};

pub const LABEL: &str = "com.thelumateam.luma.gateway";

/// Whether autostart is installed, and for which executable.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AutostartStatus {
    pub supported: bool,
    pub installed: bool,
    pub executable: Option<String>,
}

// Only `enable` on macOS writes the plist; other builds use these in tests.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// The LaunchAgent property list for `executable`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn plist_contents(executable: &Path) -> String {
    let executable = escape_xml(&executable.display().to_string());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{executable}</string>
        <string>gateway</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>ProcessType</key>
    <string>Background</string>
    <key>StandardOutPath</key>
    <string>/dev/null</string>
    <key>StandardErrorPath</key>
    <string>/dev/null</string>
</dict>
</plist>
"#
    )
}

/// Where the LaunchAgent lives for the user whose home is `home`.
pub fn plist_path(home: &Path) -> PathBuf {
    home.join("Library/LaunchAgents")
        .join(format!("{LABEL}.plist"))
}

/// The executable an installed LaunchAgent starts, read back from its plist.
pub fn installed_executable(contents: &str) -> Option<String> {
    let arguments = contents.split("<key>ProgramArguments</key>").nth(1)?;
    let start = arguments.find("<string>")? + "<string>".len();
    let end = arguments[start..].find("</string>")? + start;
    Some(
        arguments[start..end]
            .replace("&apos;", "'")
            .replace("&quot;", "\"")
            .replace("&gt;", ">")
            .replace("&lt;", "<")
            .replace("&amp;", "&"),
    )
}

fn home() -> Result<PathBuf> {
    dirs::home_dir().context("could not determine the home directory")
}

pub fn status() -> Result<AutostartStatus> {
    if !cfg!(target_os = "macos") {
        return Ok(AutostartStatus {
            supported: false,
            installed: false,
            executable: None,
        });
    }
    let path = plist_path(&home()?);
    let contents = std::fs::read_to_string(&path).ok();
    Ok(AutostartStatus {
        supported: true,
        installed: contents.is_some(),
        executable: contents.as_deref().and_then(installed_executable),
    })
}

#[cfg(target_os = "macos")]
fn launchctl(arguments: &[&str]) -> Result<std::process::Output> {
    std::process::Command::new("/bin/launchctl")
        .args(arguments)
        .output()
        .context("running launchctl")
}

#[cfg(target_os = "macos")]
fn user_domain() -> String {
    format!("gui/{}", unsafe { libc::getuid() })
}

/// Install (or replace) the LaunchAgent for the running executable and load it.
pub fn enable() -> Result<AutostartStatus> {
    #[cfg(target_os = "macos")]
    {
        let executable = std::env::current_exe()
            .context("locating the Luma core executable")?
            .canonicalize()
            .context("resolving the Luma core executable")?;
        let path = plist_path(&home()?);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("creating {}", parent.display()))?;
        }
        let domain = user_domain();
        // Replacing an older agent: unload it first so launchd reads the new file.
        if path.exists() {
            let _ = launchctl(&["bootout", &format!("{domain}/{LABEL}")]);
        }
        std::fs::write(&path, plist_contents(&executable))
            .with_context(|| format!("writing {}", path.display()))?;
        let output = launchctl(&["bootstrap", &domain, &path.display().to_string()])?;
        // A gateway that is already running keeps running: launchd's copy
        // exits on the gateway lock and is not restarted (clean exit).
        if !output.status.success() {
            bail!(
                "launchctl could not load the Luma gateway agent: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        status()
    }
    #[cfg(not(target_os = "macos"))]
    {
        bail!("starting the gateway at login is available on macOS only")
    }
}

/// Unload and remove the LaunchAgent. The running gateway keeps running.
pub fn disable() -> Result<AutostartStatus> {
    #[cfg(target_os = "macos")]
    {
        let path = plist_path(&home()?);
        if path.exists() {
            let _ = launchctl(&["bootout", &format!("{}/{LABEL}", user_domain())]);
            std::fs::remove_file(&path).with_context(|| format!("removing {}", path.display()))?;
        }
        status()
    }
    #[cfg(not(target_os = "macos"))]
    {
        bail!("starting the gateway at login is available on macOS only")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plist_runs_the_gateway_at_login_and_restarts_only_after_crashes() {
        let contents = plist_contents(Path::new(
            "/Applications/Luma.app/Contents/Resources/luma-core",
        ));
        assert!(contents.contains(&format!("<string>{LABEL}</string>")));
        assert!(contents.contains("<string>gateway</string>"));
        assert!(contents.contains("<key>RunAtLoad</key>\n    <true/>"));
        assert!(contents.contains("<key>SuccessfulExit</key>\n        <false/>"));
        assert_eq!(
            installed_executable(&contents).as_deref(),
            Some("/Applications/Luma.app/Contents/Resources/luma-core")
        );
    }

    #[test]
    fn executable_paths_are_escaped_and_read_back_unchanged() {
        let path = "/Users/a&b/<odd> \"name\"/luma-core";
        let contents = plist_contents(Path::new(path));
        assert!(!contents.contains("a&b"));
        assert!(contents.contains("a&amp;b"));
        assert_eq!(installed_executable(&contents).as_deref(), Some(path));
    }

    #[test]
    fn the_agent_lives_in_the_users_launch_agents_folder() {
        assert_eq!(
            plist_path(Path::new("/Users/someone")),
            Path::new("/Users/someone/Library/LaunchAgents/com.thelumateam.luma.gateway.plist")
        );
    }
}
