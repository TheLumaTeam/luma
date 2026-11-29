pub mod paths;

use tauri::{WebviewUrl, WebviewWindowBuilder};

/// Node's platform names, which the interface already understands.
const PLATFORM: &str = if cfg!(target_os = "macos") {
    "darwin"
} else if cfg!(windows) {
    "win32"
} else {
    "linux"
};

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Luma")
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
                // The renderer needs this before its first paint.
                .initialization_script(format!("window.__LUMA_PLATFORM__ = {PLATFORM:?};"))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Luma Desktop");
}
