//! `luma doctor`: finds what is broken in an installation.

use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use crate::install::InstallRecord;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Ok,
    Warning,
    Failed,
}

#[derive(Debug)]
pub struct Check {
    pub name: &'static str,
    pub status: Status,
    pub detail: String,
}

impl Check {
    fn new(name: &'static str, status: Status, detail: impl Into<String>) -> Self {
        Self {
            name,
            status,
            detail: detail.into(),
        }
    }
}

type Lookup<'a> = &'a dyn Fn(&str) -> Option<OsString>;

/// `lookup` reads the environment Core runs with.
pub fn diagnose(
    home: Option<&Path>,
    record: &InstallRecord,
    config: &Path,
    lookup: Lookup,
) -> Vec<Check> {
    let mut checks = vec![match home {
        Some(home) => Check::new("Installation", Status::Ok, home.display().to_string()),
        None => Check::new(
            "Installation",
            Status::Warning,
            "this Core was not set up by the installer",
        ),
    }];

    let node = lookup("LUMA_NODE_BIN").map(PathBuf::from);
    checks.push(runnable(
        "Node.js",
        node.or_else(|| find_on_path("node", lookup)),
    ));
    checks.push(runnable("ripgrep", find_on_path("rg", lookup)));
    checks.push(runnable("Git", find_on_path("git", lookup)));
    checks.push(playwright(lookup));
    checks.push(chromium(lookup));
    checks.push(model_settings(config));

    if let Some(home) = home {
        checks.push(install_record(home, record));
        checks.push(desktop_app(home, lookup));
        checks.extend(webview_runtime(home, Os::current(), &|desktop| {
            webview_missing(desktop, lookup)
        }));
    }

    checks
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Os {
    Mac,
    Windows,
    Linux,
}

impl Os {
    fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Mac
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// Whether the desktop app's web view runtime is missing; `None` when that
/// could not be checked.
type WebViewProbe<'a> = &'a dyn Fn(&Path) -> Option<bool>;

/// The Tauri desktop app draws its window with the system's web view:
/// WebKitGTK 4.1 on Linux and Microsoft Edge WebView2 on Windows. macOS always
/// has one, and older Electron releases bring their own.
fn webview_runtime(home: &Path, os: Os, probe: WebViewProbe) -> Option<Check> {
    if os == Os::Mac {
        return None;
    }
    let bundle = fs::read_to_string(home.join("bundle.json")).ok()?;
    let components = serde_json::from_str::<serde_json::Value>(&bundle).ok()?;
    let tauri = components["components"]
        .as_array()?
        .iter()
        .any(|component| component == "tauri-desktop");
    if !tauri {
        return None;
    }
    let (runtime, fix) = match os {
        Os::Windows => (
            "Microsoft Edge WebView2",
            "install the Evergreen WebView2 Runtime from https://developer.microsoft.com/microsoft-edge/webview2/",
        ),
        _ => (
            "WebKitGTK 4.1",
            "install libwebkit2gtk-4.1-0 (Debian, Ubuntu), webkit2gtk4.1 (Fedora) or webkit2gtk-4.1 (Arch)",
        ),
    };
    Some(match probe(&home.join("desktop")) {
        Some(true) => Check::new(
            "Web view",
            Status::Failed,
            format!("{runtime} is missing, so Luma Desktop cannot open; {fix}"),
        ),
        Some(false) => Check::new("Web view", Status::Ok, runtime),
        None => Check::new(
            "Web view",
            Status::Warning,
            format!("could not check for {runtime}"),
        ),
    })
}

#[cfg(windows)]
fn webview_missing(_desktop: &Path, _lookup: Lookup) -> Option<bool> {
    const CLIENT: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let installed = [
        format!(r"HKLM\SOFTWARE\WOW6432Node\{CLIENT}"),
        format!(r"HKLM\SOFTWARE\{CLIENT}"),
        format!(r"HKCU\Software\{CLIENT}"),
    ]
    .iter()
    .any(|key| {
        Command::new("reg")
            .args(["query", key, "/v", "pv"])
            .stdin(Stdio::null())
            .output()
            .is_ok_and(|output| {
                let text = String::from_utf8_lossy(&output.stdout);
                output.status.success()
                    && text.lines().any(|line| {
                        let mut fields = line.split_whitespace();
                        fields.next() == Some("pv")
                            && fields.nth(1).is_some_and(|version| version != "0.0.0.0")
                    })
            })
    });
    Some(!installed)
}

#[cfg(not(windows))]
fn webview_missing(desktop: &Path, lookup: Lookup) -> Option<bool> {
    let ldd = find_on_path("ldd", lookup)?;
    let output = Command::new(ldd)
        .arg(desktop.join("Luma"))
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    Some(text.lines().any(|line| {
        (line.contains("libwebkit2gtk-4.1") || line.contains("libjavascriptcoregtk-4.1"))
            && line.contains("not found")
    }))
}

/// One line per check.
pub fn render(checks: &[Check]) -> String {
    checks
        .iter()
        .map(|check| {
            let mark = match check.status {
                Status::Ok => "ok  ",
                Status::Warning => "warn",
                Status::Failed => "FAIL",
            };
            format!("{mark}  {:<16}{}\n", check.name, check.detail)
        })
        .collect()
}

fn find_on_path(program: &str, lookup: Lookup) -> Option<PathBuf> {
    let file = format!("{program}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(&lookup("PATH")?)
        .map(|directory| directory.join(&file))
        .find(|candidate| candidate.is_file())
}

fn runnable(name: &'static str, program: Option<PathBuf>) -> Check {
    let Some(program) = program else {
        return Check::new(name, Status::Failed, "not found");
    };
    let result = Command::new(&program)
        .arg("--version")
        .stdin(Stdio::null())
        .output();
    match result {
        Ok(output) if output.status.success() => {
            let version = String::from_utf8_lossy(&output.stdout);
            let version = version.lines().next().unwrap_or_default().trim();
            Check::new(name, Status::Ok, version)
        }
        _ => Check::new(
            name,
            Status::Failed,
            format!("{} does not run", program.display()),
        ),
    }
}

fn playwright(lookup: Lookup) -> Check {
    match lookup("LUMA_PLAYWRIGHT_MODULE").map(PathBuf::from) {
        Some(module) if module.join("package.json").is_file() => {
            Check::new("Playwright", Status::Ok, module.display().to_string())
        }
        Some(module) => Check::new(
            "Playwright",
            Status::Failed,
            format!("missing from {}", module.display()),
        ),
        None => Check::new("Playwright", Status::Warning, "location is not set"),
    }
}

fn chromium(lookup: Lookup) -> Check {
    let Some(browsers) = lookup("PLAYWRIGHT_BROWSERS_PATH").map(PathBuf::from) else {
        return Check::new("Chromium", Status::Warning, "location is not set");
    };
    let installed = fs::read_dir(&browsers).is_ok_and(|entries| {
        entries
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().starts_with("chromium"))
    });
    if installed {
        Check::new("Chromium", Status::Ok, browsers.display().to_string())
    } else {
        Check::new(
            "Chromium",
            Status::Failed,
            format!("not installed in {}", browsers.display()),
        )
    }
}

fn model_settings(path: &Path) -> Check {
    let name = "Model settings";
    let Ok(content) = fs::read_to_string(path) else {
        return Check::new(name, Status::Warning, "not set up yet; run `luma setup`");
    };
    match toml::from_str::<crate::config::Config>(&content) {
        Ok(config) => Check::new(
            name,
            Status::Ok,
            format!("{} / {}", config.model.provider, config.model.name),
        ),
        // The parse error quotes the file, which holds API keys.
        Err(_) => Check::new(
            name,
            Status::Failed,
            format!("{} cannot be read", path.display()),
        ),
    }
}

fn install_record(home: &Path, record: &InstallRecord) -> Check {
    let name = "Install record";
    let Some(recorded) = record.luma_home.as_deref() else {
        return Check::new(name, Status::Failed, "missing");
    };
    let same = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if same(Path::new(recorded)) == same(home) {
        Check::new(name, Status::Ok, "matches this installation")
    } else {
        Check::new(
            name,
            Status::Failed,
            format!("names another installation: {recorded}"),
        )
    }
}

/// The application and, where it is separate, its launcher entry.
fn desktop_app(home: &Path, lookup: Lookup) -> Check {
    let directory = |variable: &str| lookup(variable).map(PathBuf::from);
    let required: Vec<Option<PathBuf>> = if cfg!(target_os = "macos") {
        vec![directory("HOME").map(|user| user.join("Applications/Luma.app/Contents/MacOS/Luma"))]
    } else if cfg!(windows) {
        vec![
            Some(home.join("desktop").join("Luma.exe")),
            directory("APPDATA")
                .map(|data| data.join("Microsoft/Windows/Start Menu/Programs/Luma.lnk")),
        ]
    } else {
        let data = directory("XDG_DATA_HOME")
            .or_else(|| directory("HOME").map(|user| user.join(".local/share")));
        vec![
            Some(home.join("desktop/Luma")),
            data.map(|data| data.join("applications/luma.desktop")),
        ]
    };
    match required.into_iter().flatten().find(|path| !path.is_file()) {
        Some(missing) => Check::new(
            "Desktop app",
            Status::Failed,
            format!("missing {}", missing.display()),
        ),
        None => Check::new("Desktop app", Status::Ok, "installed"),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{collections::HashMap, os::unix::fs::symlink};

    struct Fixture {
        root: tempfile::TempDir,
        env: HashMap<&'static str, OsString>,
        record: InstallRecord,
    }

    impl Fixture {
        fn path(&self, relative: &str) -> PathBuf {
            self.root.path().join(relative)
        }

        fn write(&self, relative: &str, content: &str) {
            let path = self.path(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }

        /// Puts a system program at `relative`. Running a script written here
        /// fails on Linux when another test forks while it is still open.
        fn tool(&self, relative: &str, program: &str) {
            let path = self.path(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let _ = fs::remove_file(&path);
            symlink(program, path).unwrap();
        }

        /// An installation in which every check passes.
        fn healthy() -> Self {
            let root = tempfile::tempdir().unwrap();
            let mut fixture = Self {
                root,
                env: HashMap::new(),
                record: InstallRecord::default(),
            };
            for relative in ["luma/runtime/node/bin/node", "tools/rg", "tools/git"] {
                fixture.tool(relative, "/usr/bin/true");
            }
            fixture.write("luma/runtime/node_modules/playwright/package.json", "{}");
            fixture.write("browsers/chromium-1234/marker", "");
            fixture.write(
                "config/config.toml",
                "[model]\nprovider = \"ollama\"\nendpoint = \"http://x\"\nname = \"m\"\n",
            );
            if cfg!(target_os = "macos") {
                fixture.write("user/Applications/Luma.app/Contents/MacOS/Luma", "");
            } else {
                fixture.write("luma/desktop/Luma", "");
                fixture.write("user/.local/share/applications/luma.desktop", "");
            }
            fixture.record.luma_home = Some(fixture.path("luma").display().to_string());
            for (key, relative) in [
                ("HOME", "user"),
                ("PATH", "tools"),
                ("LUMA_NODE_BIN", "luma/runtime/node/bin/node"),
                (
                    "LUMA_PLAYWRIGHT_MODULE",
                    "luma/runtime/node_modules/playwright",
                ),
                ("PLAYWRIGHT_BROWSERS_PATH", "browsers"),
            ] {
                let value = fixture.path(relative).into_os_string();
                fixture.env.insert(key, value);
            }
            fixture
        }

        fn diagnose(&self) -> Vec<Check> {
            diagnose(
                Some(&self.path("luma")),
                &self.record,
                &self.path("config/config.toml"),
                &|key| self.env.get(key).cloned(),
            )
        }

        /// The names of the checks that are not passing, with their status.
        fn problems(&self) -> Vec<(&'static str, Status)> {
            self.diagnose()
                .into_iter()
                .filter(|check| check.status != Status::Ok)
                .map(|check| (check.name, check.status))
                .collect()
        }
    }

    #[test]
    fn a_healthy_installation_has_no_problems() {
        assert_eq!(Fixture::healthy().problems(), []);
    }

    #[test]
    fn each_missing_or_broken_part_is_reported_by_itself() {
        let app = if cfg!(target_os = "macos") {
            "user/Applications/Luma.app/Contents/MacOS/Luma"
        } else {
            "user/.local/share/applications/luma.desktop"
        };
        for (relative, name) in [
            ("luma/runtime/node/bin/node", "Node.js"),
            ("tools/rg", "ripgrep"),
            ("tools/git", "Git"),
            (
                "luma/runtime/node_modules/playwright/package.json",
                "Playwright",
            ),
            ("browsers/chromium-1234/marker", "Chromium"),
            (app, "Desktop app"),
        ] {
            let fixture = Fixture::healthy();
            let path = fixture.path(relative);
            fs::remove_file(&path).unwrap();
            if name == "Chromium" {
                fs::remove_dir(path.parent().unwrap()).unwrap();
            }
            assert_eq!(fixture.problems(), [(name, Status::Failed)], "{relative}");
        }
    }

    #[test]
    fn a_tool_that_cannot_run_fails() {
        let fixture = Fixture::healthy();
        fixture.tool("tools/rg", "/usr/bin/false");
        assert_eq!(fixture.problems(), [("ripgrep", Status::Failed)]);
    }

    #[test]
    fn model_settings_may_be_missing_but_not_broken() {
        let fixture = Fixture::healthy();
        fs::remove_file(fixture.path("config/config.toml")).unwrap();
        assert_eq!(fixture.problems(), [("Model settings", Status::Warning)]);
        fixture.write("config/config.toml", "not = [valid");
        assert_eq!(fixture.problems(), [("Model settings", Status::Failed)]);
    }

    #[test]
    fn a_record_naming_another_installation_fails() {
        let mut fixture = Fixture::healthy();
        fixture.record.luma_home = Some("/somewhere/else".into());
        assert_eq!(fixture.problems(), [("Install record", Status::Failed)]);
    }

    fn webview(fixture: &Fixture, os: Os, missing: Option<bool>) -> Option<Check> {
        webview_runtime(&fixture.path("luma"), os, &|desktop| {
            assert_eq!(desktop, fixture.path("luma/desktop"));
            missing
        })
    }

    #[test]
    fn desktop_app_reports_missing_webview_runtime() {
        let fixture = Fixture::healthy();
        fixture.write(
            "luma/bundle.json",
            r#"{"components": ["core", "tauri-desktop"]}"#,
        );
        for (os, runtime) in [
            (Os::Linux, "WebKitGTK 4.1"),
            (Os::Windows, "Microsoft Edge WebView2"),
        ] {
            let missing = webview(&fixture, os, Some(true)).unwrap();
            assert_eq!((missing.name, missing.status), ("Web view", Status::Failed));
            assert!(missing.detail.contains(runtime), "{}", missing.detail);
            let present = webview(&fixture, os, Some(false)).unwrap();
            assert_eq!(present.status, Status::Ok);
            let unknown = webview(&fixture, os, None).unwrap();
            assert_eq!(unknown.status, Status::Warning);
        }
        assert!(webview(&fixture, Os::Mac, Some(true)).is_none());
    }

    #[test]
    fn electron_releases_are_not_checked_for_a_webview_runtime() {
        let fixture = Fixture::healthy();
        assert!(webview(&fixture, Os::Linux, Some(true)).is_none());
        fixture.write(
            "luma/bundle.json",
            r#"{"components": ["core", "electron-desktop"]}"#,
        );
        assert!(webview(&fixture, Os::Linux, Some(true)).is_none());
        assert!(webview(&fixture, Os::Windows, Some(true)).is_none());
    }

    #[test]
    fn a_source_build_is_not_checked_as_an_installation() {
        let fixture = Fixture::healthy();
        let checks = diagnose(
            None,
            &InstallRecord::default(),
            &fixture.path("config/config.toml"),
            &|key| fixture.env.get(key).cloned(),
        );
        assert_eq!(checks[0].status, Status::Warning);
        assert!(
            checks
                .iter()
                .all(|check| !["Desktop app", "Install record"].contains(&check.name))
        );
    }
}
