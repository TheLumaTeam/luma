//! Agent access to Luma's shared application cache.

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::tools::Tool;

pub(super) const MAX_FILE_BYTES: usize = 5 * 1024 * 1024;
pub(super) const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 500;
const MAX_DEPTH: usize = 8;

pub(super) fn cache_root() -> Result<PathBuf> {
    let root = std::env::var_os("LUMA_CACHE_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::cache_dir().map(|path| path.join("luma")))
        .context("could not determine the Luma cache directory")?;
    fs::create_dir_all(&root).context("could not create the Luma cache directory")?;
    root.canonicalize()
        .context("could not resolve the Luma cache directory")
}

pub(super) fn relative_path(value: &str) -> Result<PathBuf> {
    let value = value.trim();
    if value.is_empty() {
        bail!("cache path cannot be empty");
    }
    let path = Path::new(value);
    if path.is_absolute()
        || path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        bail!("cache paths must be relative and cannot contain '.', '..', or root components");
    }
    Ok(path.to_path_buf())
}

pub(super) fn existing_path(root: &Path, relative: &Path) -> Result<PathBuf> {
    let mut candidate = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(part) = component else {
            bail!("invalid cache path")
        };
        candidate.push(part);
        let metadata = fs::symlink_metadata(&candidate)
            .with_context(|| format!("cache path does not exist: {}", relative.display()))?;
        if metadata.file_type().is_symlink() {
            bail!("cache paths cannot traverse symbolic links");
        }
    }
    let resolved = candidate.canonicalize()?;
    if !resolved.starts_with(root) {
        bail!("cache path escapes the Luma cache directory");
    }
    Ok(resolved)
}

pub(super) fn ensure_directory(root: &Path, relative: &Path) -> Result<PathBuf> {
    let mut current = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(part) = component else {
            bail!("invalid cache path")
        };
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                bail!("cache paths cannot traverse symbolic links")
            }
            Ok(metadata) if !metadata.is_dir() => {
                bail!(
                    "cache path component is not a directory: {}",
                    current.display()
                )
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::create_dir(&current)?,
            Err(error) => return Err(error.into()),
        }
        let resolved = current.canonicalize()?;
        if !resolved.starts_with(root) {
            bail!("cache path escapes the Luma cache directory");
        }
        current = resolved;
    }
    Ok(current)
}

#[derive(Deserialize)]
struct PathInput {
    path: String,
}

#[derive(Deserialize)]
struct OptionalPathInput {
    path: Option<String>,
}

#[derive(Deserialize)]
struct WriteInput {
    path: String,
    content: String,
}

pub struct CacheList;
pub struct CacheRead;
pub struct CacheWrite;
pub struct CacheDelete;
pub struct CacheCreateDirectory;

impl Tool for CacheList {
    fn name(&self) -> &str {
        "cache_list"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "List files and folders in Luma's application cache. Input JSON: {\"path\":\"optional relative folder\"}. Omit path to list the cache root. Paths in this tool are always relative to the Luma cache directory; use `pages/` for generated Pages. Returns JSON entries with path, name, type, and size."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: OptionalPathInput =
            serde_json::from_str(input).context("invalid cache_list JSON")?;
        let root = cache_root()?;
        let directory = match args.path.as_deref() {
            Some(path) => existing_path(&root, &relative_path(path)?)?,
            None => root.clone(),
        };
        if !directory.is_dir() {
            bail!("cache_list path must be a directory");
        }
        let mut entries = Vec::new();
        collect_entries(&root, &directory, 0, &mut entries)?;
        entries.sort_by(|left, right| left["path"].as_str().cmp(&right["path"].as_str()));
        Ok(serde_json::to_string_pretty(&entries)?)
    }
    fn is_read_only(&self) -> bool {
        true
    }
}

fn collect_entries(
    root: &Path,
    directory: &Path,
    depth: usize,
    entries: &mut Vec<serde_json::Value>,
) -> Result<()> {
    if depth > MAX_DEPTH || entries.len() >= MAX_ENTRIES {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        if entries.len() >= MAX_ENTRIES {
            break;
        }
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        let relative = path
            .strip_prefix(root)?
            .to_string_lossy()
            .replace('\\', "/");
        if kind.is_dir() {
            entries.push(serde_json::json!({ "path": relative, "name": entry.file_name().to_string_lossy(), "type": "directory", "size": 0 }));
            collect_entries(root, &path, depth + 1, entries)?;
        } else if kind.is_file() {
            entries.push(serde_json::json!({ "path": relative, "name": entry.file_name().to_string_lossy(), "type": "file", "size": entry.metadata()?.len() }));
        }
    }
    Ok(())
}

impl Tool for CacheRead {
    fn name(&self) -> &str {
        "cache_read"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Read a text file from Luma's application cache. Input JSON: {\"path\":\"pages/example.html\"}. Paths are relative to the Luma cache directory; absolute paths and traversal are rejected."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: PathInput = serde_json::from_str(input).context("invalid cache_read JSON")?;
        let root = cache_root()?;
        let target = existing_path(&root, &relative_path(&args.path)?)?;
        let metadata = fs::metadata(&target)?;
        if !metadata.is_file() || metadata.len() > MAX_READ_BYTES {
            bail!("cache_read only supports files up to 2 MiB");
        }
        let bytes = fs::read(target)?;
        if bytes.contains(&0) {
            bail!("cache_read cannot read binary files");
        }
        String::from_utf8(bytes).context("cache file is not valid UTF-8")
    }
    fn is_read_only(&self) -> bool {
        true
    }
}

impl Tool for CacheWrite {
    fn name(&self) -> &str {
        "cache_write"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Create or replace a text file in Luma's application cache. Input JSON: {\"path\":\"pages/example.html\",\"content\":\"...\"}. Parent folders are created automatically. Use this for generated Pages; save them under `pages/` so they appear in Luma's Pages view. Paths are relative to the Luma cache directory. Maximum content size is 5 MiB."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: WriteInput = serde_json::from_str(input).context("invalid cache_write JSON")?;
        if args.content.len() > MAX_FILE_BYTES {
            bail!("cache_write content exceeds 5 MiB");
        }
        let root = cache_root()?;
        let relative = relative_path(&args.path)?;
        let parent = relative.parent().unwrap_or_else(|| Path::new(""));
        let directory = if parent.as_os_str().is_empty() {
            root.clone()
        } else {
            ensure_directory(&root, parent)?
        };
        let name = relative
            .file_name()
            .context("cache path must include a file name")?;
        let target = directory.join(name);
        match fs::symlink_metadata(&target) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                bail!("cache files cannot be symbolic links")
            }
            Ok(metadata) if !metadata.is_file() => {
                bail!("cache_write target must be a regular file")
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
            _ => {}
        }
        fs::write(&target, args.content)
            .with_context(|| format!("could not write cache file {}", args.path))?;
        Ok(format!("Saved {} in the Luma cache.", args.path))
    }
}

impl Tool for CacheDelete {
    fn name(&self) -> &str {
        "cache_delete"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Delete one regular file from Luma's application cache. Input JSON: {\"path\":\"pages/old.html\"}. Directories and symbolic links cannot be deleted with this tool. Paths are relative to the Luma cache directory."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: PathInput = serde_json::from_str(input).context("invalid cache_delete JSON")?;
        let root = cache_root()?;
        let target = existing_path(&root, &relative_path(&args.path)?)?;
        if !target.is_file() {
            bail!("cache_delete only deletes regular files");
        }
        fs::remove_file(target)?;
        Ok(format!("Deleted {} from the Luma cache.", args.path))
    }
}

impl Tool for CacheCreateDirectory {
    fn name(&self) -> &str {
        "cache_create_directory"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Create a directory in Luma's application cache. Input JSON: {\"path\":\"pages\"}. Parent folders are created automatically. Paths are relative to the Luma cache directory."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: PathInput =
            serde_json::from_str(input).context("invalid cache_create_directory JSON")?;
        let root = cache_root()?;
        let relative = relative_path(&args.path)?;
        let directory = ensure_directory(&root, &relative)?;
        Ok(format!(
            "Created cache directory {}.",
            directory.strip_prefix(&root)?.display()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_paths_reject_absolute_and_traversal() {
        assert!(relative_path("../outside").is_err());
        assert!(relative_path("/tmp/outside").is_err());
        assert!(relative_path("pages/../../outside").is_err());
    }

    #[test]
    fn cache_operations_stay_inside_root() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let pages = ensure_directory(&root, Path::new("pages")).unwrap();
        fs::write(pages.join("home.html"), "<h1>Hello</h1>").unwrap();
        let page = existing_path(&root, Path::new("pages/home.html")).unwrap();
        assert_eq!(fs::read_to_string(page).unwrap(), "<h1>Hello</h1>");
    }

    #[test]
    fn cache_listing_returns_cache_relative_page_paths() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let pages = ensure_directory(&root, Path::new("pages")).unwrap();
        fs::write(pages.join("index.html"), "<h1>Home</h1>").unwrap();
        let mut entries = Vec::new();
        collect_entries(&root, &root, 0, &mut entries).unwrap();
        assert!(
            entries
                .iter()
                .any(|entry| entry["path"] == "pages/index.html")
        );
    }

    #[cfg(unix)]
    #[test]
    fn cache_operations_reject_symlink_escapes() {
        use std::os::unix::fs::symlink;
        let cache = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret"), "private").unwrap();
        symlink(outside.path(), cache.path().join("external")).unwrap();
        let root = cache.path().canonicalize().unwrap();
        assert!(existing_path(&root, Path::new("external/secret")).is_err());
        assert!(ensure_directory(&root, Path::new("external/new")).is_err());
    }
}
