//! The selected workspace folder and access to the files inside it. Error
//! text matches the Electron main process.

use serde::Serialize;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

const INVALID: &str = "Invalid workspace path.";
const ESCAPES: &str = "Workspace paths cannot escape the selected folder.";
const SYMLINK_ESCAPES: &str = "Workspace symlinks cannot access files outside the selected folder.";
const EDITOR_LIMIT: u64 = 2 * 1024 * 1024;
const ATTACHMENT_COUNT: usize = 8;
const ATTACHMENT_LIMIT: u64 = 1024 * 1024;
const ATTACHMENTS_TOTAL: u64 = 4 * 1024 * 1024;
const TREE_DEPTH: usize = 8;
const TREE_ENTRIES: usize = 2000;
const IGNORED: [&str; 8] = [
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "build",
    ".venv",
    ".DS_Store",
];
const VISIBLE_HIDDEN: [&str; 5] = [".github", ".agents", ".vscode", ".husky", ".devcontainer"];

/// The current workspace, and the one chosen at startup or with the folder
/// picker. Both are canonical.
#[derive(Clone)]
pub struct Workspace(Arc<Mutex<(PathBuf, PathBuf)>>);

impl Workspace {
    pub fn new(path: PathBuf) -> Self {
        Workspace(Arc::new(Mutex::new((path.clone(), path))))
    }

    pub fn current(&self) -> PathBuf {
        self.0.lock().unwrap().0.clone()
    }

    pub fn default_path(&self) -> PathBuf {
        self.0.lock().unwrap().1.clone()
    }

    pub fn set_current(&self, path: PathBuf) {
        self.0.lock().unwrap().0 = path;
    }

    /// Makes `path` current and the default, and remembers it for next launch.
    pub fn choose(&self, path: PathBuf, desktop_dir: &Path) -> Result<(), String> {
        *self.0.lock().unwrap() = (path.clone(), path.clone());
        fs::create_dir_all(desktop_dir).map_err(|error| error.to_string())?;
        let saved = serde_json::json!({ "path": path.to_string_lossy() });
        fs::write(desktop_dir.join("workspace.json"), saved.to_string())
            .map_err(|error| error.to_string())
    }
}

/// A folder the user picked: its real path, which must be a directory.
pub fn folder(path: &Path, not_a_folder: &str) -> Result<PathBuf, String> {
    let real = path.canonicalize().map_err(|error| error.to_string())?;
    if !real.is_dir() {
        return Err(not_a_folder.into());
    }
    Ok(real)
}

/// Resolves a path the interface gave relative to the canonical `root`. It
/// must stay inside `root` both as written and after following symlinks.
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let requested = Path::new(relative);
    if requested.is_absolute() || requested.has_root() {
        return Err(INVALID.into());
    }
    let mut resolved = root.to_path_buf();
    let mut depth = 0usize;
    for component in requested.components() {
        match component {
            Component::Normal(part) => {
                resolved.push(part);
                depth += 1;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if depth == 0 {
                    return Err(ESCAPES.into());
                }
                resolved.pop();
                depth -= 1;
            }
            Component::RootDir | Component::Prefix(_) => return Err(INVALID.into()),
        }
    }
    let real = resolved.canonicalize().map_err(|error| error.to_string())?;
    // `starts_with` compares whole components, so `/w/app-evil` is outside `/w/app`.
    if !real.starts_with(root) {
        return Err(SYMLINK_ESCAPES.into());
    }
    Ok(real)
}

pub fn read_file(root: &Path, relative: &str) -> Result<String, String> {
    let target = resolve(root, relative)?;
    let metadata = fs::metadata(&target).map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > EDITOR_LIMIT {
        return Err("Only files up to 2 MiB can be opened in the editor.".into());
    }
    let bytes = fs::read(&target).map_err(|error| error.to_string())?;
    if bytes.contains(&0) {
        return Err("Binary files cannot be opened in the text editor.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn write_file(root: &Path, relative: &str, content: &str) -> Result<(), String> {
    let target = resolve(root, relative)?;
    let metadata = fs::metadata(&target).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("The selected path is not a file.".into());
    }
    fs::write(&target, content).map_err(|error| error.to_string())
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Node {
    Folder {
        name: String,
        path: String,
        children: Vec<Node>,
    },
    File {
        name: String,
        path: String,
    },
}

impl Node {
    pub fn name(&self) -> &str {
        match self {
            Node::Folder { name, .. } | Node::File { name, .. } => name,
        }
    }

    pub fn path(&self) -> &str {
        match self {
            Node::Folder { path, .. } | Node::File { path, .. } => path,
        }
    }
}

/// The files under `root`, folders first. Only a failure to read `root`
/// itself is an error.
pub fn tree(root: &Path) -> Result<Vec<Node>, String> {
    read_tree(root, "", 0).map_err(|error| error.to_string())
}

fn read_tree(directory: &Path, relative: &str, depth: usize) -> std::io::Result<Vec<Node>> {
    if depth > TREE_DEPTH {
        return Ok(Vec::new());
    }
    let mut entries: Vec<(String, fs::FileType)> = Vec::new();
    for entry in fs::read_dir(directory)? {
        let Ok(entry) = entry else { continue };
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        entries.push((entry.file_name().to_string_lossy().into_owned(), kind));
    }
    entries.sort_by(|(a, a_kind), (b, b_kind)| {
        b_kind
            .is_dir()
            .cmp(&a_kind.is_dir())
            .then_with(|| a.to_lowercase().cmp(&b.to_lowercase()))
            .then_with(|| a.cmp(b))
    });
    let mut nodes = Vec::new();
    for (name, kind) in entries.into_iter().take(TREE_ENTRIES) {
        if IGNORED.contains(&name.as_str()) || kind.is_symlink() {
            continue;
        }
        if kind.is_dir() && name.starts_with('.') && !VISIBLE_HIDDEN.contains(&name.as_str()) {
            continue;
        }
        let path = if relative.is_empty() {
            name.clone()
        } else {
            format!("{relative}/{name}")
        };
        if kind.is_dir() {
            // An unreadable folder must not break the whole tree.
            let children = read_tree(&directory.join(&name), &path, depth + 1).unwrap_or_default();
            nodes.push(Node::Folder {
                name,
                path,
                children,
            });
        } else if kind.is_file() {
            nodes.push(Node::File { name, path });
        }
    }
    Ok(nodes)
}

#[derive(Debug, Serialize)]
pub struct Attachment {
    pub name: String,
    pub content: String,
}

/// Reads files the user picked to attach to a chat message.
pub fn read_attachments(root: &Path, selected: &[PathBuf]) -> Result<Vec<Attachment>, String> {
    if selected.len() > ATTACHMENT_COUNT {
        return Err("Attach at most 8 files at a time.".into());
    }
    let mut total = 0;
    let mut attachments = Vec::new();
    for path in selected {
        let real = path.canonicalize().map_err(|error| error.to_string())?;
        let metadata = fs::metadata(&real).map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err("Only files can be attached.".into());
        }
        if metadata.len() > ATTACHMENT_LIMIT {
            return Err("Each attached file must be 1 MiB or smaller.".into());
        }
        total += metadata.len();
        if total > ATTACHMENTS_TOTAL {
            return Err("The total attachment size cannot exceed 4 MiB.".into());
        }
        let base_name = real
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let bytes = fs::read(&real).map_err(|error| error.to_string())?;
        if bytes.contains(&0) {
            return Err(format!(
                "{base_name} is binary and cannot be attached as text."
            ));
        }
        let content = String::from_utf8(bytes)
            .map_err(|_| format!("{base_name} is not valid UTF-8 text."))?;
        let name = match real.strip_prefix(root) {
            Ok(inside) if !inside.as_os_str().is_empty() => inside.to_string_lossy().into_owned(),
            _ => base_name,
        };
        attachments.push(Attachment { name, content });
    }
    Ok(attachments)
}

/// What decides the workspace at launch.
pub struct Startup {
    /// `LUMA_WORKSPACE`.
    pub env: Option<PathBuf>,
    /// Holds `workspace.json`.
    pub desktop_dir: PathBuf,
    pub packaged: bool,
    /// The installer's workspace, or home.
    pub installed: PathBuf,
    pub cwd: PathBuf,
}

/// `LUMA_WORKSPACE`, then the remembered workspace, then (packaged) the
/// installer's choice or (development) the launch folder, using the
/// repository when launched from its `desktop/` folder.
pub fn startup_workspace(startup: &Startup) -> PathBuf {
    let saved = if startup.env.is_some() {
        None
    } else {
        fs::read_to_string(startup.desktop_dir.join("workspace.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .and_then(|value| value["path"].as_str().map(PathBuf::from))
    };
    // An app opened from the system launcher starts in an arbitrary folder.
    let fallback = if startup.packaged {
        startup.installed.clone()
    } else {
        startup.cwd.clone()
    };
    let chosen = match (&startup.env, saved) {
        (Some(env), _) => startup.cwd.join(env),
        (None, Some(saved)) => saved,
        (None, None) if startup.packaged => fallback.clone(),
        (None, None) => {
            // `tauri dev` runs the app from desktop/src-tauri.
            let launch = match startup.cwd.parent() {
                Some(parent) if startup.cwd.file_name() == Some("src-tauri".as_ref()) => parent,
                _ => &startup.cwd,
            };
            match launch.parent() {
                Some(parent)
                    if launch.file_name() == Some("desktop".as_ref())
                        && parent.join("Cargo.toml").exists() =>
                {
                    parent.to_path_buf()
                }
                _ => startup.cwd.clone(),
            }
        }
    };
    chosen
        .canonicalize()
        .or_else(|_| fallback.canonicalize())
        .unwrap_or(fallback)
}

/// The interface's way in. Dialogs open here, so the interface never names a
/// path outside the workspace.
pub mod commands {
    use super::{Attachment, Node, Workspace};
    use crate::core::Core;
    use crate::paths;
    use serde_json::{Value, json};
    use std::path::PathBuf;
    use tauri::{AppHandle, Emitter, Manager, State};
    use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

    async fn blocking<T: Send + 'static>(
        work: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        tauri::async_runtime::spawn_blocking(work)
            .await
            .map_err(|error| error.to_string())?
    }

    fn dialog(
        app: &AppHandle,
        title: &str,
        directory: Option<PathBuf>,
    ) -> FileDialogBuilder<tauri::Wry> {
        let mut builder = app
            .dialog()
            .file()
            .set_title(title)
            .set_can_create_directories(true);
        if let Some(directory) = directory {
            builder = builder.set_directory(directory);
        }
        if let Some(window) = app.get_webview_window("main") {
            builder = builder.set_parent(&window);
        }
        builder
    }

    /// Restarts Core in the new workspace and tells the interface once it is ready.
    fn restart(app: &AppHandle, path: &std::path::Path) -> Result<(), String> {
        app.state::<Core>().restart_and_wait()?;
        let _ = app.emit("luma:workspace-changed", json!({ "path": path }));
        Ok(())
    }

    #[tauri::command]
    pub fn get_workspace(workspace: State<'_, Workspace>) -> Value {
        json!({ "path": workspace.current() })
    }

    #[tauri::command]
    pub fn get_default_workspace(workspace: State<'_, Workspace>) -> Value {
        json!({ "path": workspace.default_path() })
    }

    #[tauri::command]
    pub async fn choose_project_workspace(app: AppHandle) -> Result<Value, String> {
        let start = app.state::<Workspace>().current();
        blocking(move || {
            let Some(picked) =
                dialog(&app, "Choose Project folder", Some(start)).blocking_pick_folder()
            else {
                return Ok(json!({ "path": null, "canceled": true }));
            };
            let picked = picked.into_path().map_err(|error| error.to_string())?;
            let path = super::folder(&picked, "A Project workspace must be a folder.")?;
            Ok(json!({ "path": path, "canceled": false }))
        })
        .await
    }

    #[tauri::command]
    pub async fn set_workspace(app: AppHandle, path: String) -> Result<Value, String> {
        if path.trim().is_empty() {
            return Err("A workspace folder is required.".into());
        }
        blocking(move || {
            let path = super::folder(path.as_ref(), "The workspace must be a folder.")?;
            let workspace = app.state::<Workspace>();
            if path != workspace.current() {
                workspace.set_current(path.clone());
                restart(&app, &path)?;
            }
            Ok(json!({ "path": path }))
        })
        .await
    }

    #[tauri::command]
    pub async fn choose_workspace(app: AppHandle) -> Result<Value, String> {
        blocking(move || {
            let workspace = app.state::<Workspace>().inner().clone();
            let Some(picked) = dialog(&app, "Choose workspace folder", None).blocking_pick_folder()
            else {
                return Ok(json!({ "path": workspace.current(), "canceled": true }));
            };
            let picked = picked.into_path().map_err(|error| error.to_string())?;
            let path = picked.canonicalize().map_err(|error| error.to_string())?;
            workspace.choose(path.clone(), &paths::desktop_dir())?;
            restart(&app, &path)?;
            Ok(json!({ "path": path, "canceled": false }))
        })
        .await
    }

    #[tauri::command]
    pub async fn list_workspace_files(
        workspace: State<'_, Workspace>,
    ) -> Result<Vec<Node>, String> {
        let root = workspace.current();
        blocking(move || super::tree(&root)).await
    }

    #[tauri::command]
    pub async fn read_workspace_file(
        workspace: State<'_, Workspace>,
        path: String,
    ) -> Result<String, String> {
        let root = workspace.current();
        blocking(move || super::read_file(&root, &path)).await
    }

    #[tauri::command]
    pub async fn write_workspace_file(
        workspace: State<'_, Workspace>,
        path: String,
        content: String,
    ) -> Result<Value, String> {
        let root = workspace.current();
        blocking(move || super::write_file(&root, &path, &content)).await?;
        Ok(json!({ "ok": true }))
    }

    #[tauri::command]
    pub async fn choose_chat_attachments(app: AppHandle) -> Result<Vec<Attachment>, String> {
        let root = app.state::<Workspace>().current();
        blocking(move || {
            let Some(picked) =
                dialog(&app, "Attach files to chat", Some(root.clone())).blocking_pick_files()
            else {
                return Ok(Vec::new());
            };
            let picked = picked
                .into_iter()
                .map(|file| file.into_path().map_err(|error| error.to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            super::read_attachments(&root, &picked)
        })
        .await
    }
}

#[cfg(all(test, unix))]
#[path = "workspace_tests.rs"]
mod tests;
