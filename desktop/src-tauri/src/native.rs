//! Native desktop integrations shared by the Tauri renderer.

use crate::{core::Core, paths};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

const MAX_SKILL_BYTES: usize = 256 * 1024;

/// The shared cache used by Core and the desktop shell.
fn cache_directory() -> Result<PathBuf, String> {
    let root = std::env::var_os("LUMA_CACHE_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::cache_dir().map(|path| path.join("luma")))
        .ok_or("Could not determine the Luma cache directory.")?;
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    root.canonicalize().map_err(|error| error.to_string())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPreferences {
    pub enabled: bool,
    pub quiet_hours_enabled: bool,
    pub quiet_start: String,
    pub quiet_end: String,
    pub muted_agents: Vec<String>,
}

impl Default for NotificationPreferences {
    fn default() -> Self {
        Self {
            enabled: true,
            quiet_hours_enabled: false,
            quiet_start: "22:00".into(),
            quiet_end: "08:00".into(),
            muted_agents: Vec::new(),
        }
    }
}

impl NotificationPreferences {
    fn parse(value: Value) -> Self {
        let defaults = Self::default();
        let time = |key: &str, fallback: &str| {
            value[key]
                .as_str()
                .filter(|candidate| valid_time(candidate))
                .unwrap_or(fallback)
                .to_owned()
        };
        Self {
            enabled: value["enabled"].as_bool().unwrap_or(defaults.enabled),
            quiet_hours_enabled: value["quietHoursEnabled"]
                .as_bool()
                .unwrap_or(defaults.quiet_hours_enabled),
            quiet_start: time("quietStart", &defaults.quiet_start),
            quiet_end: time("quietEnd", &defaults.quiet_end),
            muted_agents: value["mutedAgents"]
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .take(500)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

fn valid_time(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 5
        && bytes[2] == b':'
        && bytes[..2].iter().all(u8::is_ascii_digit)
        && bytes[3..].iter().all(u8::is_ascii_digit)
        && value[..2].parse::<u8>().is_ok_and(|hour| hour < 24)
        && value[3..].parse::<u8>().is_ok_and(|minute| minute < 60)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoreBinarySettings {
    pub mode: String,
    pub custom_path: Option<String>,
}

impl Default for CoreBinarySettings {
    fn default() -> Self {
        Self {
            mode: "bundled".into(),
            custom_path: None,
        }
    }
}

fn read_json(path: &Path) -> Value {
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str(&contents).ok())
        .unwrap_or(Value::Null)
}

fn write_private(path: &Path, contents: &str) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid settings path.")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    fs::write(path, contents).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn core_settings_path() -> PathBuf {
    paths::desktop_dir().join("core-binary.json")
}

pub fn selected_core_binary(resource_dir: Option<&Path>) -> PathBuf {
    if let Some(path) = std::env::var_os("LUMA_BINARY") {
        return path.into();
    }
    let settings = CoreBinarySettings::from_value(read_json(&core_settings_path()));
    match settings.mode.as_str() {
        "custom" => settings
            .custom_path
            .map(PathBuf::from)
            .unwrap_or_else(|| bundled_or_path(resource_dir)),
        "path" => binary_name().into(),
        _ => bundled_or_path(resource_dir),
    }
}

impl CoreBinarySettings {
    fn from_value(value: Value) -> Self {
        match value["mode"].as_str() {
            Some("path") => Self {
                mode: "path".into(),
                custom_path: None,
            },
            Some("custom") => Self {
                mode: "custom".into(),
                custom_path: value["customPath"]
                    .as_str()
                    .filter(|path| !path.trim().is_empty())
                    .map(str::to_owned),
            },
            _ => Self::default(),
        }
    }
}

fn binary_name() -> &'static str {
    if cfg!(windows) {
        "luma-core.exe"
    } else {
        "luma-core"
    }
}

fn bundled_or_path(resource_dir: Option<&Path>) -> PathBuf {
    if tauri::is_dev() {
        let target = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target");
        // `npm run tauri:dev` rebuilds the release Core, but a developer may
        // have built a debug one since; run whichever is newer.
        if let Some(binary) =
            newest(["debug", "release"].map(|profile| target.join(profile).join(binary_name())))
        {
            return binary;
        }
    }
    let record = paths::read_install_record(&paths::core_dir());
    let home = dirs::home_dir().unwrap_or_default();
    paths::find_installed_core(&record, &home).unwrap_or_else(|| {
        resource_dir
            .map(|directory| directory.join(binary_name()))
            .unwrap_or_else(|| binary_name().into())
    })
}

/// The most recently modified of the files that exist.
fn newest(candidates: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    candidates
        .into_iter()
        .filter_map(|path| {
            let metadata = fs::metadata(&path)
                .ok()
                .filter(|metadata| metadata.is_file())?;
            Some((metadata.modified().ok()?, path))
        })
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

fn open_path(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("explorer.exe");
        command
    };
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    command.arg(path);
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn skill_root() -> PathBuf {
    paths::core_dir().join("skills")
}

fn valid_skill_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        && name
            .as_bytes()
            .first()
            .is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

fn validate_skill(name: &str, content: &str) -> Result<(), String> {
    if !valid_skill_name(name) {
        return Err("Invalid skill name.".into());
    }
    if content.trim().is_empty() {
        return Err("Skill content cannot be empty.".into());
    }
    if content.len() > MAX_SKILL_BYTES {
        return Err("A skill must be 256 KiB or smaller.".into());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Skill {
    name: String,
    content: String,
    source: String,
}

pub mod commands {
    use super::*;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_dialog::DialogExt;

    #[tauri::command]
    pub fn get_cache_directory() -> Result<String, String> {
        cache_directory().map(|path| path.to_string_lossy().into_owned())
    }

    #[tauri::command]
    pub async fn list_cache_files() -> Result<Vec<crate::workspace::Node>, String> {
        tauri::async_runtime::spawn_blocking(|| {
            let root = cache_directory()?;
            crate::workspace::tree(&root)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn read_cache_file(path: String) -> Result<String, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let root = cache_directory()?;
            crate::workspace::read_file(&root, &path)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub fn get_notification_preferences() -> NotificationPreferences {
        NotificationPreferences::parse(read_json(&paths::desktop_dir().join("notifications.json")))
    }

    #[tauri::command]
    pub fn set_notification_preferences(value: Value) -> Result<NotificationPreferences, String> {
        let next = NotificationPreferences::parse(value);
        write_private(
            &paths::desktop_dir().join("notifications.json"),
            &format!(
                "{}\n",
                serde_json::to_string_pretty(&next).map_err(|error| error.to_string())?
            ),
        )?;
        Ok(next)
    }

    #[tauri::command]
    pub fn get_install_user_name() -> Option<String> {
        paths::read_install_record(&paths::core_dir()).user_name
    }

    #[tauri::command]
    pub fn get_core_binary(app: AppHandle) -> Value {
        let settings = CoreBinarySettings::from_value(read_json(&core_settings_path()));
        let binary = selected_core_binary(app.path().resource_dir().ok().as_deref());
        let installed = paths::find_installed_core(
            &paths::read_install_record(&paths::core_dir()),
            &dirs::home_dir().unwrap_or_default(),
        );
        json!({
            "mode": settings.mode,
            "customPath": settings.custom_path,
            "binary": binary,
            "installed": installed.as_ref() == Some(&binary),
            "environmentOverride": std::env::var_os("LUMA_BINARY").is_some(),
        })
    }

    #[tauri::command]
    pub async fn choose_core_binary(app: AppHandle) -> Result<Option<String>, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let mut dialog = app.dialog().file().set_title("Choose Luma core executable");
            if let Some(window) = app.get_webview_window("main") {
                dialog = dialog.set_parent(&window);
            }
            let Some(file) = dialog.blocking_pick_file() else {
                return Ok(None);
            };
            let path = file.into_path().map_err(|error| error.to_string())?;
            if !path.is_file() {
                return Err(
                    "The selected Luma core file does not exist or is not a regular file.".into(),
                );
            }
            Ok(Some(path.to_string_lossy().into_owned()))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn set_core_binary(
        app: AppHandle,
        core: tauri::State<'_, Core>,
        settings: CoreBinarySettings,
    ) -> Result<Value, String> {
        if !["bundled", "path", "custom"].contains(&settings.mode.as_str()) {
            return Err("Invalid Luma core source selection.".into());
        }
        let custom = settings.mode == "custom";
        let next = CoreBinarySettings {
            mode: settings.mode,
            custom_path: if custom {
                let raw = settings
                    .custom_path
                    .ok_or("Choose an absolute path to the custom Luma core executable.")?;
                let path = PathBuf::from(raw);
                if !path.is_absolute() {
                    return Err(
                        "Choose an absolute path to the custom Luma core executable.".into(),
                    );
                }
                let metadata = fs::metadata(&path).map_err(
                    |_| "The selected Luma core file does not exist or is not a regular file.",
                )?;
                if !metadata.is_file() {
                    return Err(
                        "The selected Luma core file does not exist or is not a regular file."
                            .into(),
                    );
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if metadata.permissions().mode() & 0o111 == 0 {
                        return Err("The selected Luma core file is not executable.".into());
                    }
                }
                Some(path.to_string_lossy().into_owned())
            } else {
                None
            },
        };
        write_private(
            &core_settings_path(),
            &format!(
                "{}\n",
                serde_json::to_string_pretty(&next).map_err(|error| error.to_string())?
            ),
        )?;
        let core = core.inner().clone();
        tauri::async_runtime::spawn_blocking(move || core.restart_and_wait())
            .await
            .map_err(|error| error.to_string())??;
        Ok(get_core_binary(app))
    }

    #[tauri::command]
    pub fn get_gateway_info() -> Value {
        let directory = paths::core_dir();
        let endpoint = if cfg!(windows) {
            "127.0.0.1:39271".into()
        } else {
            directory
                .join("gateway.sock")
                .to_string_lossy()
                .into_owned()
        };
        json!({
            "directory": directory,
            "endpoint": endpoint,
            "runtimeDatabase": directory.join("runtime.sqlite3"),
            "logFile": directory.join("luma.log"),
        })
    }

    #[tauri::command]
    pub async fn gateway_command(
        app: AppHandle,
        workspace: tauri::State<'_, crate::workspace::Workspace>,
        command: String,
    ) -> Result<String, String> {
        if !["status", "start", "stop", "restart"].contains(&command.as_str()) {
            return Err("Unsupported gateway command.".into());
        }
        let binary = selected_core_binary(app.path().resource_dir().ok().as_deref());
        let current = workspace.current();
        tauri::async_runtime::spawn_blocking(move || {
            let output = Command::new(binary)
                .args(["gateway", command.as_str()])
                .current_dir(current)
                .output()
                .map_err(|error| error.to_string())?;
            if output.status.success() {
                Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
            } else {
                let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                Err(if error.is_empty() {
                    format!(
                        "luma-core gateway {command} exited with {status}.",
                        status = output.status
                    )
                } else {
                    error
                })
            }
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn get_gateway_logs(lines: Option<usize>) -> Result<String, String> {
        let path = paths::core_dir().join("luma.log");
        let count = lines.unwrap_or(100).clamp(1, 500);
        tauri::async_runtime::spawn_blocking(move || {
            let contents = fs::read_to_string(path).unwrap_or_default();
            Ok(contents
                .lines()
                .filter(|line| !line.is_empty())
                .rev()
                .take(count)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n"))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub fn open_gateway_log() -> Result<Value, String> {
        let log = paths::core_dir().join("luma.log");
        if !log.is_file() {
            return Err("The gateway log file does not exist yet.".into());
        }
        open_path(&log)?;
        Ok(json!({ "ok": true }))
    }

    #[tauri::command]
    pub async fn get_skills(app: AppHandle) -> Result<Vec<Skill>, String> {
        let resource_dir = app
            .path()
            .resource_dir()
            .map_err(|error| error.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            let personal_root = skill_root();
            let bundled_root = if cfg!(debug_assertions) {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../skills")
            } else {
                resource_dir.join("skills")
            };
            fs::create_dir_all(&personal_root).map_err(|error| error.to_string())?;
            let mut skills = std::collections::BTreeMap::new();
            for (root, source) in [(&bundled_root, "built-in"), (&personal_root, "personal")] {
                let entries = match fs::read_dir(root) {
                    Ok(entries) => entries,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(error) => return Err(error.to_string()),
                };
                for entry in entries {
                    let entry = entry.map_err(|error| error.to_string())?;
                    if !entry
                        .file_type()
                        .map_err(|error| error.to_string())?
                        .is_dir()
                    {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if !valid_skill_name(&name) {
                        continue;
                    }
                    let Ok(content) = fs::read_to_string(entry.path().join("SKILL.md")) else {
                        continue;
                    };
                    skills.insert(
                        name.clone(),
                        Skill {
                            name,
                            content,
                            source: source.into(),
                        },
                    );
                }
            }
            Ok(skills.into_values().collect())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn create_skill(
        name: String,
        description: String,
        instructions: String,
    ) -> Result<Skill, String> {
        if !valid_skill_name(&name) {
            return Err("Skill names must use lowercase letters, numbers, and hyphens.".into());
        }
        if description.trim().is_empty() || instructions.trim().is_empty() {
            return Err("A description and instructions are required.".into());
        }
        let content = format!(
            "---\nname: {name}\ndescription: {}\n---\n\n{}\n",
            serde_json::to_string(description.trim().replace(['\r', '\n'], " ").as_str())
                .map_err(|error| error.to_string())?,
            instructions.trim()
        );
        validate_skill(&name, &content)?;
        tauri::async_runtime::spawn_blocking(move || {
            let directory = skill_root().join(&name);
            fs::create_dir_all(skill_root()).map_err(|error| error.to_string())?;
            fs::create_dir(&directory).map_err(|error| error.to_string())?;
            if let Err(error) = fs::write(directory.join("SKILL.md"), &content) {
                let _ = fs::remove_dir_all(directory);
                return Err(error.to_string());
            }
            Ok(Skill {
                name,
                content,
                source: "personal".into(),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn save_skill(name: String, content: String) -> Result<Skill, String> {
        validate_skill(&name, &content)?;
        tauri::async_runtime::spawn_blocking(move || {
            let directory = skill_root().join(&name);
            if !directory.is_dir() {
                return Err("The selected skill does not exist.".into());
            }
            let content = if content.ends_with('\n') {
                content
            } else {
                format!("{content}\n")
            };
            fs::write(directory.join("SKILL.md"), &content).map_err(|error| error.to_string())?;
            Ok(Skill {
                name,
                content,
                source: "personal".into(),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn delete_skill(name: String) -> Result<Value, String> {
        if !valid_skill_name(&name) {
            return Err("Invalid skill name.".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            fs::remove_dir_all(skill_root().join(name)).map_err(|error| error.to_string())?;
            Ok(json!({ "deleted": true }))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn open_extension_folder(kind: String) -> Result<Value, String> {
        let directory = match kind.as_str() {
            "skills" | "plugins" | "mcp" => paths::core_dir().join(kind),
            _ => return Err("Invalid extension folder.".into()),
        };
        tauri::async_runtime::spawn_blocking(move || {
            fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
            open_path(&directory)?;
            Ok(json!({ "ok": true }))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub async fn choose_plugin_package(app: AppHandle) -> Result<Option<String>, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let mut dialog = app.dialog().file().set_title("Choose plugin folder");
            if let Some(window) = app.get_webview_window("main") {
                dialog = dialog.set_parent(&window);
            }
            let Some(folder) = dialog.blocking_pick_folder() else {
                return Ok(None);
            };
            let path = folder.into_path().map_err(|error| error.to_string())?;
            if !path.is_dir() {
                return Err("The selected plugin package must be a folder.".into());
            }
            Ok(Some(path.to_string_lossy().into_owned()))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    pub fn toggle_fullscreen(app: AppHandle) -> Result<bool, String> {
        let window = app
            .get_webview_window("main")
            .ok_or("The Luma window is not available.")?;
        let fullscreen = !window.is_fullscreen().map_err(|error| error.to_string())?;
        window
            .set_fullscreen(fullscreen)
            .map_err(|error| error.to_string())?;
        Ok(fullscreen)
    }

    #[tauri::command]
    pub fn set_titlebar_theme(app: AppHandle, appearance: String) -> Result<Value, String> {
        let theme = match appearance.as_str() {
            "light" => tauri::Theme::Light,
            "dark" => tauri::Theme::Dark,
            _ => return Err("Invalid appearance.".into()),
        };
        if let Some(window) = app.get_webview_window("main") {
            window
                .set_theme(Some(theme))
                .map_err(|error| error.to_string())?;
        }
        Ok(json!({ "ok": true }))
    }

    #[tauri::command]
    pub fn quit(app: AppHandle) -> Value {
        app.exit(0);
        json!({ "ok": true })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_preferences_match_desktop_defaults_and_normalize_bad_values() {
        assert_eq!(
            NotificationPreferences::parse(Value::Null),
            NotificationPreferences::default()
        );
        let parsed = NotificationPreferences::parse(json!({
            "enabled": false,
            "quietHoursEnabled": true,
            "quietStart": "25:90",
            "quietEnd": "07:30",
            "mutedAgents": ["one", 2, "two"]
        }));
        assert!(!parsed.enabled);
        assert!(parsed.quiet_hours_enabled);
        assert_eq!(parsed.quiet_start, "22:00");
        assert_eq!(parsed.quiet_end, "07:30");
        assert_eq!(parsed.muted_agents, ["one", "two"]);
    }

    #[test]
    fn notification_times_accept_only_valid_local_hhmm_values() {
        for valid in ["00:00", "08:15", "23:59"] {
            assert!(valid_time(valid), "{valid}");
        }
        for invalid in ["24:00", "12:60", "8:00", "12.00", "abcde", "１２:００"] {
            assert!(!valid_time(invalid), "{invalid}");
        }
    }

    #[test]
    fn core_binary_settings_ignore_invalid_modes_and_keep_custom_paths() {
        assert_eq!(
            CoreBinarySettings::from_value(Value::Null),
            CoreBinarySettings::default()
        );
        assert_eq!(
            CoreBinarySettings::from_value(json!({ "mode": "path", "customPath": "/ignored" })),
            CoreBinarySettings {
                mode: "path".into(),
                custom_path: None
            }
        );
        assert_eq!(
            CoreBinarySettings::from_value(
                json!({ "mode": "custom", "customPath": "/opt/luma-core" })
            ),
            CoreBinarySettings {
                mode: "custom".into(),
                custom_path: Some("/opt/luma-core".into())
            }
        );
    }

    #[test]
    fn skill_names_and_content_follow_extension_limits() {
        for valid in ["a", "research", "page-design", "v2-tools"] {
            assert!(valid_skill_name(valid), "{valid}");
        }
        for invalid in ["", "-bad", "Upper", "with space", "a/b", "a_b"] {
            assert!(!valid_skill_name(invalid), "{invalid}");
        }
        assert!(validate_skill("pages", "instructions").is_ok());
        assert_eq!(
            validate_skill("pages", " ").unwrap_err(),
            "Skill content cannot be empty."
        );
        assert_eq!(
            validate_skill("pages", &"x".repeat(MAX_SKILL_BYTES + 1)).unwrap_err(),
            "A skill must be 256 KiB or smaller."
        );
    }

    #[test]
    fn newest_picks_the_latest_existing_build() {
        let directory = tempfile::tempdir().unwrap();
        let old = directory.path().join("debug");
        let new = directory.path().join("release");
        fs::write(&old, "old").unwrap();
        fs::write(&new, "new").unwrap();
        let earlier = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(earlier)
            .unwrap();
        assert_eq!(newest([old.clone(), new.clone()]), Some(new.clone()));
        let missing = directory.path().join("absent");
        assert_eq!(newest([missing.clone(), old.clone()]), Some(old));
        assert_eq!(newest([missing]), None);
    }
}
