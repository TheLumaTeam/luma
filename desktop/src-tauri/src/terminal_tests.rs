use super::*;
use std::sync::mpsc::{Receiver, channel};
use std::time::Duration;

fn sink() -> (Sink, Receiver<(String, Value)>) {
    let (sender, received) = channel();
    let sender = Mutex::new(sender);
    let sink: Sink = Arc::new(move |event: &str, payload: Value| {
        let _ = sender.lock().unwrap().send((event.to_owned(), payload));
    });
    (sink, received)
}

fn sh(script: &str) -> Shell {
    Shell {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), script.into()],
    }
}

/// Collects output until the exit event, which it returns.
fn until_exit(received: &Receiver<(String, Value)>, id: &str) -> (String, Value) {
    let mut output = String::new();
    loop {
        let (event, payload) = received
            .recv_timeout(Duration::from_secs(10))
            .expect("terminal event");
        if payload["id"] != id {
            continue;
        }
        match event.as_str() {
            "luma:terminal-data" => output.push_str(payload["data"].as_str().unwrap()),
            "luma:terminal-exit" => return (output, payload),
            other => panic!("unexpected event {other}"),
        }
    }
}

#[test]
fn size_is_clamped() {
    assert_eq!(clamp_size(None, None), (100, 28));
    assert_eq!(clamp_size(Some(5.0), Some(1.0)), (20, 5));
    assert_eq!(clamp_size(Some(1000.0), Some(1000.0)), (400, 160));
    assert_eq!(clamp_size(Some(120.9), Some(40.2)), (120, 40));
    assert_eq!(clamp_size(Some(f64::NAN), Some(f64::INFINITY)), (100, 28));
}

#[test]
fn input_over_16384_is_refused() {
    let (sink, received) = sink();
    let terminals = Terminals::new(sink);
    let workspace = tempfile::tempdir().unwrap();
    let id = terminals
        .start_shell(&sh("cat >/dev/null"), workspace.path(), (100, 28))
        .unwrap();
    assert_eq!(
        terminals.write(&id, &"x".repeat(16_385)).unwrap_err(),
        "Terminal input is too large."
    );
    terminals.write(&id, &"x".repeat(16_384)).unwrap();
    assert_eq!(
        terminals.write("missing", "x").unwrap_err(),
        "Terminal session is no longer available."
    );
    terminals.close(&id);
    drop(received);
}

#[test]
fn utf8_split_between_reads_is_preserved() {
    let text = "aé€🙂z";
    let bytes = text.as_bytes();
    for split in 0..=bytes.len() {
        for second in split..=bytes.len() {
            let mut decoder = Utf8Decoder::default();
            let mut decoded = decoder.push(&bytes[..split]);
            decoded.push_str(&decoder.push(&bytes[split..second]));
            decoded.push_str(&decoder.push(&bytes[second..]));
            assert_eq!(decoded, text, "split at {split} and {second}");
        }
    }
    let mut decoder = Utf8Decoder::default();
    assert_eq!(decoder.push(b"a\xffb"), "a\u{fffd}b");
}

#[test]
fn shell_runs_in_workspace_with_env() {
    let (sink, received) = sink();
    let terminals = Terminals::new(sink);
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path().canonicalize().unwrap();
    let id = terminals
        .start_shell(
            &sh("printf '%s|%s|%s' \"$(pwd -P)\" \"$TERM\" \"$LUMA_WORKSPACE\""),
            &root,
            (100, 28),
        )
        .unwrap();
    let (output, _) = until_exit(&received, &id);
    let root = root.to_str().unwrap();
    assert!(
        output.contains(&format!("{root}|xterm-256color|{root}")),
        "{output:?}"
    );
}

#[test]
fn exit_removes_the_session() {
    let (sink, received) = sink();
    let terminals = Terminals::new(sink);
    let workspace = tempfile::tempdir().unwrap();
    let id = terminals
        .start_shell(&sh("exit 3"), workspace.path(), (100, 28))
        .unwrap();
    let (_, exit) = until_exit(&received, &id);
    assert_eq!(exit["code"], 3);
    assert_eq!(exit["signal"], Value::Null);
    assert_eq!(terminals.count(), 0);
}

#[test]
fn close_all_ends_children() {
    let (sink, received) = sink();
    let terminals = Terminals::new(sink);
    let workspace = tempfile::tempdir().unwrap();
    let first = terminals
        .start_shell(&sh("sleep 30"), workspace.path(), (100, 28))
        .unwrap();
    let second = terminals
        .start_shell(&sh("sleep 30"), workspace.path(), (100, 28))
        .unwrap();
    assert_eq!(terminals.count(), 2);
    terminals.close_all();
    assert_eq!(terminals.count(), 0);
    // Exits may arrive in either order.
    let mut exited = std::collections::HashSet::new();
    while exited.len() < 2 {
        let (event, payload) = received
            .recv_timeout(Duration::from_secs(10))
            .expect("terminal exit");
        if event == "luma:terminal-exit" {
            exited.insert(payload["id"].as_str().unwrap().to_owned());
        }
    }
    assert_eq!(exited, [first, second].into_iter().collect());
}

#[test]
fn login_path_merge_keeps_order_without_duplicates() {
    assert_eq!(merge_paths("/a:/b::/c", "/b:/d:/a"), "/a:/b:/c:/d");
    assert_eq!(merge_paths("", "/x"), "/x");
}

#[test]
fn login_path_ignores_failure_and_output_over_64_kib() {
    let directory = tempfile::tempdir().unwrap();
    let script = |name: &str, body: &str| {
        use std::os::unix::fs::PermissionsExt;
        let path = directory.path().join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    };
    let timeout = Duration::from_secs(5);
    let good = script("good", "echo 'motd'; echo '/opt/bin:/usr/bin'");
    assert_eq!(
        login_path(&good, timeout).as_deref(),
        Some("/opt/bin:/usr/bin")
    );
    let failing = script("failing", "echo '/opt/bin:/usr/bin'; exit 1");
    assert_eq!(login_path(&failing, timeout), None);
    let no_path = script("no-path", "echo 'not a path'");
    assert_eq!(login_path(&no_path, timeout), None);
    let huge = script(
        "huge",
        "head -c 70000 /dev/zero | tr '\\0' 'a'; echo; echo '/opt/bin:/usr/bin'",
    );
    assert_eq!(login_path(&huge, timeout), None);
    let slow = script("slow", "sleep 5; echo '/opt/bin:/usr/bin'");
    assert_eq!(login_path(&slow, Duration::from_millis(300)), None);
}
