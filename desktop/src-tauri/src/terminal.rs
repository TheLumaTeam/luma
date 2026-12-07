//! Embedded terminals, the external terminal, and the login shell PATH.
//! Limits and error text match the Electron main process.

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

const MAX_INPUT: usize = 16_384;
const MAX_LOGIN_OUTPUT: usize = 64 * 1024;

/// Receives `luma:terminal-data` and `luma:terminal-exit` events.
pub type Sink = Arc<dyn Fn(&str, Value) + Send + Sync>;

pub struct Shell {
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl Shell {
    /// `$SHELL -l`, or PowerShell on Windows.
    pub fn user() -> Self {
        if cfg!(windows) {
            Shell {
                program: std::env::var_os("PWSH")
                    .unwrap_or_else(|| "powershell.exe".into())
                    .into(),
                args: vec!["-NoLogo".into()],
            }
        } else {
            Shell {
                program: std::env::var_os("SHELL")
                    .unwrap_or_else(|| "/bin/zsh".into())
                    .into(),
                args: vec!["-l".into()],
            }
        }
    }
}

/// Columns 20–400 and rows 5–160; 100×28 when not given.
pub fn clamp_size(cols: Option<f64>, rows: Option<f64>) -> (u16, u16) {
    let clamp = |value: Option<f64>, low: f64, high: f64, default: u16| match value {
        Some(value) if value.is_finite() => value.floor().clamp(low, high) as u16,
        _ => default,
    };
    (clamp(cols, 20.0, 400.0, 100), clamp(rows, 5.0, 160.0, 28))
}

/// Turns PTY reads into text without splitting a character between reads.
#[derive(Default)]
pub struct Utf8Decoder {
    pending: Vec<u8>,
}

impl Utf8Decoder {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut text = String::new();
        let mut rest: &[u8] = &self.pending;
        loop {
            match std::str::from_utf8(rest) {
                Ok(valid) => {
                    text.push_str(valid);
                    rest = &[];
                    break;
                }
                Err(error) => {
                    let (valid, after) = rest.split_at(error.valid_up_to());
                    text.push_str(std::str::from_utf8(valid).unwrap_or_default());
                    match error.error_len() {
                        // An unfinished character: wait for the next read.
                        None => {
                            rest = after;
                            break;
                        }
                        Some(invalid) => {
                            text.push('\u{fffd}');
                            rest = &after[invalid..];
                        }
                    }
                }
            }
        }
        self.pending = rest.to_vec();
        text
    }
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

impl Session {
    /// Ends the shell and whatever it started in its process group, which
    /// would otherwise keep the terminal open.
    fn end(mut self) {
        let _ = self.killer.kill();
        #[cfg(unix)]
        if let Some(pid) = self.pid.and_then(|pid| i32::try_from(pid).ok()) {
            // SAFETY: killpg only sends a signal; the shell leads its own group.
            unsafe {
                libc::killpg(pid, libc::SIGHUP);
            }
        }
    }
}

/// How long the exit event waits for output still being read.
const DRAIN: Duration = Duration::from_millis(250);

#[derive(Clone)]
pub struct Terminals {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
    sink: Sink,
}

impl Terminals {
    pub fn new(sink: Sink) -> Self {
        Terminals {
            sessions: Arc::default(),
            sink,
        }
    }

    pub fn count(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }

    pub fn start(&self, cwd: &Path, size: (u16, u16)) -> Result<String, String> {
        self.start_shell(&Shell::user(), cwd, size)
    }

    pub fn start_shell(
        &self,
        shell: &Shell,
        cwd: &Path,
        (cols, rows): (u16, u16),
    ) -> Result<String, String> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| error.to_string())?;
        let mut command = CommandBuilder::new(&shell.program);
        command.args(&shell.args);
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        command.env("LUMA_WORKSPACE", cwd);
        if let Some(path) = login_path_env() {
            command.env("PATH", path);
        }
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| error.to_string())?;
        // The shell holds the other end; ours must close so reads end with it.
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| error.to_string())?;
        let id = uuid::Uuid::new_v4().to_string();
        self.sessions.lock().unwrap().insert(
            id.clone(),
            Session {
                master: pair.master,
                writer,
                killer: child.clone_killer(),
                pid: child.process_id(),
            },
        );

        let (read_all, reading_done) = channel::<()>();
        let sink = self.sink.clone();
        let session_id = id.clone();
        thread::spawn(move || {
            let mut decoder = Utf8Decoder::default();
            let mut buffer = [0u8; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        let data = decoder.push(&buffer[..read]);
                        if !data.is_empty() {
                            sink(
                                "luma:terminal-data",
                                json!({ "id": session_id, "data": data }),
                            );
                        }
                    }
                }
            }
            let _ = read_all.send(());
        });

        // Exit is reported when the shell ends, even if something it started
        // still holds the terminal open.
        let sessions = self.sessions.clone();
        let sink = self.sink.clone();
        let session_id = id.clone();
        thread::spawn(move || {
            let status = child.wait();
            let _ = reading_done.recv_timeout(DRAIN);
            sessions.lock().unwrap().remove(&session_id);
            let (code, signal) = match &status {
                Ok(status) => (Some(status.exit_code()), status.signal().map(str::to_owned)),
                Err(_) => (None, None),
            };
            sink(
                "luma:terminal-exit",
                json!({ "id": session_id, "code": code, "signal": signal }),
            );
        });
        Ok(id)
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(id)
            .ok_or("Terminal session is no longer available.")?;
        // Electron measured UTF-16 units.
        if data.encode_utf16().count() > MAX_INPUT {
            return Err("Terminal input is too large.".into());
        }
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|()| session.writer.flush())
            .map_err(|error| error.to_string())
    }

    pub fn resize(&self, id: &str, size: (u16, u16)) -> bool {
        let sessions = self.sessions.lock().unwrap();
        let Some(session) = sessions.get(id) else {
            return false;
        };
        session
            .master
            .resize(PtySize {
                cols: size.0,
                rows: size.1,
                pixel_width: 0,
                pixel_height: 0,
            })
            .is_ok()
    }

    pub fn close(&self, id: &str) {
        let session = self.sessions.lock().unwrap().remove(id);
        if let Some(session) = session {
            session.end();
        }
    }

    /// Ends every shell: on page load and on quit.
    pub fn close_all(&self) {
        let sessions: Vec<Session> = self
            .sessions
            .lock()
            .unwrap()
            .drain()
            .map(|(_, session)| session)
            .collect();
        sessions.into_iter().for_each(Session::end);
    }
}

/// Opens the system terminal in the workspace.
pub fn open_external(cwd: &Path) -> Result<(), String> {
    let (program, args): (&str, Vec<&std::ffi::OsStr>) = if cfg!(target_os = "macos") {
        (
            "open",
            vec!["-a".as_ref(), "Terminal".as_ref(), cwd.as_os_str()],
        )
    } else if cfg!(windows) {
        ("wt.exe", vec!["-d".as_ref(), cwd.as_os_str()])
    } else {
        (
            "x-terminal-emulator",
            vec!["--working-directory".as_ref(), cwd.as_os_str()],
        )
    };
    Command::new(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|error| format!("Could not open a terminal ({program}): {error}"))
}

/// `discovered` first, then `current`, without blanks or repeats.
pub fn merge_paths(discovered: &str, current: &str) -> String {
    let separator = if cfg!(windows) { ';' } else { ':' };
    let mut seen = std::collections::HashSet::new();
    discovered
        .split(separator)
        .chain(current.split(separator))
        .filter(|entry| !entry.is_empty() && seen.insert(*entry))
        .collect::<Vec<_>>()
        .join(&separator.to_string())
}

/// The PATH an interactive login shell sets up, or nothing if the shell
/// fails, prints too much, or takes too long.
pub fn login_path(shell: &Path, timeout: Duration) -> Option<String> {
    let mut child = Command::new(shell)
        .args(["-ilc", "printf '%s\\n' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, received) = channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let mut buffer = [0u8; 8192];
        let result = loop {
            match stdout.read(&mut buffer) {
                Ok(0) => break Some(output),
                Ok(read) => {
                    output.extend_from_slice(&buffer[..read]);
                    if output.len() > MAX_LOGIN_OUTPUT {
                        break None;
                    }
                }
                Err(_) => break None,
            }
        };
        let _ = sender.send(result);
    });
    let output = match received.recv_timeout(timeout) {
        Ok(Some(output)) => output,
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
    };
    if !child.wait().ok()?.success() {
        return None;
    }
    let text = String::from_utf8(output).ok()?;
    let candidate = text.trim().lines().last()?.trim();
    candidate.contains(':').then(|| candidate.to_owned())
}

static LOGIN_PATH: OnceLock<Option<String>> = OnceLock::new();

/// On macOS, apps opened from the Finder get a minimal PATH; ask the login
/// shell once, before Core or any terminal starts.
pub fn load_login_path() {
    LOGIN_PATH.get_or_init(|| {
        if !cfg!(target_os = "macos") {
            return None;
        }
        let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
        let discovered = login_path(Path::new(&shell), Duration::from_secs(5))?;
        let current = std::env::var("PATH").unwrap_or_default();
        Some(merge_paths(&discovered, &current))
    });
}

/// The PATH for child processes, when the login shell gave a better one.
pub fn login_path_env() -> Option<&'static str> {
    LOGIN_PATH.get().and_then(|path| path.as_deref())
}

pub mod commands {
    use super::{Terminals, clamp_size, open_external};
    use crate::workspace::Workspace;
    use serde_json::{Value, json};
    use tauri::State;

    #[tauri::command]
    pub fn start_terminal(
        terminals: State<'_, Terminals>,
        workspace: State<'_, Workspace>,
        cols: Option<f64>,
        rows: Option<f64>,
    ) -> Result<Value, String> {
        let id = terminals.start(&workspace.current(), clamp_size(cols, rows))?;
        Ok(json!({ "id": id }))
    }

    #[tauri::command]
    pub fn write_terminal(
        terminals: State<'_, Terminals>,
        id: String,
        data: String,
    ) -> Result<Value, String> {
        terminals.write(&id, &data)?;
        Ok(json!({ "ok": true }))
    }

    #[tauri::command]
    pub fn resize_terminal(
        terminals: State<'_, Terminals>,
        id: String,
        cols: f64,
        rows: f64,
    ) -> Value {
        json!({ "ok": terminals.resize(&id, clamp_size(Some(cols), Some(rows))) })
    }

    #[tauri::command]
    pub fn close_terminal(terminals: State<'_, Terminals>, id: String) -> Value {
        terminals.close(&id);
        json!({ "ok": true })
    }

    #[tauri::command]
    pub fn open_workspace_terminal(workspace: State<'_, Workspace>) -> Result<Value, String> {
        open_external(&workspace.current())?;
        Ok(json!({ "ok": true }))
    }
}

#[cfg(all(test, unix))]
#[path = "terminal_tests.rs"]
mod tests;
