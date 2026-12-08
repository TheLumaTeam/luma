//! Remembers the models each provider has listed, so pickers can show them at
//! once and models found later are added to the list rather than replacing it.
//!
//! Entries are keyed by provider and endpoint, never by API key, and the file
//! holds no credentials.

use crate::provider::SupportedModel;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Serialize, Deserialize)]
struct CacheFile {
    #[serde(default)]
    providers: BTreeMap<String, Vec<SupportedModel>>,
}

/// The cache file in Luma's configuration directory.
pub fn cache_path() -> PathBuf {
    crate::config::config_dir().join("models-cache.json")
}

fn key(provider_id: &str, endpoint: &str) -> String {
    format!("{provider_id} {}", endpoint.trim().trim_end_matches('/'))
}

/// A missing or unreadable cache is treated as empty: it is only a hint.
fn read(path: &Path) -> CacheFile {
    fs::read_to_string(path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default()
}

/// The models last seen for this provider and endpoint, if any.
pub fn cached(path: &Path, provider_id: &str, endpoint: &str) -> Vec<SupportedModel> {
    read(path)
        .providers
        .remove(&key(provider_id, endpoint))
        .unwrap_or_default()
}

/// Fresh models come first with their latest details; models seen before but
/// missing from this listing keep their place after them.
pub fn merge(fresh: Vec<SupportedModel>, previous: Vec<SupportedModel>) -> Vec<SupportedModel> {
    let seen: HashSet<String> = fresh.iter().map(|model| model.id.clone()).collect();
    let mut merged = fresh;
    merged.extend(
        previous
            .into_iter()
            .filter(|model| !seen.contains(&model.id)),
    );
    merged
}

/// Adds a fresh listing to the cache and returns the merged list.
pub fn record(
    path: &Path,
    provider_id: &str,
    endpoint: &str,
    fresh: Vec<SupportedModel>,
) -> Result<Vec<SupportedModel>> {
    let mut file = read(path);
    let key = key(provider_id, endpoint);
    let previous = file.providers.remove(&key).unwrap_or_default();
    let merged = merge(fresh, previous);
    file.providers.insert(key, merged.clone());

    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)
            .with_context(|| format!("Failed to create {}", directory.display()))?;
    }
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(&file)?)
        .with_context(|| format!("Failed to write {}", temporary.display()))?;
    fs::rename(&temporary, path)
        .with_context(|| format!("Failed to move the model cache into {}", path.display()))?;
    Ok(merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(id: &str, name: &str) -> SupportedModel {
        SupportedModel {
            id: id.into(),
            name: name.into(),
            description: None,
            context_window: None,
        }
    }

    fn ids(models: &[SupportedModel]) -> Vec<&str> {
        models.iter().map(|model| model.id.as_str()).collect()
    }

    #[test]
    fn missing_or_corrupt_cache_is_empty() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("models-cache.json");
        assert!(cached(&path, "ollama", "http://localhost:11434/v1").is_empty());
        fs::write(&path, "not json").unwrap();
        assert!(cached(&path, "ollama", "http://localhost:11434/v1").is_empty());
    }

    #[test]
    fn new_models_are_added_and_old_ones_kept() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("models-cache.json");
        let endpoint = "http://localhost:11434/v1";
        record(
            &path,
            "ollama",
            endpoint,
            vec![model("a", "A"), model("b", "B")],
        )
        .unwrap();
        let merged = record(
            &path,
            "ollama",
            endpoint,
            vec![model("c", "C"), model("a", "A2")],
        )
        .unwrap();
        assert_eq!(ids(&merged), ["c", "a", "b"]);
        assert_eq!(merged[1].name, "A2");
        assert_eq!(ids(&cached(&path, "ollama", endpoint)), ["c", "a", "b"]);
    }

    #[test]
    fn providers_and_endpoints_are_kept_apart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("models-cache.json");
        record(&path, "ollama", "http://one/v1/", vec![model("a", "A")]).unwrap();
        record(&path, "ollama", "http://two/v1", vec![model("b", "B")]).unwrap();
        record(&path, "openai", "http://one/v1", vec![model("c", "C")]).unwrap();
        assert_eq!(ids(&cached(&path, "ollama", "http://one/v1")), ["a"]);
        assert_eq!(ids(&cached(&path, "ollama", "http://two/v1")), ["b"]);
        assert_eq!(ids(&cached(&path, "openai", "http://one/v1")), ["c"]);
    }
}
