use super::*;
use std::process::Command;
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const READY: &str = r#"printf '{"type":"ready","data":{"version":4}}\n'"#;
/// Answers every request except the runtime subscription with `$REPLY_TYPE`.
const ECHO: &str = r#"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
  case "$line" in *runtime_subscribe*) continue ;; esac
  printf '{"type":"%s","data":{"request_id":"%s","message":"nope"}}\n' "$REPLY_TYPE" "$id"
done"#;

struct Harness {
    core: Core,
    events: Receiver<Value>,
    spawned: Arc<Mutex<u32>>,
}

fn harness(script: String, reply: &'static str) -> Harness {
    let spawned = Arc::new(Mutex::new(0));
    let counter = spawned.clone();
    let (tx, events) = channel();
    let tx = Mutex::new(tx);
    let mut config = Config::new(move || {
        *counter.lock().unwrap() += 1;
        let mut command = Command::new("sh");
        command.arg("-c").arg(&script).env("REPLY_TYPE", reply);
        command
    });
    config.handshake = Duration::from_secs(5);
    config.respawn_unit = Duration::from_millis(10);
    config.request_timeout = Some(Duration::from_millis(600));
    let core = Core::new(config, move |event: &Value| {
        let _ = tx.lock().unwrap().send(event.clone());
    });
    Harness {
        core,
        events,
        spawned,
    }
}

impl Harness {
    fn next(&self) -> Value {
        self.events
            .recv_timeout(Duration::from_secs(10))
            .expect("an event")
    }
    fn spawns(&self) -> u32 {
        *self.spawned.lock().unwrap()
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.core.stop();
    }
}

fn echo(reply: &'static str) -> Harness {
    let h = harness(format!("{READY}\n{ECHO}"), reply);
    h.core.start();
    h
}

fn agents() -> Value {
    serde_json::json!({"type": "agents_list", "data": {"request_id": "chosen-by-ui"}})
}

#[test]
fn ready_with_wrong_version_fails() {
    let h = harness(
        r#"printf '{"type":"ready","data":{"version":5}}\n'; sleep 5"#.into(),
        "x",
    );
    h.core.start();
    let error = h.next();
    assert_eq!(error["type"], "error");
    assert_eq!(error["data"]["category"], "initialization_failed");
    assert!(
        error["data"]["message"]
            .as_str()
            .unwrap()
            .contains("protocol mismatch")
    );
    assert!(!h.core.connected());
}

#[test]
fn protocol_version_matches_shared_and_core() {
    for (file, prefix) in [
        (
            "../../shared/protocol.ts",
            "export const PROTOCOL_VERSION = ",
        ),
        (
            "../../src/protocol.rs",
            "pub const PROTOCOL_VERSION: u32 = ",
        ),
    ] {
        let text = std::fs::read_to_string(file).unwrap();
        let rest = text
            .split(prefix)
            .nth(1)
            .unwrap_or_else(|| panic!("{file}"));
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        assert_eq!(digits.parse::<u64>().unwrap(), PROTOCOL_VERSION, "{file}");
    }
    assert_eq!(PROTOCOL_VERSION, 4);
}

#[test]
fn reply_is_matched_by_request_id() {
    let h = echo("agents");
    let reply = h.core.request(agents()).unwrap();
    assert_eq!(reply["type"], "agents");
    assert_ne!(reply["data"]["request_id"], "chosen-by-ui");
}

#[test]
fn error_reply_rejects_with_its_message() {
    assert_eq!(echo("error").core.request(agents()).unwrap_err(), "nope");
}

#[test]
fn unexpected_reply_type_rejects() {
    assert_eq!(
        echo("tasks").core.request(agents()).unwrap_err(),
        "Unexpected response to request: tasks."
    );
}

#[test]
fn request_times_out() {
    let h = harness(format!("{READY}\nsleep 5"), "x");
    h.core.start();
    assert_eq!(
        h.core.request(agents()).unwrap_err(),
        "Luma request timed out: agents"
    );
}

#[test]
fn every_request_type_is_listed_and_others_are_refused() {
    let listed = "history_list get_commands run_command agents_list agent_create agent_update \
        agent_set_status agent_delete tasks_list task_create task_cancel task_steer \
        task_answer_question task_retry task_rename task_delete task_actions_list \
        task_actions_reconcile events_since usage_summary runtime_subscribe browser_view \
        browser_take_control browser_release browser_clear groups_list group_create group_delete \
        group_post group_transcript agent_presence_list plugins_list plugin_install \
        plugin_set_enabled plugin_uninstall mcp_list mcp_catalog mcp_catalog_install \
        mcp_add_stdio mcp_add_http mcp_set_enabled mcp_update mcp_remove approvals_list \
        approval_resolve memory_list memory_add memory_delete schedules_list check_in_set \
        schedule_create schedule_set_enabled schedule_delete event_triggers_list \
        event_trigger_create event_trigger_set_enabled event_trigger_delete get_providers \
        get_models get_setup_config save_setup_config set_model set_session_model \
        notifications_list notifications_mark_read notification_settings_get \
        notification_settings_save gateway_autostart event_sources_list event_source_create \
        event_source_set_enabled event_source_delete proposals_list proposal_resolve \
        voice_config voice_save_config voice_devices voice_catalog voice_transcribe \
        voice_synthesize voice_session_start voice_session_stop voice_downloads \
        voice_download_start";
    for name in listed.split_whitespace() {
        assert!(crate::allowlist::reply_for(name).is_some(), "{name}");
    }
    let secs = |name| crate::allowlist::reply_for(name).unwrap().1.as_secs();
    assert_eq!(
        [
            "agents_list",
            "browser_take_control",
            "browser_release",
            "browser_clear",
            "mcp_catalog",
            "get_models",
            "set_model",
            "set_session_model"
        ]
        .map(secs),
        [10, 60, 30, 30, 25, 60, 60, 60]
    );
    let h = echo("agents");
    for name in ["shutdown", "test_provider", "prompt"] {
        assert_eq!(
            h.core
                .request(serde_json::json!({"type": name, "data": {}}))
                .unwrap_err(),
            "Unsupported Luma request."
        );
    }
    for name in ["shutdown", "agents_list"] {
        assert_eq!(
            h.core.send(serde_json::json!({"type": name})).unwrap_err(),
            "Unsupported Luma request."
        );
    }
}

#[test]
fn invalid_json_line_fails_the_core() {
    let h = harness(format!("{READY}\necho not-json; sleep 5"), "x");
    h.core.start();
    assert_eq!(h.next()["type"], "ready");
    let message = h.next()["data"]["message"].as_str().unwrap().to_owned();
    assert!(
        message.contains("Invalid message from Luma core"),
        "{message}"
    );
}

#[test]
fn blank_lines_split_and_multi_megabyte_messages_arrive_whole() {
    let script = format!(
        r#"{READY}
printf '\n  \n'
for piece in '{{"type"' ':"agent"' ',"data":' '{{"n":1}}' '}}'; do printf '%s' "$piece"; sleep 0.01; done; printf '\n'
printf '{{"type":"agent","data":{{"pad":"'; head -c 5242880 /dev/zero | tr '\0' a; printf '"}}}}\n'
sleep 5"#
    );
    let h = harness(script, "x");
    h.core.start();
    assert_eq!(h.next()["type"], "ready");
    assert_eq!(h.next()["data"]["n"], 1);
    assert_eq!(h.next()["data"]["pad"].as_str().unwrap().len(), 5_242_880);
}

#[test]
fn exit_rejects_pending_and_respawns_at_most_three_times() {
    let h = harness(format!("{READY}\nread -r a; read -r b; exit 3"), "x");
    h.core.start();
    let error = h.core.request(agents()).unwrap_err();
    assert!(error.contains("code=3"), "{error}");
    // Later runs never receive two lines, so end them from outside.
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.spawns() < 4 && Instant::now() < deadline {
        let _ = h.core.send(serde_json::json!({"type": "cancel"}));
        std::thread::sleep(Duration::from_millis(15));
    }
    for _ in 0..20 {
        let _ = h.core.send(serde_json::json!({"type": "cancel"}));
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(h.spawns(), 4, "one start and three respawns");
}

#[test]
fn requested_stop_does_not_respawn() {
    let h = echo("agents");
    h.core.request(agents()).unwrap();
    h.core.stop();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(h.spawns(), 1);
    assert!(!h.core.connected());
}

#[test]
fn events_from_a_replaced_process_are_ignored() {
    let h = harness(
        format!(
            r#"{READY}
trap '' TERM
sleep 0.3; printf '{{"type":"agent","data":{{"pid":%s}}}}\n' $$; sleep 5"#
        ),
        "x",
    );
    h.core.start();
    assert_eq!(h.next()["type"], "ready");
    h.core.restart_and_wait().unwrap();
    assert_eq!(h.next()["type"], "ready");
    assert_eq!(h.next()["type"], "agent");
    assert!(h.events.recv_timeout(Duration::from_millis(600)).is_err());
}
