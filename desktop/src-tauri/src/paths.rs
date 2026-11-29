//! Where Desktop and Core keep their files, and what the installer recorded.

use std::path::{Path, PathBuf};

#[derive(Debug, Default, PartialEq, Eq)]
pub struct InstallRecord {
    pub luma_home: Option<String>,
    pub user_name: Option<String>,
    pub default_workspace: Option<String>,
}

fn config_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| PathBuf::from("."))
}

/// Desktop's own files. Electron named this after the product.
pub fn desktop_dir() -> PathBuf {
    config_dir().join("Luma")
}

/// Files shared with Core.
pub fn core_dir() -> PathBuf {
    config_dir().join("luma")
}

/// A record that is missing or unreadable must never stop the app.
pub fn read_install_record(dir: &Path) -> InstallRecord {
    let Some(saved) = std::fs::read_to_string(dir.join("install.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
    else {
        return InstallRecord::default();
    };
    let text = |key: &str| {
        saved
            .get(key)
            .and_then(|value| value.as_str())
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned)
    };
    InstallRecord {
        luma_home: text("luma_home"),
        user_name: text("user_name"),
        default_workspace: text("default_workspace"),
    }
}

/// The installed Core: where the installer put it, else the default location.
pub fn find_installed_core(record: &InstallRecord, home: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "luma-core.exe"
    } else {
        "luma-core"
    };
    let default_home = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(|data| PathBuf::from(data).join("Luma"))
    } else {
        Some(home.join(".local/share/luma"))
    };
    [record.luma_home.as_ref().map(PathBuf::from), default_home]
        .into_iter()
        .flatten()
        .map(|root| root.join("bin").join(name))
        .find(|candidate| candidate.is_file())
}

pub fn default_workspace(record: &InstallRecord, home: &Path) -> PathBuf {
    record
        .default_workspace
        .as_ref()
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
        .unwrap_or_else(|| home.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn missing_or_invalid_record_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_install_record(dir.path()), InstallRecord::default());
        for contents in ["not json", "[1]", "null"] {
            fs::write(dir.path().join("install.json"), contents).unwrap();
            assert_eq!(read_install_record(dir.path()), InstallRecord::default());
        }
    }

    #[test]
    fn blank_fields_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("install.json"),
            r#"{"luma_home":"/opt/luma","user_name":"  ","default_workspace":7}"#,
        )
        .unwrap();
        let record = read_install_record(dir.path());
        assert_eq!(record.luma_home.as_deref(), Some("/opt/luma"));
        assert_eq!(record.user_name, None);
        assert_eq!(record.default_workspace, None);
    }

    #[test]
    fn installed_core_prefers_recorded_home_then_default() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "luma-core.exe"
        } else {
            "luma-core"
        };
        let user = dir.path().join("user");
        // Windows takes its default from LOCALAPPDATA, which a test cannot move safely.
        if cfg!(windows) {
            return;
        }
        let fallback = user.join(".local/share/luma/bin").join(name);
        fs::create_dir_all(fallback.parent().unwrap()).unwrap();
        fs::write(&fallback, "").unwrap();

        let recorded_home = dir.path().join("custom");
        let record = InstallRecord {
            luma_home: Some(recorded_home.to_string_lossy().into_owned()),
            ..Default::default()
        };
        assert_eq!(find_installed_core(&record, &user), Some(fallback.clone()));

        let recorded = recorded_home.join("bin").join(name);
        fs::create_dir_all(recorded.parent().unwrap()).unwrap();
        fs::write(&recorded, "").unwrap();
        assert_eq!(find_installed_core(&record, &user), Some(recorded));

        assert_eq!(
            find_installed_core(&InstallRecord::default(), &dir.path().join("nobody")),
            None
        );
    }

    #[test]
    fn default_workspace_falls_back_to_home_when_not_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let file = dir.path().join("file");
        fs::write(&file, "").unwrap();
        let with = |path: &Path| InstallRecord {
            default_workspace: Some(path.to_string_lossy().into_owned()),
            ..Default::default()
        };
        assert_eq!(default_workspace(&with(dir.path()), &home), dir.path());
        assert_eq!(default_workspace(&with(&file), &home), home);
        assert_eq!(default_workspace(&InstallRecord::default(), &home), home);
    }
}
