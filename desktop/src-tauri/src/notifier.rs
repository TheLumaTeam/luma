//! Shows Luma's notifications from the app process.
//!
//! The gateway owns notifications (history, mute, quiet hours, duplicates).
//! This thread subscribes over the gateway's owner-only control socket and
//! shows each notification it is handed. It runs while the app runs, even
//! with every window closed, so notifications arrive while the interface is
//! closed. If the app is not running at all, the gateway shows them itself.

use std::io::{BufRead, BufReader, Read, Write};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

const HANDSHAKE: &[u8] = b"LUMA_GATEWAY\n";
const READY: &[u8] = b"NOTIFYING\n";
const RETRY: Duration = Duration::from_secs(3);

/// The fields of a core `NotificationRecord` the app needs.
#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct Notification {
    pub id: String,
    pub agent_id: Option<String>,
    pub title: String,
    pub body: String,
    /// The gateway asks for a sound when the notification needs the user.
    #[serde(default)]
    pub sound: bool,
}

/// Parse one line the gateway sent. Unknown fields are ignored.
pub fn parse_line(line: &str) -> Option<Notification> {
    serde_json::from_str(line.trim()).ok()
}

/// Read the gateway's greeting and subscribe on an open control connection,
/// returning a reader positioned at the first notification line.
pub fn subscribe<S: Read + Write>(
    mut stream: S,
    token: Option<&str>,
) -> std::io::Result<BufReader<S>> {
    let mut greeting = vec![0; HANDSHAKE.len()];
    stream.read_exact(&mut greeting)?;
    if greeting != HANDSHAKE {
        return Err(std::io::Error::other("not a Luma gateway"));
    }
    let command = match token {
        Some(token) => format!("LUMA_GATEWAY_NOTIFY {token}\n"),
        None => "LUMA_GATEWAY_NOTIFY\n".to_owned(),
    };
    stream.write_all(command.as_bytes())?;
    stream.flush()?;
    let mut ready = vec![0; READY.len()];
    stream.read_exact(&mut ready)?;
    if ready != READY {
        return Err(std::io::Error::other(
            "the gateway refused the subscription",
        ));
    }
    Ok(BufReader::new(stream))
}

#[cfg(unix)]
fn socket_path() -> std::path::PathBuf {
    // Mirrors `gateway::socket_path` in the core.
    let configured = crate::paths::core_dir().join("gateway.sock");
    if configured.to_string_lossy().len() < 100 {
        return configured;
    }
    let uid = unsafe { libc::geteuid() };
    std::path::PathBuf::from(format!("/tmp/luma-gateway-{uid}.sock"))
}

fn connect() -> std::io::Result<BufReader<Box<dyn ReadWrite>>> {
    #[cfg(unix)]
    {
        let stream = std::os::unix::net::UnixStream::connect(socket_path())?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut reader = subscribe(Box::new(stream) as Box<dyn ReadWrite>, None)?;
        clear_timeout(&mut reader);
        Ok(reader)
    }
    #[cfg(not(unix))]
    {
        // Mirrors the core's Windows control port and token.
        let token = std::fs::read_to_string(crate::paths::core_dir().join("gateway.token"))?;
        let stream = std::net::TcpStream::connect(("127.0.0.1", 39_271))?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut reader = subscribe(Box::new(stream) as Box<dyn ReadWrite>, Some(token.trim()))?;
        clear_timeout(&mut reader);
        Ok(reader)
    }
}

pub trait ReadWrite: Read + Write + Send {
    /// Notifications can be hours apart; only the handshake has a deadline.
    fn wait_indefinitely(&self) {}
}

#[cfg(unix)]
impl ReadWrite for std::os::unix::net::UnixStream {
    fn wait_indefinitely(&self) {
        let _ = self.set_read_timeout(None);
    }
}

#[cfg(not(unix))]
impl ReadWrite for std::net::TcpStream {
    fn wait_indefinitely(&self) {
        let _ = self.set_read_timeout(None);
    }
}

fn clear_timeout(reader: &mut BufReader<Box<dyn ReadWrite>>) {
    reader.get_ref().wait_indefinitely();
}

fn main_window_focused(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.is_focused().ok())
        .unwrap_or(false)
}

fn show(app: &AppHandle, notification: &Notification) {
    // The user is looking at Luma: the in-app history already shows it.
    if main_window_focused(app) {
        return;
    }
    let mut builder = app
        .notification()
        .builder()
        .title(&notification.title)
        .body(&notification.body);
    if notification.sound {
        builder = builder.sound("Glass");
    }
    if let Err(error) = builder.show() {
        eprintln!("[luma] could not show a notification: {error}");
    }
}

/// Subscribe for the life of the app, reconnecting when the gateway restarts.
pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("luma-notifier".into())
        .spawn(move || {
            loop {
                if let Ok(reader) = connect() {
                    for line in reader.lines() {
                        let Ok(line) = line else { break };
                        if let Some(notification) = parse_line(&line) {
                            show(&app, &notification);
                        }
                    }
                }
                std::thread::sleep(RETRY);
            }
        })
        .expect("could not start the notification thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// A scripted gateway: what it sends, and what the client wrote.
    struct Scripted {
        incoming: Cursor<Vec<u8>>,
        written: Vec<u8>,
    }

    impl Read for Scripted {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            self.incoming.read(buffer)
        }
    }

    impl Write for Scripted {
        fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
            self.written.extend_from_slice(buffer);
            Ok(buffer.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn gateway(lines: &str) -> Scripted {
        Scripted {
            incoming: Cursor::new(format!("LUMA_GATEWAY\nNOTIFYING\n{lines}").into_bytes()),
            written: Vec::new(),
        }
    }

    #[test]
    fn subscribing_sends_the_command_and_yields_notification_lines() {
        let reader = subscribe(
            gateway("{\"id\":\"n1\",\"agent_id\":\"a1\",\"title\":\"Ada\",\"body\":\"Done\",\"priority\":\"high\",\"sound\":true}\n"),
            None,
        )
        .unwrap();
        let lines: Vec<_> = reader.lines().map(Result::unwrap).collect();
        assert_eq!(
            parse_line(&lines[0]),
            Some(Notification {
                id: "n1".into(),
                agent_id: Some("a1".into()),
                title: "Ada".into(),
                body: "Done".into(),
                sound: true,
            })
        );
    }

    #[test]
    fn the_windows_port_sends_its_token() {
        let reader = subscribe(gateway(""), Some("secret")).unwrap();
        assert_eq!(reader.get_ref().written, b"LUMA_GATEWAY_NOTIFY secret\n");
    }

    #[test]
    fn a_refusal_or_another_service_is_an_error() {
        let refused = Scripted {
            incoming: Cursor::new(b"LUMA_GATEWAY\n".to_vec()),
            written: Vec::new(),
        };
        assert!(subscribe(refused, None).is_err());
        let other = Scripted {
            incoming: Cursor::new(b"HTTP/1.1 200\n".to_vec()),
            written: Vec::new(),
        };
        assert!(subscribe(other, None).is_err());
        assert_eq!(parse_line("not json"), None);
    }
}
