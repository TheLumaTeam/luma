//! Reads the Electron app's saved interface settings once, so projects,
//! pinned and renamed chats, and the theme survive the move to Tauri.
//!
//! Electron's renderer kept them in Chromium's `localStorage`, a LevelDB
//! database under the same `Luma` data folder. It is read from a copy, so a
//! running Electron app is never disturbed, and is never changed or deleted.

use crate::paths;
use rusty_leveldb::{DB, LdbIterator, Options};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// The packaged Electron app's page origin. Development servers' values are
/// left behind.
const ELECTRON_ORIGIN: &[u8] = b"_file://\x00";
const MARKER: &str = "electron-settings-imported";

pub fn electron_storage(desktop_dir: &Path) -> PathBuf {
    desktop_dir.join("Local Storage").join("leveldb")
}

/// Chromium stores each string with a leading format byte: 0 for UTF-16LE, 1
/// for Latin-1.
fn decode(bytes: &[u8]) -> Option<String> {
    let (&format, rest) = bytes.split_first()?;
    match format {
        0 => {
            if rest.len() % 2 != 0 {
                return None;
            }
            let units: Vec<u16> = rest
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&pair| u16::from_le_bytes(pair))
                .collect();
            String::from_utf16(&units).ok()
        }
        1 => Some(rest.iter().map(|&byte| char::from(byte)).collect()),
        _ => None,
    }
}

fn copy_store(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        // The lock belongs to a running Electron app; the copy needs none.
        if entry.file_name() == "LOCK" || !entry.file_type()?.is_file() {
            continue;
        }
        fs::copy(entry.path(), to.join(entry.file_name()))?;
    }
    Ok(())
}

/// The `luma.*` values the packaged Electron app saved, or `None` when there
/// is no readable store.
pub fn read_electron_settings(store: &Path) -> Option<BTreeMap<String, String>> {
    if !store.join("CURRENT").is_file() {
        return None;
    }
    let copy = tempfile::Builder::new()
        .prefix("luma-electron-settings-")
        .tempdir()
        .ok()?;
    copy_store(store, copy.path()).ok()?;
    let options = Options {
        create_if_missing: false,
        paranoid_checks: true,
        ..Options::default()
    };
    let mut db = DB::open(copy.path(), options).ok()?;
    let mut iterator = db.new_iter().ok()?;
    let mut settings = BTreeMap::new();
    while let Some((key, value)) = iterator.next() {
        let Some(name) = key.strip_prefix(ELECTRON_ORIGIN).and_then(decode) else {
            continue;
        };
        if !name.starts_with("luma.") {
            continue;
        }
        if let Some(value) = decode(&value) {
            settings.insert(name, value);
        }
    }
    Some(settings)
}

/// Settings still to import: `None` once imported, or when Electron left none.
pub fn pending_settings(desktop_dir: &Path) -> Option<BTreeMap<String, String>> {
    if desktop_dir.join(MARKER).exists() {
        return None;
    }
    read_electron_settings(&electron_storage(desktop_dir)).filter(|settings| !settings.is_empty())
}

pub fn mark_imported(desktop_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(desktop_dir).map_err(|error| error.to_string())?;
    fs::write(desktop_dir.join(MARKER), "1\n").map_err(|error| error.to_string())
}

pub mod commands {
    use super::*;

    #[tauri::command]
    pub async fn legacy_settings() -> Option<BTreeMap<String, String>> {
        tauri::async_runtime::spawn_blocking(|| pending_settings(&paths::desktop_dir()))
            .await
            .ok()
            .flatten()
    }

    #[tauri::command]
    pub fn legacy_settings_done() -> Result<(), String> {
        mark_imported(&paths::desktop_dir())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn latin1(text: &str) -> Vec<u8> {
        let mut bytes = vec![1];
        bytes.extend(text.chars().map(|character| character as u8));
        bytes
    }

    fn utf16(text: &str) -> Vec<u8> {
        let mut bytes = vec![0];
        for unit in text.encode_utf16() {
            bytes.extend(unit.to_le_bytes());
        }
        bytes
    }

    fn key(origin: &[u8], name: Vec<u8>) -> Vec<u8> {
        let mut bytes = origin.to_vec();
        bytes.extend(name);
        bytes
    }

    /// A store laid out the way Chromium writes `localStorage`.
    fn store(entries: &[(Vec<u8>, Vec<u8>)]) -> tempfile::TempDir {
        let directory = tempfile::tempdir().unwrap();
        let mut db = DB::open(directory.path(), Options::default()).unwrap();
        db.put(b"VERSION", b"1").unwrap();
        db.put(b"META:file://", b"\x08\x01").unwrap();
        for (name, value) in entries {
            db.put(name, value).unwrap();
        }
        db.flush().unwrap();
        db.close().unwrap();
        directory
    }

    #[test]
    fn reads_luma_keys_including_non_ascii_and_large_workspace_values() {
        let large = format!("{{\"projects\":[{}]}}", "\"p\",".repeat(20_000));
        let directory = store(&[
            (key(ELECTRON_ORIGIN, latin1("luma.theme")), latin1("dark")),
            (
                key(ELECTRON_ORIGIN, latin1("luma.workspace")),
                latin1(&large),
            ),
            (
                key(ELECTRON_ORIGIN, utf16("luma.chat-titles")),
                utf16("Café ✨ 日本"),
            ),
        ]);
        let settings = read_electron_settings(directory.path()).unwrap();
        assert_eq!(settings["luma.theme"], "dark");
        assert_eq!(settings["luma.workspace"], large);
        assert_eq!(settings["luma.chat-titles"], "Café ✨ 日本");
    }

    #[test]
    fn non_luma_keys_and_other_origins_are_ignored() {
        let directory = store(&[
            (key(ELECTRON_ORIGIN, latin1("other.setting")), latin1("x")),
            (
                key(b"_http://localhost:5173\x00", latin1("luma.theme")),
                latin1("light"),
            ),
            (key(ELECTRON_ORIGIN, latin1("luma.theme")), latin1("dark")),
        ]);
        let settings = read_electron_settings(directory.path()).unwrap();
        assert_eq!(settings.len(), 1);
        assert_eq!(settings["luma.theme"], "dark");
    }

    #[test]
    fn missing_store_returns_none() {
        let directory = tempfile::tempdir().unwrap();
        assert!(read_electron_settings(&directory.path().join("absent")).is_none());
    }

    #[test]
    fn corrupt_store_returns_none() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join("CURRENT"), "MANIFEST-000009\n").unwrap();
        fs::write(directory.path().join("MANIFEST-000009"), b"not leveldb").unwrap();
        assert!(read_electron_settings(directory.path()).is_none());
    }

    #[test]
    fn reading_leaves_the_store_unchanged() {
        let directory = store(&[(key(ELECTRON_ORIGIN, latin1("luma.theme")), latin1("dark"))]);
        let before: Vec<_> = fs::read_dir(directory.path())
            .unwrap()
            .map(|entry| {
                let entry = entry.unwrap();
                (entry.file_name(), fs::read(entry.path()).unwrap())
            })
            .collect();
        read_electron_settings(directory.path()).unwrap();
        let after: Vec<_> = fs::read_dir(directory.path())
            .unwrap()
            .map(|entry| {
                let entry = entry.unwrap();
                (entry.file_name(), fs::read(entry.path()).unwrap())
            })
            .collect();
        assert_eq!(before.len(), after.len());
        for item in &before {
            assert!(after.contains(item));
        }
    }

    #[test]
    fn after_done_returns_none() {
        let desktop = tempfile::tempdir().unwrap();
        let source = store(&[(key(ELECTRON_ORIGIN, latin1("luma.theme")), latin1("dark"))]);
        let target = electron_storage(desktop.path());
        copy_store(source.path(), &target).unwrap();
        assert!(pending_settings(desktop.path()).is_some());
        mark_imported(desktop.path()).unwrap();
        assert!(pending_settings(desktop.path()).is_none());
    }

    #[test]
    fn decode_refuses_malformed_strings() {
        assert_eq!(decode(&[]), None);
        assert_eq!(decode(&[0, 0x41]), None);
        assert_eq!(decode(&[2, b'a']), None);
        assert_eq!(decode(&[0, 0x00, 0xD8]), None);
    }
}
