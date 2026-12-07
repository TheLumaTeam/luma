pub mod allowlist;
pub mod core;
pub mod paths;
pub mod terminal;
pub mod workspace;

use crate::core::{Config, Core};
use crate::terminal::{Terminals, commands as terminal_commands};
use crate::workspace::{Startup, Workspace, commands as workspace_commands};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};

/// Node's platform names, which the interface already understands.
const PLATFORM: &str = if cfg!(target_os = "macos") {
    "darwin"
} else if cfg!(windows) {
    "win32"
} else {
    "linux"
};

/// `LUMA_BINARY`, then the installed Core (packaged apps), then the bundled or
/// locally built one.
fn core_binary(app: &AppHandle) -> PathBuf {
    if let Some(path) = std::env::var_os("LUMA_BINARY") {
        return path.into();
    }
    let name = if cfg!(windows) {
        "luma-core.exe"
    } else {
        "luma-core"
    };
    if tauri::is_dev() {
        let target = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target");
        return ["debug", "release"]
            .into_iter()
            .map(|profile| target.join(profile).join(name))
            .find(|candidate| candidate.is_file())
            .unwrap_or_else(|| name.into());
    }
    let record = paths::read_install_record(&paths::core_dir());
    let home = dirs::home_dir().unwrap_or_default();
    paths::find_installed_core(&record, &home).unwrap_or_else(|| {
        app.path()
            .resource_dir()
            .map(|resources| resources.join(name))
            .unwrap_or_else(|_| name.into())
    })
}

/// macOS draws the page under a transparent title bar and keeps its traffic
/// lights where Electron put them. Windows and Linux have no system title bar;
/// the bridge draws the window buttons.
fn title_bar<R: tauri::Runtime, M: Manager<R>>(
    window: WebviewWindowBuilder<'_, R, M>,
) -> WebviewWindowBuilder<'_, R, M> {
    #[cfg(target_os = "macos")]
    {
        window
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            // Centred on the sidebar's top row (its toggle button's centre is
            // 33.5pt down, below the floating sidebar's 8pt inset). Tao's y is
            // the title bar's height less a button's, and the 14pt buttons
            // keep 9pt from its bottom, so the centre lands at y - 2.25.
            .traffic_light_position(tauri::LogicalPosition::new(18.0, 35.75))
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.decorations(false)
    }
}

/// Runs blocking Core work away from the interface thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn core_status(core: State<'_, Core>) -> Value {
    serde_json::json!({ "connected": core.connected() })
}

#[tauri::command]
async fn core_retry(core: State<'_, Core>) -> Result<(), String> {
    let core = core.inner().clone();
    blocking(move || core.retry()).await
}

#[tauri::command]
fn core_send(core: State<'_, Core>, message: Value) -> Result<(), String> {
    core.send(message)
}

#[tauri::command]
async fn core_request(core: State<'_, Core>, message: Value) -> Result<Value, String> {
    let core = core.inner().clone();
    blocking(move || core.request(message)).await
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            core_status,
            core_retry,
            core_send,
            core_request,
            workspace_commands::get_workspace,
            workspace_commands::get_default_workspace,
            workspace_commands::choose_project_workspace,
            workspace_commands::set_workspace,
            workspace_commands::choose_workspace,
            workspace_commands::list_workspace_files,
            workspace_commands::read_workspace_file,
            workspace_commands::write_workspace_file,
            workspace_commands::choose_chat_attachments,
            terminal_commands::start_terminal,
            terminal_commands::write_terminal,
            terminal_commands::resize_terminal,
            terminal_commands::close_terminal,
            terminal_commands::open_workspace_terminal
        ])
        .setup(|app| {
            let home = dirs::home_dir().unwrap_or_default();
            let record = paths::read_install_record(&paths::core_dir());
            let workspace = Workspace::new(workspace::startup_workspace(&Startup {
                env: std::env::var_os("LUMA_WORKSPACE")
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from),
                desktop_dir: paths::desktop_dir(),
                packaged: !tauri::is_dev(),
                installed: paths::default_workspace(&record, &home),
                cwd: std::env::current_dir().unwrap_or_else(|_| home.clone()),
            }));
            app.manage(workspace.clone());
            // Before Core or a terminal starts, as Electron did.
            terminal::load_login_path();
            let emitting = app.handle().clone();
            let terminals =
                Terminals::new(std::sync::Arc::new(move |event: &str, payload: Value| {
                    let _ = emitting.emit(event, payload);
                }));
            app.manage(terminals.clone());

            let handle = app.handle().clone();
            let spawning = handle.clone();
            let config = Config::new(move || {
                let mut command = Command::new(core_binary(&spawning));
                command
                    .arg("desktop-server")
                    .current_dir(workspace.current())
                    .env(
                        "LUMA_TITLEBAR_STATUS_FILE",
                        paths::core_dir().join("titlebar-status.json"),
                    );
                if let Some(path) = terminal::login_path_env() {
                    command.env("PATH", path);
                }
                command
            });
            let core = Core::new(config, move |event: &Value| {
                let _ = handle.emit("luma:event", event);
            });
            app.manage(core.clone());
            core.start();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Luma")
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
                // The renderer needs this before its first paint.
                .initialization_script(format!("window.__LUMA_PLATFORM__ = {PLATFORM:?};"))
                // A reload discards the page that owned the terminals.
                .on_page_load(move |_window, payload| {
                    if payload.event() == tauri::webview::PageLoadEvent::Started {
                        terminals.close_all();
                    }
                });
            title_bar(window).build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Luma Desktop")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Terminals>().close_all();
                app.state::<Core>().stop();
            }
        });
}
