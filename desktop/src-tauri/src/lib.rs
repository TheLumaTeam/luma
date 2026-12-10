pub mod allowlist;
pub mod core;
pub mod migrate;
pub mod native;
pub mod notifier;
pub mod paths;
pub mod terminal;
pub mod window;
pub mod workspace;

use crate::core::{Config, Core};
use crate::terminal::{Terminals, commands as terminal_commands};
use crate::workspace::{Startup, Workspace, commands as workspace_commands};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder,
    menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder},
};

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
    native::selected_core_binary(app.path().resource_dir().ok().as_deref())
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

/// The material behind the page, as in Electron: macOS sidebar vibrancy and
/// Windows acrylic under a transparent window; Linux stays solid.
fn background<R: tauri::Runtime, M: Manager<R>>(
    window: WebviewWindowBuilder<'_, R, M>,
) -> WebviewWindowBuilder<'_, R, M> {
    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        window.transparent(true).effects(
            EffectsBuilder::new()
                .effect(Effect::Sidebar)
                .state(EffectState::FollowsWindowActiveState)
                .build(),
        )
    }
    #[cfg(windows)]
    {
        use tauri::window::{Effect, EffectsBuilder};
        window
            .transparent(true)
            .effects(EffectsBuilder::new().effect(Effect::Acrylic).build())
    }
    #[cfg(target_os = "linux")]
    {
        window.background_color(tauri::window::Color(0x1A, 0x19, 0x18, 0xFF))
    }
}

fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    let terminals = app.state::<Terminals>().inner().clone();
    let dev_url = tauri::is_dev()
        .then(|| app.config().build.dev_url.clone())
        .flatten();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Luma")
        .inner_size(1280.0, 820.0)
        .min_inner_size(900.0, 600.0)
        .initialization_script(format!("window.__LUMA_PLATFORM__ = {PLATFORM:?};"))
        // Links leave the app for the browser instead of replacing it.
        .on_navigation(move |url| window::handle_navigation(url, dev_url.as_ref()))
        .on_new_window(|url, _features| {
            if let Err(error) = window::open_in_browser(url.as_str()) {
                eprintln!("[luma] blocked a new window for {}: {error}", url.scheme());
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_page_load(move |_window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                terminals.close_all();
            }
        });
    background(title_bar(window)).build()?;
    Ok(())
}

/// Runs blocking Core work away from the interface thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

fn install_menu(app: &AppHandle) -> tauri::Result<()> {
    let settings = MenuItemBuilder::with_id("open-settings", "Settings…")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+,"
        } else {
            "Ctrl+,"
        })
        .build(app)?;
    let new_chat = MenuItemBuilder::with_id("new-chat", "New Chat")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+N"
        } else {
            "Ctrl+N"
        })
        .build(app)?;
    let open_workspace = MenuItemBuilder::with_id("open-workspace", "Open Workspace…")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+Shift+O"
        } else {
            "Ctrl+Shift+O"
        })
        .build(app)?;
    let toggle_sidebar = MenuItemBuilder::with_id("toggle-sidebar", "Toggle Sidebar")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+B"
        } else {
            "Ctrl+B"
        })
        .build(app)?;
    let reload = MenuItemBuilder::with_id("reload", "Reload")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+R"
        } else {
            "Ctrl+R"
        })
        .build(app)?;
    let devtools = MenuItemBuilder::with_id("toggle-devtools", "Toggle Developer Tools")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+Alt+I"
        } else {
            "Ctrl+Shift+I"
        })
        .build(app)?;
    let reset_zoom = MenuItemBuilder::with_id("reset-zoom", "Reset Zoom")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+0"
        } else {
            "Ctrl+0"
        })
        .build(app)?;
    let zoom_in = MenuItemBuilder::with_id("zoom-in", "Zoom In")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+="
        } else {
            "Ctrl+="
        })
        .build(app)?;
    let zoom_out = MenuItemBuilder::with_id("zoom-out", "Zoom Out")
        .accelerator(if cfg!(target_os = "macos") {
            "Cmd+-"
        } else {
            "Ctrl+-"
        })
        .build(app)?;
    let fullscreen = PredefinedMenuItem::fullscreen(app, Some("Enter Full Screen"))?;
    let mut file_builder = SubmenuBuilder::new(app, "File")
        .item(&new_chat)
        .item(&open_workspace)
        .separator();
    if !cfg!(target_os = "macos") {
        file_builder = file_builder.item(&settings).separator();
    }
    let file_close = if cfg!(target_os = "macos") {
        PredefinedMenuItem::close_window(app, None)?
    } else {
        PredefinedMenuItem::quit(app, None)?
    };
    let file = file_builder.item(&file_close).build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&toggle_sidebar)
        .separator()
        .item(&reload)
        .item(&devtools)
        .separator()
        .item(&reset_zoom)
        .item(&zoom_in)
        .item(&zoom_out)
        .separator()
        .item(&fullscreen)
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::zoom(app, None)?)
        .build()?;
    let mut menu_builder = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let about = PredefinedMenuItem::about(app, Some("About Luma"), None)?;
        let services = PredefinedMenuItem::services(app, None)?;
        let hide = PredefinedMenuItem::hide(app, None)?;
        let hide_others = PredefinedMenuItem::hide_others(app, None)?;
        let show_all = PredefinedMenuItem::show_all(app, None)?;
        let quit = PredefinedMenuItem::quit(app, None)?;
        let application = SubmenuBuilder::new(app, "Luma")
            .item(&about)
            .separator()
            .item(&settings)
            .separator()
            .item(&services)
            .separator()
            .item(&hide)
            .item(&hide_others)
            .item(&show_all)
            .separator()
            .item(&quit)
            .build()?;
        menu_builder = menu_builder.item(&application);
    }
    let menu = menu_builder
        .item(&file)
        .item(&edit)
        .item(&view)
        .item(&window)
        .build()?;
    app.set_menu(menu)?;
    let zoom_level = std::sync::Arc::new(std::sync::Mutex::new(1.0_f64));
    app.on_menu_event(move |app, event| {
        let id = event.id().as_ref();
        let name = match id {
            "open-settings" => Some("luma:open-settings"),
            "new-chat" => Some("luma:new-chat"),
            "open-workspace" => Some("luma:open-workspace"),
            "toggle-sidebar" => Some("luma:toggle-sidebar"),
            _ => None,
        };
        if let Some(name) = name {
            let _ = app.emit(name, ());
            return;
        }
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        match id {
            "reload" => {
                let _ = window.reload();
            }
            "toggle-devtools" => {
                if window.is_devtools_open() {
                    window.close_devtools();
                } else {
                    window.open_devtools();
                }
            }
            "reset-zoom" | "zoom-in" | "zoom-out" => {
                if let Ok(mut level) = zoom_level.lock() {
                    *level = match id {
                        "zoom-in" => (*level * 1.1).min(2.0),
                        "zoom-out" => (*level / 1.1).max(0.5),
                        _ => 1.0,
                    };
                    let _ = window.set_zoom(*level);
                }
            }
            _ => {}
        }
    });
    Ok(())
}

fn start_titlebar_status_bridge(app: AppHandle) {
    std::thread::spawn(move || {
        let path = paths::core_dir().join("titlebar-status.json");
        let mut previous = String::new();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(350));
            let contents = std::fs::read_to_string(&path).unwrap_or_default();
            if contents == previous {
                continue;
            }
            previous.clone_from(&contents);
            let status = serde_json::from_str::<Value>(&contents).ok().and_then(|value| {
                let stale = value["at"].as_f64().is_some_and(|at| {
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|now| now.as_secs_f64() - at > 600.0)
                        .unwrap_or(true)
                });
                let text = value["text"].as_str()?.trim();
                if stale || text.is_empty() {
                    return None;
                }
                let color = value["color"]
                    .as_str()
                    .filter(|color| ["blue", "green", "amber", "red", "muted"].contains(color))
                    .unwrap_or("blue");
                Some(serde_json::json!({ "text": text.chars().take(48).collect::<String>(), "color": color }))
            });
            let _ = app.emit("luma:titlebar-status", status);
        }
    });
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
        .plugin(tauri_plugin_notification::init())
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
            terminal_commands::open_workspace_terminal,
            native::commands::get_notification_preferences,
            native::commands::set_notification_preferences,
            native::commands::get_cache_directory,
            native::commands::list_cache_files,
            native::commands::read_cache_file,
            native::commands::get_install_user_name,
            native::commands::get_core_binary,
            native::commands::choose_core_binary,
            native::commands::set_core_binary,
            native::commands::get_gateway_info,
            native::commands::gateway_command,
            native::commands::get_gateway_logs,
            native::commands::open_gateway_log,
            native::commands::get_skills,
            native::commands::create_skill,
            native::commands::save_skill,
            native::commands::delete_skill,
            native::commands::open_extension_folder,
            native::commands::choose_plugin_package,
            native::commands::toggle_fullscreen,
            native::commands::set_titlebar_theme,
            native::commands::quit,
            window::commands::open_external_url,
            migrate::commands::legacy_settings,
            migrate::commands::legacy_settings_done
        ])
        .setup(|app| {
            install_menu(app.handle())?;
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
            start_titlebar_status_bridge(app.handle().clone());
            create_main_window(app.handle())?;
            notifier::start(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Luma Desktop")
        .run(|app, event| match event {
            RunEvent::Exit => {
                app.state::<Terminals>().close_all();
                app.state::<Core>().stop();
            }
            #[cfg(target_os = "macos")]
            RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "main" => {
                app.state::<Terminals>().close_all();
                app.state::<Core>().stop();
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                } else {
                    let core = app.state::<Core>().inner().clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = core.restart_and_wait();
                    });
                    if let Err(error) = create_main_window(app) {
                        eprintln!("[luma] could not recreate the main window: {error}");
                    }
                }
            }
            _ => {}
        });
}
