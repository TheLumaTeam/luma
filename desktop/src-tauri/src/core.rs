//! Runs `luma-core desktop-server` and speaks its JSON lines protocol.

use crate::allowlist::{SEND_ONLY, reply_for};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

/// Must match `shared/protocol.ts` and `src/protocol.rs`; a test checks both.
pub const PROTOCOL_VERSION: u64 = 4;

const MAX_RESPAWNS: u32 = 3;
const NOT_READY: &str = "Luma core is not ready. Wait for it to finish starting, then retry.";
const UNSUPPORTED: &str = "Unsupported Luma request.";

pub struct Config {
    command: Box<dyn Fn() -> Command + Send + Sync>,
    pub handshake: Duration,
    /// Crashes are forgiven only after Core has stayed up this long.
    pub stable_after: Duration,
    pub respawn_unit: Duration,
    /// Replaces every request timeout. Tests only.
    pub request_timeout: Option<Duration>,
}

impl Config {
    pub fn new(command: impl Fn() -> Command + Send + Sync + 'static) -> Self {
        Config {
            command: Box::new(command),
            handshake: Duration::from_secs(15),
            stable_after: Duration::from_secs(30),
            respawn_unit: Duration::from_secs(1),
            request_timeout: None,
        }
    }
}

/// Whether one start attempt reached `ready`.
#[derive(Default)]
struct Startup {
    result: Mutex<Option<Result<(), String>>>,
    settled: Condvar,
}

impl Startup {
    fn settle(&self, result: Result<(), String>) {
        let mut slot = self.result.lock().unwrap();
        if slot.is_none() {
            *slot = Some(result);
            self.settled.notify_all();
        }
    }

    fn wait(&self) -> Result<(), String> {
        let mut slot = self.result.lock().unwrap();
        while slot.is_none() {
            slot = self.settled.wait(slot).unwrap();
        }
        slot.clone().unwrap()
    }
}

type Reply = Sender<Result<Value, String>>;

#[derive(Default)]
struct State {
    /// Identifies the current process; older threads check it and give up.
    generation: u64,
    /// Cancels a scheduled respawn when it changes.
    respawn_token: u64,
    respawns: u32,
    stopped: bool,
    ready: bool,
    child: Option<Child>,
    stdin: Option<Sender<String>>,
    startup: Arc<Startup>,
    pending: HashMap<String, (&'static str, Reply)>,
}

struct Inner {
    config: Config,
    sink: Box<dyn Fn(&Value) + Send + Sync>,
    state: Mutex<State>,
}

#[derive(Clone)]
pub struct Core(Arc<Inner>);

impl Core {
    pub fn new(config: Config, sink: impl Fn(&Value) + Send + Sync + 'static) -> Self {
        let state = State {
            stopped: true,
            ..State::default()
        };
        state.startup.settle(Err(NOT_READY.into()));
        Core(Arc::new(Inner {
            config,
            sink: Box::new(sink),
            state: Mutex::new(state),
        }))
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap()
    }

    pub fn connected(&self) -> bool {
        self.state().ready
    }

    pub fn start(&self) {
        let mut state = self.state();
        if state.child.is_some() {
            return;
        }
        state.stopped = false;
        state.ready = false;
        state.generation += 1;
        state.startup = Arc::default();
        let generation = state.generation;

        let spawned = (self.0.config.command)()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(error) => {
                drop(state);
                self.fail(generation, format!("Luma error: {error}"));
                return;
            }
        };
        let mut stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        // A writer thread, so a full pipe never blocks while the state is locked.
        let (lines, queued) = channel::<String>();
        state.stdin = Some(lines);
        state.child = Some(child);
        drop(state);

        let core = self.clone();
        thread::spawn(move || {
            for line in queued {
                if let Err(error) = stdin
                    .write_all(line.as_bytes())
                    .and_then(|()| stdin.flush())
                {
                    core.fail(generation, format!("Luma error: {error}"));
                    break;
                }
            }
        });
        let core = self.clone();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                match reader.read_until(b'\n', &mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) if line.iter().all(u8::is_ascii_whitespace) => {}
                    Ok(_) => {
                        if !core.receive(generation, &line) {
                            return;
                        }
                    }
                }
            }
            core.exited(generation);
        });
        let core = self.clone();
        thread::spawn(move || {
            thread::sleep(core.0.config.handshake);
            let waiting = {
                let state = core.state();
                state.generation == generation && !state.ready
            };
            if waiting {
                core.fail(
                    generation,
                    "Luma error: Luma core did not complete its startup handshake.".into(),
                );
            }
        });
    }

    /// Reports how the process ended once its output closes.
    fn exited(&self, generation: u64) {
        for _ in 0..100 {
            let status = {
                let mut state = self.state();
                if state.generation != generation {
                    return;
                }
                state
                    .child
                    .as_mut()
                    .and_then(|c| c.try_wait().ok().flatten())
            };
            if let Some(status) = status {
                let code = status
                    .code()
                    .map_or_else(|| "none".to_owned(), |code| code.to_string());
                self.fail(
                    generation,
                    format!("Luma exited with code={code} ({status})"),
                );
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        self.fail(
            generation,
            "Luma error: Luma core closed its output.".into(),
        );
    }

    /// Handles one line. Returns false once this process should be abandoned.
    fn receive(&self, generation: u64, line: &[u8]) -> bool {
        let event = serde_json::from_slice::<Value>(line)
            .map_err(|error| error.to_string())
            .and_then(|event| {
                if event["type"].is_string() && event["data"].is_object() {
                    Ok(event)
                } else {
                    Err("Core sent a message without a valid protocol envelope.".into())
                }
            });
        let event = match event {
            Ok(event) => event,
            Err(error) => {
                self.fail(
                    generation,
                    format!("Luma error: Invalid message from Luma core: {error}"),
                );
                return false;
            }
        };

        let mut state = self.state();
        if state.generation != generation {
            return false;
        }
        if event["type"] == "ready" {
            let version = event["data"]["version"].as_u64();
            if version != Some(PROTOCOL_VERSION) {
                drop(state);
                let found = event["data"]["version"].to_string();
                self.fail(generation, format!(
                    "Luma error: Core protocol mismatch: client supports v{PROTOCOL_VERSION}, core uses v{found}. Update Luma's core and clients together."
                ));
                return false;
            }
            state.ready = true;
            let startup = state.startup.clone();
            drop(state);
            (self.0.sink)(&event);
            startup.settle(Ok(()));
            let core = self.clone();
            thread::spawn(move || {
                thread::sleep(core.0.config.stable_after);
                let mut state = core.state();
                if state.generation == generation && state.ready {
                    state.respawns = 0;
                }
            });
            let core = self.clone();
            thread::spawn(move || {
                let subscribe = json!({"type": "runtime_subscribe", "data": {}});
                if let Err(error) = core.request(subscribe) {
                    eprintln!("[luma] could not subscribe to runtime events: {error}");
                }
            });
            return true;
        }

        let waiting = event["data"]["request_id"]
            .as_str()
            .and_then(|id| state.pending.remove(id));
        drop(state);
        match waiting {
            Some((expected, reply)) => {
                let result = if event["type"] == "error" {
                    Err(event["data"]["message"]
                        .as_str()
                        .unwrap_or("Luma request failed.")
                        .to_owned())
                } else if event["type"] != expected {
                    let found = event["type"].as_str().unwrap_or_default();
                    Err(format!("Unexpected response to request: {found}."))
                } else {
                    Ok(event)
                };
                let _ = reply.send(result);
            }
            None => (self.0.sink)(&event),
        }
        true
    }

    fn fail(&self, generation: u64, message: String) {
        let mut state = self.state();
        if state.generation != generation || state.stopped {
            return;
        }
        eprintln!("[luma] Process failure: {message}");
        // Retires this process, so a failure is only handled once.
        state.generation += 1;
        let child = Self::abandon(&mut state, &message, &message);
        let respawn = (state.respawns < MAX_RESPAWNS).then(|| {
            state.respawns += 1;
            (state.respawns, state.respawn_token)
        });
        drop(state);
        reap(child);
        (self.0.sink)(&json!({
            "type": "error",
            "data": {"message": message, "request_id": null, "category": "initialization_failed"},
        }));
        if let Some((attempt, token)) = respawn {
            let core = self.clone();
            thread::spawn(move || {
                thread::sleep(core.0.config.respawn_unit * attempt);
                let wanted = {
                    let state = core.state();
                    !state.stopped && state.respawn_token == token
                };
                if wanted {
                    core.start();
                }
            });
        }
    }

    fn abandon(state: &mut State, startup: &str, pending: &str) -> Option<Child> {
        state.ready = false;
        state.stdin = None;
        state.startup.settle(Err(startup.to_owned()));
        for (_, (_, reply)) in state.pending.drain() {
            let _ = reply.send(Err(pending.to_owned()));
        }
        state.child.take()
    }

    pub fn stop(&self) {
        let mut state = self.state();
        state.stopped = true;
        state.respawn_token += 1;
        state.generation += 1;
        let child = Self::abandon(
            &mut state,
            "Luma core stopped before becoming ready.",
            "Luma desktop server stopped.",
        );
        drop(state);
        reap(child);
    }

    fn wait_ready(&self) -> Result<(), String> {
        let startup = self.state().startup.clone();
        startup.wait()
    }

    /// Reconnects after failures, with a fresh respawn allowance.
    pub fn retry(&self) -> Result<(), String> {
        {
            let mut state = self.state();
            if state.ready {
                return Ok(());
            }
            state.respawn_token += 1;
            state.respawns = 0;
        }
        self.start();
        self.wait_ready()
    }

    pub fn restart_and_wait(&self) -> Result<(), String> {
        self.stop();
        self.state().respawns = 0;
        self.start();
        self.wait_ready()
    }

    pub fn send(&self, message: Value) -> Result<(), String> {
        let kind = message["type"].as_str().unwrap_or_default();
        if !SEND_ONLY.contains(&kind) {
            return Err(UNSUPPORTED.into());
        }
        let state = self.state();
        match &state.stdin {
            Some(stdin) if state.ready => stdin
                .send(format!("{message}\n"))
                .map_err(|_| NOT_READY.to_owned()),
            _ => Err(NOT_READY.into()),
        }
    }

    /// Sends a request and blocks until its reply, error, or timeout.
    pub fn request(&self, mut message: Value) -> Result<Value, String> {
        let kind = message["type"].as_str().unwrap_or_default();
        let (expected, timeout) = reply_for(kind).ok_or(UNSUPPORTED)?;
        if !message["data"].is_object() {
            message["data"] = json!({});
        }
        self.wait_ready()?;
        let id = uuid::Uuid::new_v4().to_string();
        message["data"]["request_id"] = json!(id);
        let (reply, received) = channel();
        {
            let mut state = self.state();
            let stdin = match &state.stdin {
                Some(stdin) if state.ready => stdin.clone(),
                _ => return Err("Luma core stopped before the request could be sent.".into()),
            };
            state.pending.insert(id.clone(), (expected, reply));
            let _ = stdin.send(format!("{message}\n"));
        }
        let timeout = self.0.config.request_timeout.unwrap_or(timeout);
        received.recv_timeout(timeout).unwrap_or_else(|_| {
            self.state().pending.remove(&id);
            Err(format!("Luma request timed out: {expected}"))
        })
    }
}

fn reap(child: Option<Child>) {
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(all(test, unix))]
#[path = "core_tests.rs"]
mod tests;
