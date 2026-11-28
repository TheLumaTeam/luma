use serde::{Deserialize, Serialize};

fn reported_by_default() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data")]
pub enum AgentEvent {
    Status {
        state: AgentStatus,
    },

    TextDelta(String),

    Thinking,

    PlanGenerated(String),

    /// Proposed file contents, emitted before the corresponding approval request.
    ChangePreview {
        path: String,
        diff: String,
    },

    ToolStarted {
        name: String,
        input: String,
    },

    ToolFinished {
        name: String,
        duration_ms: u64,
        failed: bool,
        #[serde(default)]
        diff: Option<String>,
        /// What the tool returned, shortened for display. The model still sees the full text.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        /// Why the tool failed, in the tool's own words.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },

    ConfirmationRequired {
        name: String,
        input: String,
    },

    /// Ask the user for information before the agent continues its ReAct loop.
    /// A tool that may change files is waiting for the workspace lease.
    WorkspaceRequired,

    /// A message sent while the task was running has reached the agent.
    SteerApplied {
        steer_id: String,
    },

    QuestionRequired {
        question_id: String,
        prompt: String,
        #[serde(default)]
        choices: Vec<String>,
    },

    SystemMessage(String),

    Error(String),

    /// The active request was cancelled by the user.
    Cancelled,

    /// A spending limit stopped the run before its next model call.
    BudgetExceeded {
        reason: String,
    },

    Usage {
        prompt_tokens: u64,
        completion_tokens: u64,
        total_tokens: u64,
        /// Zero when `priced` is false, which means the cost is unknown.
        cost_usd: f64,
        #[serde(default)]
        priced: bool,
        #[serde(default)]
        cache_read_tokens: u64,
        #[serde(default)]
        cache_write_tokens: u64,
        #[serde(default)]
        provider: String,
        #[serde(default)]
        model: String,
        /// False when the provider sent no usage, so the counts are unknown.
        #[serde(default = "reported_by_default")]
        reported: bool,
    },

    ContextUsage {
        message_count: usize,
        character_count: usize,
        limit_chars: usize,
        compacted: bool,
    },

    Finished,

    /// Detailed tool progress with full output (for Ink retrieval)
    ToolProgress {
        name: String,
        output: String,
        progress_percent: Option<u8>,
    },

    /// Session metadata for UI header
    SessionInfo {
        workspace: String,
        model: String,
        provider: String,
        tool_count: usize,
        messages_count: usize,
    },

    /// Thinking content shown in expanded state
    ThinkingContent(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentStatus {
    Idle,
    Thinking,
    Doing,
    Talking,
    Waiting,
    Error,
}

/// Longest tool output sent to clients. Events are stored with every task, so a huge
/// build log must not be copied into each one; the agent keeps the full text.
const DISPLAY_OUTPUT_LIMIT: usize = 8_000;

const REDACTED: &str = "[REDACTED]";

/// Hides likely credentials in plain-text tool output. Display excerpts are
/// stored with each task, so this runs before they leave the agent. It is a
/// best-effort filter, not a guarantee.
fn redact_secrets(text: &str) -> String {
    // JSON is redacted by structure: editing it line by line would break it and
    // drop whatever shared a line with a secret.
    if let Ok(mut json) = serde_json::from_str::<serde_json::Value>(text.trim())
        && (json.is_object() || json.is_array())
    {
        redact_json(&mut json);
        let serialized = if text.trim().contains('\n') {
            serde_json::to_string_pretty(&json)
        } else {
            serde_json::to_string(&json)
        };
        return serialized.unwrap_or_else(|_| REDACTED.to_owned());
    }
    redact_plain_text(text)
}

/// Whether a field or variable name looks like it holds a credential. Counters
/// such as `max_tokens` don't match.
pub(crate) fn is_sensitive_key(name: &str) -> bool {
    let name = name.to_ascii_lowercase().replace(['-', '_'], "");
    [
        "password",
        "passwd",
        "secret",
        "apikey",
        "authorization",
        "cookie",
        "privatekey",
    ]
    .iter()
    .any(|needle| name.contains(needle))
        || name.ends_with("token")
}

/// Redacts sensitive fields, and credentials embedded in string values.
pub(crate) fn redact_json(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(object) => {
            for (key, item) in object.iter_mut() {
                if is_sensitive_key(key) {
                    *item = serde_json::Value::String(REDACTED.into());
                } else {
                    redact_json(item);
                }
            }
        }
        serde_json::Value::Array(items) => items.iter_mut().for_each(redact_json),
        serde_json::Value::String(text) => *text = redact_secrets(text),
        _ => {}
    }
}

fn redact_plain_text(text: &str) -> String {
    let mut in_private_key = false;
    let lines = text.split('\n').map(|line| {
        if line.contains("-----BEGIN") && line.contains("PRIVATE KEY") {
            in_private_key = !line.contains("-----END");
            return REDACTED.to_owned();
        }
        if in_private_key {
            in_private_key = !line.contains("-----END");
            return REDACTED.to_owned();
        }
        redact_line(line)
    });
    lines.collect::<Vec<_>>().join("\n")
}

fn redact_line(line: &str) -> String {
    // `NAME=value`, `name: value` and `"name": "value"` with a sensitive name.
    for (index, separator) in line.match_indices(['=', ':']) {
        let name = line[..index]
            .trim_end_matches(['"', '\'', ' '])
            .rsplit(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .next()
            .unwrap_or_default();
        if is_sensitive_key(name) && !line[index + 1..].trim().is_empty() {
            return format!("{}{separator} {REDACTED}", &line[..index]);
        }
    }
    let mut previous = "";
    line.split(' ')
        .map(|word| {
            let after_bearer = previous.eq_ignore_ascii_case("bearer") && !word.is_empty();
            previous = word;
            if after_bearer || looks_like_key(word) {
                return REDACTED.to_owned();
            }
            redact_url_credentials(word)
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn looks_like_key(word: &str) -> bool {
    let word = word.trim_matches(|c: char| !c.is_ascii_alphanumeric());
    word.len() >= 20
        && [
            "sk-",
            "ghp_",
            "gho_",
            "ghs_",
            "github_pat_",
            "AKIA",
            "xoxb-",
        ]
        .iter()
        .any(|prefix| word.starts_with(prefix))
}

fn redact_url_credentials(word: &str) -> String {
    let Some(start) = word.find("://").map(|index| index + 3) else {
        return word.to_owned();
    };
    let authority_end = word[start..]
        .find(['/', '?', '#'])
        .map_or(word.len(), |index| start + index);
    match word[start..authority_end].rfind('@') {
        Some(at) => format!("{}{REDACTED}{}", &word[..start], &word[start + at..]),
        None => word.to_owned(),
    }
}

/// Redacts and shortens tool output for display, cutting on a character boundary
/// and saying so.
pub fn display_excerpt(text: &str) -> String {
    // Redact the whole value first so a cut can't split a secret out of reach.
    let text = redact_secrets(text);
    if text.len() <= DISPLAY_OUTPUT_LIMIT {
        return text;
    }
    let mut end = DISPLAY_OUTPUT_LIMIT;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!(
        "{}\n… [{} more characters not shown]",
        &text[..end],
        text.len() - end
    )
}

#[cfg(test)]
mod tests {
    use super::AgentEvent;

    #[test]
    fn tool_finished_serializes_the_actual_patch_diff() {
        let event = AgentEvent::ToolFinished {
            name: "patch_file".into(),
            duration_ms: 8,
            failed: false,
            diff: Some("--- a/file.rs\n+++ b/file.rs\n-old\n+new".into()),
            output: None,
            error: None,
        };

        let value = serde_json::to_value(event).unwrap();
        assert_eq!(value["type"], "ToolFinished");
        assert_eq!(
            value["data"]["diff"],
            "--- a/file.rs\n+++ b/file.rs\n-old\n+new"
        );
    }

    /// The gateway reads worker events through a `Value`.
    #[test]
    fn tool_finished_survives_the_trip_from_worker_to_gateway() {
        let line = r#"{"type":"ToolFinished","data":{"name":"list_directory","duration_ms":3,"failed":false,"diff":null}}"#;
        let value: serde_json::Value = serde_json::from_str(line).unwrap();
        let event = serde_json::from_value::<AgentEvent>(value).unwrap();
        assert!(matches!(
            event,
            AgentEvent::ToolFinished { duration_ms: 3, .. }
        ));
    }

    #[test]
    fn tool_finished_carries_output_and_error_only_when_present() {
        let finished = AgentEvent::ToolFinished {
            name: "run_command".into(),
            duration_ms: 3,
            failed: false,
            diff: None,
            output: Some("exit code: 0 (success)".into()),
            error: None,
        };
        let value = serde_json::to_value(finished).unwrap();
        assert_eq!(value["data"]["output"], "exit code: 0 (success)");
        assert!(value["data"].get("error").is_none());

        // Older senders omit both fields; they must still parse.
        let legacy =
            r#"{"type":"ToolFinished","data":{"name":"read_file","duration_ms":1,"failed":false}}"#;
        let parsed: AgentEvent = serde_json::from_str(legacy).unwrap();
        assert!(matches!(
            parsed,
            AgentEvent::ToolFinished {
                output: None,
                error: None,
                ..
            }
        ));
    }

    #[test]
    fn display_excerpt_hides_plain_text_credentials() {
        let output = "API_KEY=abc123\nAuthorization: Bearer abc.def\n\
                      curl -H Bearer tok123 https://me:hunter2@example.test/x\n\
                      key ghp_abcdefghijklmnopqrstuvwxyz\nmax_tokens: 100";
        let shown = super::display_excerpt(output);
        for secret in ["abc123", "abc.def", "tok123", "hunter2", "ghp_abc"] {
            assert!(!shown.contains(secret), "{secret} leaked: {shown}");
        }
        assert!(shown.contains("example.test/x"));
        assert!(shown.contains("max_tokens: 100"));
    }

    #[test]
    fn display_excerpt_redacts_json_by_structure() {
        let output = r#"{"password":"p1","name":"visible","nested":[{"accessToken":"t2"}],"max_tokens":100,"log":"API_KEY=k3"}"#;
        let shown = super::display_excerpt(output);
        let parsed: serde_json::Value = serde_json::from_str(&shown).unwrap();
        assert_eq!(parsed["name"], "visible");
        assert_eq!(parsed["max_tokens"], 100);
        for secret in ["p1", "t2", "k3"] {
            assert!(!shown.contains(secret), "{secret} leaked: {shown}");
        }
    }

    #[test]
    fn display_excerpt_keeps_short_text_and_marks_cut_text() {
        assert_eq!(super::display_excerpt("short"), "short");
        let long = "é".repeat(10_000);
        let cut = super::display_excerpt(&long);
        assert!(cut.len() < long.len());
        assert!(cut.contains("more characters not shown"));
    }
}
