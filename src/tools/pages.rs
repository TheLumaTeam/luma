//! Pages: standalone HTML pages kept in the `pages/` folder of Luma's
//! application cache, where the desktop Pages view lists and previews them.
//!
//! These tools address a Page by name ("event-landing") instead of a cache
//! path, so an agent cannot save one where the Pages view will not find it.
//! Path containment and symlink checks come from the cache module.

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use super::cache::{MAX_READ_BYTES, cache_root, ensure_directory, existing_path, relative_path};
use crate::tools::Tool;

const PAGES_DIR: &str = "pages";
/// One limit for saving and reading, so every saved Page can be read back.
const MAX_PAGE_BYTES: u64 = MAX_READ_BYTES;
const MAX_PAGES: usize = 500;
const MAX_DEPTH: usize = 4;

#[derive(Deserialize)]
struct NameInput {
    name: String,
}

#[derive(Deserialize)]
struct SaveInput {
    name: String,
    html: String,
}

pub struct ListPages;
pub struct ReadPage;
pub struct SavePage;
pub struct DeletePage;

/// The Page's path inside `pages/`, from a name such as "event-landing".
/// Tolerates the forms a model tends to send instead: "pages/event-landing.html",
/// "event-landing.html". A name may contain folders ("drafts/home").
fn page_path(name: &str) -> Result<PathBuf> {
    let mut name = name.trim().replace('\\', "/");
    if let Some(rest) = name.strip_prefix("pages/") {
        name = rest.to_owned();
    }
    for extension in [".html", ".htm"] {
        if name.len() > extension.len() && name.to_ascii_lowercase().ends_with(extension) {
            name.truncate(name.len() - extension.len());
            break;
        }
    }
    if name.is_empty() || name.len() > 120 {
        bail!("a Page name must be 1-120 characters, such as \"event-landing\"");
    }
    if name
        .split('/')
        .any(|part| part.is_empty() || part.starts_with('.'))
        || name.chars().any(|character| character.is_control())
    {
        bail!("a Page name cannot have empty or hidden parts, such as \"..\" or \".draft\"");
    }
    // relative_path rejects absolute paths and anything but plain components.
    Ok(Path::new(PAGES_DIR).join(relative_path(&format!("{name}.html"))?))
}

/// The name a Page is addressed by: its path inside `pages/` without ".html".
fn page_name(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root.join(PAGES_DIR)).ok()?;
    let text = relative.to_string_lossy().replace('\\', "/");
    let lower = text.to_ascii_lowercase();
    let stem = if lower.ends_with(".html") {
        &text[..text.len() - 5]
    } else if lower.ends_with(".htm") {
        &text[..text.len() - 4]
    } else {
        return None;
    };
    Some(stem.to_owned())
}

fn list_pages_in(root: &Path) -> Result<Vec<serde_json::Value>> {
    let Ok(directory) = existing_path(root, Path::new(PAGES_DIR)) else {
        return Ok(Vec::new());
    };
    let mut pages = Vec::new();
    collect_pages(root, &directory, 0, &mut pages)?;
    pages.sort_by(|left, right| left["name"].as_str().cmp(&right["name"].as_str()));
    Ok(pages)
}

fn collect_pages(
    root: &Path,
    directory: &Path,
    depth: usize,
    pages: &mut Vec<serde_json::Value>,
) -> Result<()> {
    if depth > MAX_DEPTH {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        if pages.len() >= MAX_PAGES {
            break;
        }
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            collect_pages(root, &path, depth + 1, pages)?;
        } else if kind.is_file()
            && let Some(name) = page_name(root, &path)
        {
            let metadata = entry.metadata()?;
            let modified = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs());
            pages.push(serde_json::json!({
                "name": name,
                "path": path.strip_prefix(root)?.to_string_lossy().replace('\\', "/"),
                "size": metadata.len(),
                "modified_unix": modified,
            }));
        }
    }
    Ok(())
}

fn read_page_in(root: &Path, name: &str) -> Result<String> {
    let relative = page_path(name)?;
    let target = existing_path(root, &relative).with_context(|| {
        format!("there is no Page named \"{name}\"; use list_pages to see the saved Pages")
    })?;
    if !fs::metadata(&target)?.is_file() {
        bail!("\"{name}\" is not a Page file");
    }
    let mut bytes = Vec::new();
    fs::File::open(&target)?
        .take(MAX_PAGE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PAGE_BYTES {
        bail!("Page \"{name}\" is larger than 2 MiB and cannot be read");
    }
    String::from_utf8(bytes).context("the Page is not valid UTF-8 text")
}

fn save_page_in(root: &Path, name: &str, html: &str) -> Result<String> {
    if html.trim().is_empty() {
        bail!("save_page needs the Page's complete HTML");
    }
    if !html.contains('<') {
        bail!("save_page expects HTML, but the content has no tags");
    }
    if html.len() as u64 > MAX_PAGE_BYTES {
        bail!("a Page can be at most 2 MiB");
    }
    let relative = page_path(name)?;
    let directory = ensure_directory(root, relative.parent().unwrap_or(Path::new(PAGES_DIR)))?;
    let file_name = relative.file_name().context("a Page needs a name")?;
    let target = directory.join(file_name);
    let existed = match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() => bail!("a Page cannot be a link"),
        Ok(metadata) if !metadata.is_file() => bail!("\"{name}\" is a folder, not a Page"),
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    fs::write(&target, html).with_context(|| format!("could not save Page \"{name}\""))?;
    let shown = page_name(root, &target).unwrap_or_else(|| name.to_owned());
    Ok(format!(
        "{} Page \"{shown}\" ({}). It appears in Luma's Pages view.",
        if existed { "Updated" } else { "Saved" },
        relative.to_string_lossy().replace('\\', "/")
    ))
}

fn delete_page_in(root: &Path, name: &str) -> Result<String> {
    let relative = page_path(name)?;
    let target = existing_path(root, &relative).with_context(|| {
        format!("there is no Page named \"{name}\"; use list_pages to see the saved Pages")
    })?;
    if !fs::symlink_metadata(&target)?.is_file() {
        bail!("\"{name}\" is not a Page file");
    }
    fs::remove_file(&target)?;
    Ok(format!("Deleted Page \"{name}\"."))
}

impl Tool for ListPages {
    fn name(&self) -> &str {
        "list_pages"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "List the Pages saved in Luma's Pages library (the desktop Pages view). Input: {}. Returns JSON entries with each Page's name, cache path, size and modification time. Check this before creating a Page so you update an existing one instead of duplicating it."
    }
    fn execute(&self, _input: &str) -> Result<String> {
        let pages = list_pages_in(&cache_root()?)?;
        if pages.is_empty() {
            return Ok("No Pages saved yet. Use save_page to add one.".into());
        }
        Ok(serde_json::to_string_pretty(&pages)?)
    }
    fn is_read_only(&self) -> bool {
        true
    }
}

impl Tool for ReadPage {
    fn name(&self) -> &str {
        "read_page"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Read the full HTML of a saved Page. Input JSON: {\"name\":\"event-landing\"}. Use the name list_pages shows. Read a Page before replacing it with save_page."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: NameInput = serde_json::from_str(input).context("invalid read_page JSON")?;
        read_page_in(&cache_root()?, &args.name)
    }
    fn is_read_only(&self) -> bool {
        true
    }
}

impl Tool for SavePage {
    fn name(&self) -> &str {
        "save_page"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Create or replace a Page in Luma's Pages library, where the user previews it in the desktop Pages view. Input JSON: {\"name\":\"event-landing\",\"html\":\"<!doctype html>...\"}. The name is a short descriptive slug (folders allowed, e.g. \"drafts/home\"); the html is one complete, self-contained HTML document with its CSS and JavaScript inline. Saving an existing name replaces that Page. Maximum 2 MiB."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: SaveInput = serde_json::from_str(input).context("invalid save_page JSON")?;
        save_page_in(&cache_root()?, &args.name, &args.html)
    }
}

impl Tool for DeletePage {
    fn name(&self) -> &str {
        "delete_page"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }
    fn description(&self) -> &str {
        "Delete a Page from Luma's Pages library. Input JSON: {\"name\":\"event-landing\"}. Only delete a Page the user asked to remove."
    }
    fn execute(&self, input: &str) -> Result<String> {
        let args: NameInput = serde_json::from_str(input).context("invalid delete_page JSON")?;
        delete_page_in(&cache_root()?, &args.name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cache() -> (tempfile::TempDir, PathBuf) {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        (directory, root)
    }

    #[test]
    fn names_map_into_the_pages_folder() {
        assert_eq!(
            page_path("event-landing").unwrap(),
            Path::new("pages/event-landing.html")
        );
        assert_eq!(
            page_path("pages/event-landing.html").unwrap(),
            Path::new("pages/event-landing.html")
        );
        assert_eq!(
            page_path("drafts/home.HTM").unwrap(),
            Path::new("pages/drafts/home.html")
        );
        for bad in [
            "",
            "../secret",
            "drafts/../../x",
            "/etc/passwd",
            ".hidden",
            "a//b",
        ] {
            assert!(page_path(bad).is_err(), "{bad:?} should be rejected");
        }
    }

    #[test]
    fn save_list_read_and_delete_a_page() {
        let (_directory, root) = cache();
        assert!(list_pages_in(&root).unwrap().is_empty());

        let saved = save_page_in(&root, "event-landing", "<h1>Launch</h1>").unwrap();
        assert!(saved.starts_with("Saved Page \"event-landing\""), "{saved}");
        let updated = save_page_in(&root, "pages/event-landing.html", "<h1>Launch 2</h1>").unwrap();
        assert!(updated.starts_with("Updated"), "{updated}");
        save_page_in(&root, "drafts/home", "<p>Home</p>").unwrap();

        let names: Vec<_> = list_pages_in(&root)
            .unwrap()
            .iter()
            .map(|page| page["name"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(names, ["drafts/home", "event-landing"]);
        assert_eq!(
            read_page_in(&root, "event-landing").unwrap(),
            "<h1>Launch 2</h1>"
        );

        delete_page_in(&root, "event-landing").unwrap();
        assert!(read_page_in(&root, "event-landing").is_err());
        assert!(delete_page_in(&root, "event-landing").is_err());
    }

    #[test]
    fn save_rejects_content_that_is_not_a_page() {
        let (_directory, root) = cache();
        assert!(save_page_in(&root, "empty", "  ").is_err());
        assert!(save_page_in(&root, "plain", "just words").is_err());
        let huge = format!("<p>{}</p>", "x".repeat(MAX_PAGE_BYTES as usize));
        assert!(save_page_in(&root, "huge", &huge).is_err());
        assert!(list_pages_in(&root).unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn pages_cannot_escape_through_links() {
        use std::os::unix::fs::symlink;
        let (_directory, root) = cache();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.html"), "<p>private</p>").unwrap();
        fs::create_dir(root.join(PAGES_DIR)).unwrap();
        symlink(outside.path(), root.join("pages/external")).unwrap();
        symlink(
            outside.path().join("secret.html"),
            root.join("pages/linked.html"),
        )
        .unwrap();

        assert!(read_page_in(&root, "external/secret").is_err());
        assert!(read_page_in(&root, "linked").is_err());
        assert!(save_page_in(&root, "external/new", "<p>x</p>").is_err());
        assert!(save_page_in(&root, "linked", "<p>x</p>").is_err());
        assert!(delete_page_in(&root, "linked").is_err());
        assert_eq!(
            fs::read_to_string(outside.path().join("secret.html")).unwrap(),
            "<p>private</p>"
        );
        // Links are skipped when listing, too.
        assert!(list_pages_in(&root).unwrap().is_empty());
    }
}
