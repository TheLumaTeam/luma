//! Long-lived local gateway for Teammates background execution.
//!
//! The gateway owns the task supervisor independently of any UI process.
//! Desktop, Dashboard and Ink may connect and disconnect without taking
//! scheduled or queued teammate work down with them.

use anyhow::{Context, Result, bail};
#[cfg(unix)]
use std::fs::OpenOptions;
use std::{
    process::{Command, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::broadcast,
    time::sleep,
};
use tokio_util::sync::CancellationToken;

use crate::{config, runtime::RuntimeStore, worker::RuntimeSupervisor};

const HANDSHAKE: &[u8] = b"LUMA_GATEWAY\n";
const STOP_COMMAND: &str = "LUMA_GATEWAY_STOP";
/// Subscribes a desktop app to notifications. The gateway answers
/// `NOTIFYING` and then sends one JSON notification per line.
const NOTIFY_COMMAND: &str = "LUMA_GATEWAY_NOTIFY";

/// Notifications for subscribed desktop apps, as JSON lines.
type NotifierHub = broadcast::Sender<String>;

pub async fn ensure_running() -> Result<()> {
    if is_running().await {
        // Task workers are spawned from the gateway's own executable, so a
        // gateway left running by another build (an installed release while
        // developing, or this binary before a rebuild) would run every
        // Teammate task with that other build's code and bundled skills.
        if recorded_identity().as_deref() == executable_identity().as_deref() {
            return Ok(());
        }
        tracing::warn!("replacing a Luma gateway that runs a different core executable");
        stop_and_wait().await?;
    }

    let executable = std::env::current_exe().context("locating the Luma core executable")?;
    let mut command = Command::new(executable);
    // Its own process group keeps the gateway out of the terminal's job
    // control: closing the terminal that started a client must not hang it up.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command
        .arg("gateway")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("starting the persistent Luma gateway")?;

    for _ in 0..80 {
        if is_running().await {
            return Ok(());
        }
        sleep(Duration::from_millis(100)).await;
    }

    bail!("Luma gateway did not become ready; inspect the Luma log for startup errors")
}

/// Gateway management commands used by the Ink CLI and desktop shell.
pub async fn run_command(args: &[String]) -> Result<()> {
    match args {
        [] => run().await,
        [command] if command == "status" => {
            println!(
                "{}",
                if is_running().await {
                    "running"
                } else {
                    "stopped"
                }
            );
            Ok(())
        }
        [command] if command == "start" => {
            ensure_running().await?;
            println!("Luma gateway started.");
            Ok(())
        }
        [command] if command == "stop" => stop().await,
        [command] if command == "restart" => {
            stop().await?;
            ensure_running().await?;
            println!("Luma gateway restarted.");
            Ok(())
        }
        [command, action] if command == "autostart" => {
            let status = match action.as_str() {
                "on" => crate::autostart::enable()?,
                "off" => crate::autostart::disable()?,
                "status" => crate::autostart::status()?,
                _ => bail!("usage: luma-core gateway autostart [on|off|status]"),
            };
            println!(
                "{}",
                if !status.supported {
                    "unsupported"
                } else if status.installed {
                    "on"
                } else {
                    "off"
                }
            );
            Ok(())
        }
        _ => bail!("usage: luma-core gateway [status|start|stop|restart|autostart on|off|status]"),
    }
}

/// Stop the detached gateway through its owner-only local control socket.
pub async fn stop() -> Result<()> {
    if !is_running().await {
        println!("Luma gateway is already stopped.");
        return Ok(());
    }
    stop_and_wait().await?;
    println!("Luma gateway stopped.");
    Ok(())
}

/// Stop the detached gateway without writing to stdout. Protocol clients use
/// this so a status message cannot corrupt their JSONL response stream.
pub async fn stop_silently() -> Result<()> {
    if is_running().await {
        stop_and_wait().await?;
    }
    Ok(())
}

/// Stop a running gateway without printing: `desktop-server` calls this and
/// its stdout carries the JSONL protocol.
async fn stop_and_wait() -> Result<()> {
    send_stop_request().await?;
    for _ in 0..80 {
        if !is_running().await {
            return Ok(());
        }
        sleep(Duration::from_millis(100)).await;
    }
    bail!("Luma gateway did not stop within 8 seconds")
}

fn identity_path() -> std::path::PathBuf {
    config::config_dir().join("gateway.binary")
}

/// Which build this process is: its executable path plus the file's size and
/// modification time, so a rebuild at the same path counts as different.
fn executable_identity() -> Option<String> {
    let executable = std::env::current_exe().ok()?;
    let executable = std::fs::canonicalize(&executable).unwrap_or(executable);
    let metadata = std::fs::metadata(&executable).ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some(format!(
        "{}\n{}\n{modified}",
        executable.display(),
        metadata.len()
    ))
}

/// The identity the running gateway wrote at startup. Gateways from before
/// this record existed have none, and are treated as a different build.
fn recorded_identity() -> Option<String> {
    std::fs::read_to_string(identity_path()).ok()
}

fn record_identity() {
    if let Some(identity) = executable_identity()
        && let Err(error) = std::fs::write(identity_path(), identity)
    {
        tracing::warn!(%error, "could not record the gateway executable");
    }
}

pub async fn run() -> Result<()> {
    #[cfg(unix)]
    return run_unix().await;

    #[cfg(not(unix))]
    return run_tcp().await;
}

async fn start_supervisor() -> Result<(CancellationToken, tokio::task::JoinHandle<()>, NotifierHub)>
{
    let store = RuntimeStore::open_default()?;
    let recovered = store.recover_after_restart()?;
    if !recovered.is_empty() {
        tracing::warn!(
            count = recovered.len(),
            "gateway reconciled unfinished tasks at startup"
        );
    }
    let shutdown = CancellationToken::new();
    let supervisor = RuntimeSupervisor::new(store);
    let task = tokio::spawn(supervisor.run(shutdown.clone()));
    let (hub, _) = broadcast::channel(64);
    tokio::spawn(deliver_notifications(
        RuntimeStore::open_default()?,
        hub.clone(),
        shutdown.clone(),
    ));
    tokio::spawn(crate::event_source_runner::run(
        RuntimeStore::open_default()?,
        shutdown.clone(),
    ));
    Ok((shutdown, task, hub))
}

/// Hand each pending notification to one deliverer: a subscribed desktop
/// app if there is one, otherwise the system fallback when it is enabled.
/// Claiming first means two deliverers can never show the same one.
fn deliver_pending(
    store: &RuntimeStore,
    desktop_subscribed: bool,
    send_to_desktop: impl Fn(&crate::notifications::NotificationRecord),
    show_with_system: impl Fn(&crate::notifications::NotificationRecord),
) -> Result<usize> {
    let pending = store.pending_notifications(crate::runtime::now())?;
    if pending.is_empty() {
        return Ok(0);
    }
    let fallback = store.notification_settings()?.system_fallback;
    let mut delivered = 0;
    for notification in pending {
        if desktop_subscribed {
            if store.claim_notification(&notification.id, "desktop")? {
                send_to_desktop(&notification);
                delivered += 1;
            }
        } else if fallback && store.claim_notification(&notification.id, "system")? {
            show_with_system(&notification);
            delivered += 1;
        }
        // Otherwise it waits for a desktop app until it expires.
    }
    Ok(delivered)
}

async fn deliver_notifications(store: RuntimeStore, hub: NotifierHub, shutdown: CancellationToken) {
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            _ = shutdown.cancelled() => break,
            _ = interval.tick() => {
                let result = deliver_pending(
                    &store,
                    hub.receiver_count() > 0,
                    |notification| {
                        let sound = store
                            .notification_settings()
                            .map(|settings| settings.wants_sound(notification))
                            .unwrap_or(false);
                        if let Ok(mut value) = serde_json::to_value(notification) {
                            value["sound"] = sound.into();
                            let _ = hub.send(value.to_string());
                        }
                    },
                    |notification| {
                        let notification = notification.clone();
                        let sound = store
                            .notification_settings()
                            .map(|settings| settings.wants_sound(&notification))
                            .unwrap_or(false);
                        tokio::task::spawn_blocking(move || {
                            if let Err(error) = crate::notifications::show_with_system(&notification, sound) {
                                tracing::warn!(%error, "could not show a system notification");
                            }
                        });
                    },
                );
                if let Err(error) = result {
                    tracing::warn!(%error, "notification delivery failed");
                }
            }
        }
    }
}

/// Read one command line (at most 160 bytes) from a control connection.
async fn read_command<S: AsyncRead + Unpin>(stream: &mut S) -> Option<String> {
    let mut line = Vec::new();
    let mut byte = [0; 1];
    let read = async {
        while line.len() < 160 {
            match stream.read(&mut byte).await {
                Ok(1) if byte[0] == b'\n' => return Some(()),
                Ok(1) => line.push(byte[0]),
                _ => return None,
            }
        }
        None
    };
    tokio::time::timeout(Duration::from_secs(2), read)
        .await
        .ok()
        .flatten()?;
    String::from_utf8(line).ok()
}

/// Serve one control connection. Unix sockets are owner-only, so they need
/// no token; the Windows TCP port requires `token`.
async fn serve_control<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    shutdown: CancellationToken,
    hub: NotifierHub,
    token: Option<String>,
) {
    if stream.write_all(HANDSHAKE).await.is_err() {
        return;
    }
    let Some(command) = read_command(&mut stream).await else {
        return;
    };
    let (verb, given) = command
        .split_once(' ')
        .map_or((command.as_str(), None), |(verb, rest)| (verb, Some(rest)));
    if token.is_some() && given != token.as_deref() {
        return;
    }
    if verb == STOP_COMMAND {
        let _ = stream.write_all(b"STOPPING\n").await;
        shutdown.cancel();
    } else if verb == NOTIFY_COMMAND {
        let mut notifications = hub.subscribe();
        if stream.write_all(b"NOTIFYING\n").await.is_err() {
            return;
        }
        let mut probe = [0; 1];
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                closed = stream.read(&mut probe) => {
                    if !matches!(closed, Ok(length) if length > 0) { break; }
                }
                received = notifications.recv() => match received {
                    Ok(line) => {
                        if stream.write_all(format!("{line}\n").as_bytes()).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            }
        }
    }
}

#[cfg(unix)]
fn socket_path() -> std::path::PathBuf {
    let configured = config::config_dir().join("gateway.sock");
    if configured.to_string_lossy().len() < 100 {
        return configured;
    }

    // macOS and BSD Unix-domain sockets have a short sun_path limit. Keep a
    // fallback in /tmp for unusually long home/config paths; the socket itself
    // is still owner-only and the filename is unique to the current uid.
    let uid = unsafe { libc::geteuid() };
    std::path::PathBuf::from(format!("/tmp/luma-gateway-{uid}.sock"))
}

#[cfg(unix)]
pub async fn is_running() -> bool {
    use tokio::{io::AsyncReadExt, net::UnixStream};

    let Ok(mut stream) = UnixStream::connect(socket_path()).await else {
        return false;
    };
    let mut response = vec![0; HANDSHAKE.len()];
    tokio::time::timeout(Duration::from_secs(1), stream.read_exact(&mut response))
        .await
        .is_ok_and(|result| result.is_ok())
        && response == HANDSHAKE
}

#[cfg(unix)]
async fn send_stop_request() -> Result<()> {
    use tokio::net::UnixStream;
    let mut stream = UnixStream::connect(socket_path())
        .await
        .context("connecting to the Luma gateway control socket")?;
    stream
        .write_all(format!("{STOP_COMMAND}\n").as_bytes())
        .await?;
    stream.flush().await?;
    let mut handshake = vec![0; HANDSHAKE.len()];
    tokio::time::timeout(Duration::from_secs(2), stream.read_exact(&mut handshake))
        .await
        .context("timed out waiting for gateway control handshake")??;
    if handshake != HANDSHAKE {
        bail!("invalid response from Luma gateway control socket");
    }
    let mut response = [0; 9];
    tokio::time::timeout(Duration::from_secs(2), stream.read_exact(&mut response))
        .await
        .context("timed out waiting for gateway shutdown acknowledgement")??;
    if &response != b"STOPPING\n" {
        bail!("gateway did not acknowledge shutdown");
    }
    Ok(())
}

#[cfg(unix)]
async fn run_unix() -> Result<()> {
    use std::{
        fs,
        os::{fd::AsRawFd, unix::fs::PermissionsExt},
    };
    use tokio::{
        net::UnixListener,
        signal::unix::{SignalKind, signal},
    };

    let directory = config::config_dir();
    fs::create_dir_all(&directory)?;
    let lock_path = directory.join("gateway.lock");
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&lock_path)?;
    fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o600))?;
    // The advisory lock is released by the OS if the gateway crashes. The
    // lock file itself can safely remain between launches.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        bail!("Luma gateway is already running");
    }
    // Holding the lock makes this the gateway; record it before the socket
    // answers so no client compares against a previous gateway's record.
    record_identity();

    let socket = socket_path();
    if socket.exists() {
        fs::remove_file(&socket).context("removing stale gateway socket")?;
    }
    let (shutdown, supervisor, hub) = start_supervisor().await?;
    let listener = UnixListener::bind(&socket).context("binding the local gateway socket")?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    tracing::info!(socket = %socket.display(), "Luma gateway ready");
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    // A hangup comes from a closed terminal, not from the user: the gateway
    // outlives its clients, so it is ignored rather than ending queued work.
    let mut hangup = signal(SignalKind::hangup())?;
    loop {
        tokio::select! {
            _ = shutdown.cancelled() => break,
            _ = terminate.recv() => break,
            _ = interrupt.recv() => break,
            _ = hangup.recv() => tracing::info!("gateway ignored a hangup signal"),
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _)) => {
                        tokio::spawn(serve_control(stream, shutdown.clone(), hub.clone(), None));
                    }
                    Err(error) => tracing::warn!(%error, "gateway health-check connection failed"),
                }
            }
        }
    }

    shutdown.cancel();
    if let Err(error) = supervisor.await {
        tracing::warn!(%error, "gateway supervisor task did not shut down cleanly");
    }
    drop(listener);
    let _ = fs::remove_file(socket);
    // Keep the lock handle alive until after the socket is removed.
    drop(lock);
    Ok(())
}

#[cfg(not(unix))]
const GATEWAY_PORT: u16 = 39_271;

#[cfg(not(unix))]
fn tcp_control_token() -> Result<String> {
    use std::io::Write;
    let directory = config::config_dir();
    std::fs::create_dir_all(&directory)?;
    let path = directory.join("gateway.token");
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut file) => {
            let token = uuid::Uuid::new_v4().to_string();
            file.write_all(token.as_bytes())?;
            file.sync_all()?;
            Ok(token)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let token = std::fs::read_to_string(path)?.trim().to_owned();
            if token.len() != 36
                || !token
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
            {
                bail!(
                    "invalid Luma gateway control token; remove gateway.token and restart the gateway"
                )
            }
            Ok(token)
        }
        Err(error) => Err(error.into()),
    }
}

#[cfg(not(unix))]
pub async fn is_running() -> bool {
    use tokio::{io::AsyncReadExt, net::TcpStream};
    let Ok(mut stream) = TcpStream::connect(("127.0.0.1", GATEWAY_PORT)).await else {
        return false;
    };
    let mut response = vec![0; HANDSHAKE.len()];
    tokio::time::timeout(Duration::from_secs(1), stream.read_exact(&mut response))
        .await
        .is_ok_and(|result| result.is_ok())
        && response == HANDSHAKE
}

#[cfg(not(unix))]
async fn send_stop_request() -> Result<()> {
    use tokio::net::TcpStream;
    let token = tcp_control_token()?;
    let mut stream = TcpStream::connect(("127.0.0.1", GATEWAY_PORT))
        .await
        .context("connecting to the Luma gateway control port")?;
    stream
        .write_all(format!("{STOP_COMMAND} {token}\n").as_bytes())
        .await?;
    stream.flush().await?;
    let mut handshake = vec![0; HANDSHAKE.len()];
    tokio::time::timeout(Duration::from_secs(2), stream.read_exact(&mut handshake))
        .await
        .context("timed out waiting for gateway control handshake")??;
    if handshake != HANDSHAKE {
        bail!("invalid response from Luma gateway control port");
    }
    let mut response = [0; 9];
    tokio::time::timeout(Duration::from_secs(2), stream.read_exact(&mut response))
        .await
        .context("timed out waiting for gateway shutdown acknowledgement")??;
    if &response != b"STOPPING\n" {
        bail!("gateway did not acknowledge shutdown");
    }
    Ok(())
}

#[cfg(not(unix))]
async fn run_tcp() -> Result<()> {
    use tokio::{net::TcpListener, signal};
    let token = tcp_control_token()?;
    let listener = TcpListener::bind(("127.0.0.1", GATEWAY_PORT))
        .await
        .context("binding the local gateway port")?;
    record_identity();
    // Claim the singleton endpoint before starting the supervisor. Otherwise
    // two simultaneous launches can both begin consuming queued tasks before
    // one of them loses the bind race.
    let (shutdown, supervisor, hub) = start_supervisor().await?;
    tracing::info!(port = GATEWAY_PORT, "Luma gateway ready");
    loop {
        tokio::select! {
            _ = shutdown.cancelled() => break,
            _ = signal::ctrl_c() => break,
            accepted = listener.accept() => {
                if let Ok((stream, _)) = accepted {
                    tokio::spawn(serve_control(stream, shutdown.clone(), hub.clone(), Some(token.clone())));
                }
            }
        }
    }
    shutdown.cancel();
    let _ = supervisor.await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notifications::{NewNotification, NotificationSettings, Priority};
    use crate::runtime::{AgentConfiguration, AgentKind};
    use std::cell::RefCell;

    fn store_with_pending(count: usize) -> RuntimeStore {
        let store = RuntimeStore::open_in_memory_for_tests();
        let agent = store
            .create_agent(
                "Ada",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        for _ in 0..count {
            store
                .record_notification(NewNotification {
                    agent_id: Some(&agent.id),
                    task_id: None,
                    kind: "message",
                    priority: Priority::Normal,
                    title: "Ada",
                    body: "Done",
                    dedup_key: None,
                })
                .unwrap();
        }
        store
    }

    #[test]
    fn a_subscribed_desktop_gets_each_notification_once() {
        let store = store_with_pending(2);
        let desktop = RefCell::new(0);
        let system = RefCell::new(0);
        let delivered = deliver_pending(
            &store,
            true,
            |_| *desktop.borrow_mut() += 1,
            |_| *system.borrow_mut() += 1,
        )
        .unwrap();
        assert_eq!((delivered, *desktop.borrow(), *system.borrow()), (2, 2, 0));
        // Already claimed: a second pass delivers nothing.
        assert_eq!(
            deliver_pending(&store, true, |_| panic!("again"), |_| panic!("again")).unwrap(),
            0
        );
    }

    #[test]
    fn without_a_desktop_the_system_fallback_shows_them_unless_disabled() {
        let store = store_with_pending(1);
        let system = RefCell::new(0);
        deliver_pending(
            &store,
            false,
            |_| panic!("no desktop"),
            |_| *system.borrow_mut() += 1,
        )
        .unwrap();
        assert_eq!(*system.borrow(), 1);

        let store = store_with_pending(1);
        store
            .save_notification_settings(NotificationSettings {
                system_fallback: false,
                ..NotificationSettings::default()
            })
            .unwrap();
        deliver_pending(
            &store,
            false,
            |_| panic!("no desktop"),
            |_| panic!("disabled"),
        )
        .unwrap();
        // It waits for a desktop app instead.
        let desktop = RefCell::new(0);
        deliver_pending(
            &store,
            true,
            |_| *desktop.borrow_mut() += 1,
            |_| panic!("desktop is here"),
        )
        .unwrap();
        assert_eq!(*desktop.borrow(), 1);
    }

    #[tokio::test]
    async fn notify_subscribers_receive_json_lines_and_stop_needs_the_token() {
        let (hub, _) = broadcast::channel(8);
        let shutdown = CancellationToken::new();
        let (client, server) = tokio::io::duplex(1024);
        let serving = tokio::spawn(serve_control(server, shutdown.clone(), hub.clone(), None));
        let (mut reader, mut writer) = tokio::io::split(client);
        let mut handshake = vec![0; HANDSHAKE.len()];
        reader.read_exact(&mut handshake).await.unwrap();
        assert_eq!(handshake, HANDSHAKE);
        writer
            .write_all(format!("{NOTIFY_COMMAND}\n").as_bytes())
            .await
            .unwrap();
        let mut ready = [0; 10];
        reader.read_exact(&mut ready).await.unwrap();
        assert_eq!(&ready, b"NOTIFYING\n");
        while hub.receiver_count() == 0 {
            tokio::task::yield_now().await;
        }
        hub.send("{\"id\":\"n1\"}".into()).unwrap();
        let mut line = vec![0; 12];
        reader.read_exact(&mut line).await.unwrap();
        assert_eq!(line, b"{\"id\":\"n1\"}\n");
        drop(writer);
        drop(reader);
        serving.await.unwrap();

        // With a token required, a stop without it is ignored.
        let (client, server) = tokio::io::duplex(1024);
        let serving = tokio::spawn(serve_control(
            server,
            shutdown.clone(),
            hub.clone(),
            Some("secret".into()),
        ));
        let (mut reader, mut writer) = tokio::io::split(client);
        reader.read_exact(&mut handshake).await.unwrap();
        writer
            .write_all(format!("{STOP_COMMAND} wrong\n").as_bytes())
            .await
            .unwrap();
        serving.await.unwrap();
        assert!(!shutdown.is_cancelled());
        let (client, server) = tokio::io::duplex(1024);
        let serving = tokio::spawn(serve_control(
            server,
            shutdown.clone(),
            hub,
            Some("secret".into()),
        ));
        let (mut reader, mut writer) = tokio::io::split(client);
        reader.read_exact(&mut handshake).await.unwrap();
        writer
            .write_all(format!("{STOP_COMMAND} secret\n").as_bytes())
            .await
            .unwrap();
        serving.await.unwrap();
        assert!(shutdown.is_cancelled());
    }
}
