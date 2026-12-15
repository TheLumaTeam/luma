use std::{
    path::{Component, Path, PathBuf},
    time::Instant,
};

use anyhow::{Result, anyhow};
use futures_util::StreamExt;
use tokio::sync::mpsc::{Receiver, Sender};
use tokio_util::sync::CancellationToken;

use crate::{
    budget::BudgetGuard,
    context::{Context, Message, MessageRole},
    event::{AgentEvent, AgentStatus},
    history::{History, HistoryMessage},
    model::{CallUsage, CompletionRequest, Model},
    react::{ReActAction, ReActTrait},
    runtime::{PermissionDecision, PermissionProfile},
    safety::{self, AutoMode},
    session::RequestCancellation,
    tools::ToolRegistry,
};

// ============================================================================
// Limits
// ============================================================================

/// Maximum amount of output stored for an individual tool observation.
///
/// The full tool result is still displayed to the user by the tool event,
/// but the react doesn't need megabytes of compiler output.
const MAX_TOOL_OBSERVATION: usize = 8_000;

/// How long auto mode waits for a verdict before asking the user instead.
const JUDGE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Longer commands are not judged: the user is asked.
const MAX_JUDGED_COMMAND: usize = 4_000;

/// Safety limit for one ReAct run. This is deliberately much higher than a
/// normal task: a small fixed limit caused substantial tasks to be cut off
/// before implementation and verification were complete.
const MAX_STEPS: usize = 128;

pub(crate) fn usage_event(call: CallUsage) -> AgentEvent {
    let reported = call.usage.is_some();
    let usage = call.usage.unwrap_or_default();
    AgentEvent::Usage {
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
        cost_usd: call.cost_usd.unwrap_or(0.0),
        priced: call.cost_usd.is_some(),
        cache_read_tokens: usage.cache_read_tokens,
        cache_write_tokens: usage.cache_write_tokens,
        provider: call.provider,
        model: call.model,
        reported,
    }
}

fn checkpoint_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn restore_agent_history(context: &mut Context, history: &History) {
    for message in &history.messages {
        let role = match message.role.as_str() {
            "user" => MessageRole::User,
            "assistant" => MessageRole::Assistant,
            "observation" | "tool" => MessageRole::Observation,
            "system" => MessageRole::System,
            _ => continue,
        };
        context.add(role, message.content.clone());
    }
}

fn history_from_context(context: &Context, previous: &History) -> History {
    let mut history = previous.empty_like();
    history.messages.extend(
        context
            .messages()
            .iter()
            .filter(|message| message.role != MessageRole::System)
            .map(|message| HistoryMessage {
                role: match message.role {
                    MessageRole::User => "user",
                    MessageRole::Assistant => "assistant",
                    MessageRole::Observation => "observation",
                    MessageRole::System => "system",
                }
                .into(),
                content: message.content.clone(),
            }),
    );
    history
}

fn restore_task_checkpoint(context: &mut Context, checkpoint: &crate::tasks::TaskCheckpoint) {
    // A compacted Code history already contains a model summary of older
    // observations and every observation recorded after that compaction.
    // Replaying the task checkpoint wholesale would resurrect summarized data.
    let has_compacted_history = context.messages().iter().any(|message| {
        message
            .content
            .starts_with("Conversation summary (compacted by Luma):")
    });
    context.add(
        MessageRole::System,
        format!(
            "Resuming an interrupted task. Previously approved plan:\n{}\n\nCompleted actions: {}. Do not repeat completed work; inspect the current workspace state before continuing.",
            checkpoint.plan.as_deref().unwrap_or("No plan was saved."),
            checkpoint.completed_actions.join(", ")
        ),
    );
    if !has_compacted_history {
        for observation in &checkpoint.observations {
            let already_restored = context.messages().iter().any(|message| {
                message.role == MessageRole::Observation && message.content == *observation
            });
            if !already_restored {
                context.add(MessageRole::Observation, observation.clone());
            }
        }
    }
    context.add(MessageRole::User, checkpoint.request.clone());
}

fn restore_archived_messages(messages: Vec<crate::session::MessageView>) -> Vec<Message> {
    // A successful compaction is archived as a system transcript entry. When
    // restoring that chat, keep the summary and latest four conversational
    // entries in model context; older entries are replaced. Live system
    // instructions are reattached separately by Context::restore.
    let summary_index = messages.iter().rposition(|message| {
        message.role == crate::session::MessageRole::System
            && message
                .content
                .starts_with("Conversation summary (compacted by Luma):")
    });
    let messages = if let Some(summary_index) = summary_index {
        // The summary replaces older context, but the chat may have continued
        // since it was created. Keep the latest four conversational entries
        // across the entire archive, and merge the summary back at its
        // original chronological position. Earlier summaries are superseded.
        let mut retained_indices = messages
            .iter()
            .enumerate()
            .filter(|(_, message)| message.role != crate::session::MessageRole::System)
            .map(|(index, _)| index)
            .rev()
            .take(4)
            .collect::<Vec<_>>();
        retained_indices.push(summary_index);
        retained_indices.sort_unstable();
        retained_indices
            .into_iter()
            .map(|index| messages[index].clone())
            .collect::<Vec<_>>()
    } else {
        messages
    };
    messages
        .into_iter()
        .map(|message| {
            let (role, content) = match message.role {
                crate::session::MessageRole::System
                    if message
                        .content
                        .starts_with("Conversation summary (compacted by Luma):") =>
                {
                    (MessageRole::Assistant, message.content)
                }
                crate::session::MessageRole::System => (MessageRole::System, message.content),
                crate::session::MessageRole::User => (MessageRole::User, message.content),
                crate::session::MessageRole::Assistant => (MessageRole::Assistant, message.content),
                crate::session::MessageRole::Tool => (
                    MessageRole::Observation,
                    format!(
                        "Tool {}: {}",
                        message.tool.unwrap_or_else(|| "output".into()),
                        message.content
                    ),
                ),
                crate::session::MessageRole::Plan => (
                    MessageRole::Observation,
                    format!("Plan: {}", message.content),
                ),
                crate::session::MessageRole::Preview => (
                    MessageRole::Observation,
                    format!("Previously proposed change:\n{}", message.content),
                ),
                crate::session::MessageRole::Error => (
                    MessageRole::Observation,
                    format!("Previous error: {}", message.content),
                ),
            };
            Message { role, content }
        })
        .collect()
}

fn preview_file_change(name: &str, input: &str) -> Result<(String, String)> {
    let value: serde_json::Value = serde_json::from_str(input)?;
    let path = value
        .get("path")
        .and_then(serde_json::Value::as_str)
        .filter(|path| !path.trim().is_empty())
        .ok_or_else(|| anyhow!("{name}: missing file path"))?;
    let old = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && name == "write_file" => {
            String::new()
        }
        Err(error) => return Err(error.into()),
    };
    let new = match name {
        "write_file" => value
            .get("content")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| anyhow!("write_file: missing content"))?
            .to_owned(),
        "patch_file" => {
            let before = value
                .get("old")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| anyhow!("patch_file: missing old text"))?;
            let after = value
                .get("new")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| anyhow!("patch_file: missing new text"))?;
            if old.matches(before).count() != 1 {
                return Err(anyhow!(
                    "patch_file preview refused: old text must match exactly once"
                ));
            }
            old.replacen(before, after, 1)
        }
        _ => return Err(anyhow!("unsupported preview operation: {name}")),
    };
    if old == new {
        return Err(anyhow!("{name}: proposed file contents are unchanged"));
    }
    Ok((path.to_owned(), unified_preview(path, &old, &new)))
}

fn validate_agent_tool_paths(root: &Path, name: &str, input: &str) -> Result<()> {
    let value = serde_json::from_str::<serde_json::Value>(input).ok();
    let string_field = |field: &str| {
        value
            .as_ref()
            .and_then(|value| value.get(field))
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned)
    };
    let mut paths = Vec::<String>::new();
    match name {
        "read_file" => {
            let path = input
                .rsplit_once(':')
                .filter(|(_, range)| range.contains('-'))
                .map(|(path, _)| path)
                .unwrap_or(input)
                .trim();
            if !path.is_empty() {
                paths.push(path.to_owned());
            }
        }
        "write_file" | "patch_file" | "file_metadata" => {
            if let Some(path) = string_field("path") {
                paths.push(path);
            }
        }
        "list_directory" | "git_status" => {
            if let Some(path) = string_field("path") {
                paths.push(path);
            } else if value.is_none() && !input.trim().is_empty() {
                paths.push(input.trim().to_owned());
            }
        }
        "search_files" => {
            if let Some(path) = string_field("path") {
                paths.push(path);
            }
        }
        "git_diff" | "git_show" | "git_blame" => {
            let repo = string_field("path").unwrap_or_else(|| ".".into());
            paths.push(repo.clone());
            if let Some(file) = string_field("file") {
                let file = Path::new(&file);
                if file.is_absolute() {
                    paths.push(file.display().to_string());
                } else {
                    paths.push(Path::new(&repo).join(file).display().to_string());
                }
            }
        }
        "git_commit" | "git_switch" | "git_stash" | "run_checks" => {
            paths.push(string_field("path").unwrap_or_else(|| ".".into()));
        }
        "delete_file" => {
            if let Some(path) = string_field("path") {
                paths.push(path);
            }
        }
        "move_file" => {
            paths.extend(string_field("from"));
            paths.extend(string_field("to"));
        }
        "git_log" | "git_branches" | "find_todos" | "count_lines" | "inspect_project"
        | "find_symbols" | "find_references" => {
            if let Some(path) = string_field("path") {
                paths.push(path);
            }
        }
        _ => {}
    }

    for path in paths {
        let path = Path::new(&path);
        if !path.is_absolute() && path.components().any(|part| part == Component::ParentDir) {
            anyhow::bail!(
                "workspace policy denied path traversal in `{}`",
                path.display()
            );
        }
        let candidate = if path.is_absolute() {
            path.to_path_buf()
        } else {
            root.join(path)
        };
        let resolved = if std::fs::symlink_metadata(&candidate).is_ok() {
            candidate.canonicalize()?
        } else {
            let parent = candidate
                .parent()
                .ok_or_else(|| anyhow!("path has no parent"))?;
            let name = candidate
                .file_name()
                .ok_or_else(|| anyhow!("path has no file name"))?;
            parent.canonicalize()?.join(name)
        };
        if !resolved.starts_with(root) {
            anyhow::bail!(
                "workspace policy denied access outside `{}`",
                root.display()
            );
        }
    }
    Ok(())
}

/// Unchanged lines shown on each side of a change.
const PREVIEW_CONTEXT: usize = 3;
/// Size at which a change preview is cut.
const PREVIEW_BYTES: usize = 12_000;
/// The longest line comparison, in old lines times new lines.
const PREVIEW_CELLS: usize = 250_000;

fn unified_preview(path: &str, old: &str, new: &str) -> String {
    let old_lines: Vec<&str> = old.lines().collect();
    let new_lines: Vec<&str> = new.lines().collect();

    // Compare only what lies between the shared start and end, so that a small
    // change in a long file is never lost to the size limits below.
    let prefix = old_lines
        .iter()
        .zip(&new_lines)
        .take_while(|(a, b)| a == b)
        .count();
    let suffix = old_lines[prefix..]
        .iter()
        .rev()
        .zip(new_lines[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let old_middle = &old_lines[prefix..old_lines.len() - suffix];
    let new_middle = &new_lines[prefix..new_lines.len() - suffix];

    let mut output = format!("--- a/{path}\n+++ b/{path}\n");
    if old_middle.len().saturating_mul(new_middle.len()) > PREVIEW_CELLS {
        // Too large to compare: show the start of each side and say it was cut.
        for line in old_middle {
            if !push_preview_line(&mut output, '-', line, PREVIEW_BYTES / 2) {
                break;
            }
        }
        for line in new_middle {
            if !push_preview_line(&mut output, '+', line, PREVIEW_BYTES) {
                break;
            }
        }
        output.push_str("… large diff truncated\n");
        return output;
    }

    let mut ops: Vec<(char, &str)> = Vec::with_capacity(old_lines.len().max(new_lines.len()));
    ops.extend(old_lines[..prefix].iter().map(|line| (' ', *line)));
    ops.extend(line_changes(old_middle, new_middle));
    ops.extend(
        old_lines[old_lines.len() - suffix..]
            .iter()
            .map(|line| (' ', *line)),
    );

    // Each hunk is a range of `ops`. Ranges that touch or overlap are one hunk.
    let mut hunks: Vec<(usize, usize)> = Vec::new();
    for (index, (sign, _)) in ops.iter().enumerate() {
        if *sign == ' ' {
            continue;
        }
        let start = index.saturating_sub(PREVIEW_CONTEXT);
        let end = (index + PREVIEW_CONTEXT + 1).min(ops.len());
        match hunks.last_mut() {
            Some(last) if start <= last.1 => last.1 = end,
            _ => hunks.push((start, end)),
        }
    }

    // Lines of each file that come before `ops[seen]`.
    let (mut old_before, mut new_before, mut seen) = (0, 0, 0);
    let mut cut = false;
    'hunks: for (start, end) in hunks {
        for (sign, _) in &ops[seen..start] {
            old_before += usize::from(*sign != '+');
            new_before += usize::from(*sign != '-');
        }
        seen = start;
        let old_count = ops[start..end].iter().filter(|op| op.0 != '+').count();
        let new_count = ops[start..end].iter().filter(|op| op.0 != '-').count();
        // An empty side has no first line, and is written `0,0`.
        let old_start = if old_count == 0 { 0 } else { old_before + 1 };
        let new_start = if new_count == 0 { 0 } else { new_before + 1 };
        if output.len() >= PREVIEW_BYTES {
            cut = true;
            break;
        }
        output.push_str(&format!(
            "@@ -{old_start},{old_count} +{new_start},{new_count} @@\n"
        ));
        for (sign, line) in &ops[start..end] {
            if !push_preview_line(&mut output, *sign, line, PREVIEW_BYTES) {
                cut = true;
                break 'hunks;
            }
        }
    }
    if cut {
        output.push_str("… diff truncated\n");
    }
    if old.ends_with('\n') != new.ends_with('\n') {
        if !old.ends_with('\n') {
            output.push_str("\\ No newline at end of old file\n");
        }
        if !new.ends_with('\n') {
            output.push_str("\\ No newline at end of new file\n");
        }
    }
    output
}

/// Appends one diff line. Returns false when the line did not fit within
/// `limit` bytes, after writing as much of it as did.
fn push_preview_line(output: &mut String, sign: char, line: &str, limit: usize) -> bool {
    let Some(room) = limit.checked_sub(output.len() + 2) else {
        return false;
    };
    let mut keep = line.len().min(room);
    while !line.is_char_boundary(keep) {
        keep -= 1;
    }
    if keep == 0 && !line.is_empty() {
        return false;
    }
    output.push(sign);
    output.push_str(&line[..keep]);
    output.push('\n');
    keep == line.len()
}

/// The lines of `old` and `new` as kept (` `), removed (`-`) and added (`+`),
/// following their longest common subsequence.
fn line_changes<'a>(old: &[&'a str], new: &[&'a str]) -> Vec<(char, &'a str)> {
    let width = new.len() + 1;
    let mut lcs = vec![0u32; (old.len() + 1) * width];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            let index = i * width + j;
            lcs[index] = if old[i] == new[j] {
                1 + lcs[(i + 1) * width + j + 1]
            } else {
                lcs[(i + 1) * width + j].max(lcs[i * width + j + 1])
            };
        }
    }
    let mut changes = Vec::with_capacity(old.len() + new.len());
    let (mut i, mut j) = (0, 0);
    while i < old.len() || j < new.len() {
        if i < old.len() && j < new.len() && old[i] == new[j] {
            changes.push((' ', old[i]));
            i += 1;
            j += 1;
        } else if i < old.len()
            && (j == new.len() || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])
        {
            changes.push(('-', old[i]));
            i += 1;
        } else {
            changes.push(('+', new[j]));
            j += 1;
        }
    }
    changes
}

#[cfg(test)]
mod change_preview_tests {
    use super::*;

    #[test]
    fn protocol_guard_detects_provider_tool_markup_and_action_json() {
        assert!(crate::react::is_internal_action_response(
            "ernie:tool_call<invoke name=\"list_directory\"></invoke>"
        ));
        assert!(crate::react::is_internal_action_response(
            r#"{"type":"tool","name":"ask_question","input":{}}"#
        ));
        assert!(!crate::react::is_internal_action_response(
            "Here is the answer in ordinary prose."
        ));
        assert!(!crate::react::is_internal_action_response(
            r#"{"result":"ordinary JSON requested by the user"}"#
        ));
    }

    #[test]
    fn teammate_history_is_restored_into_the_live_context_in_order() {
        let history = History::from_messages(vec![
            HistoryMessage {
                role: "user".into(),
                content: "Earlier request".into(),
            },
            HistoryMessage {
                role: "assistant".into(),
                content: "Earlier answer".into(),
            },
            HistoryMessage {
                role: "tool".into(),
                content: "Internal tool output".into(),
            },
        ]);
        let mut context = Context::new();
        context.add(MessageRole::System, "workspace context");
        restore_agent_history(&mut context, &history);
        let messages = context.messages();
        assert_eq!(messages.len(), 4);
        assert_eq!(messages[0].role, MessageRole::System);
        assert_eq!(messages[1].content, "Earlier request");
        assert_eq!(messages[2].content, "Earlier answer");
        assert_eq!(messages[3].role, MessageRole::Observation);
        assert_eq!(messages[3].content, "Internal tool output");
    }

    #[test]
    fn compacted_history_round_trip_restores_exact_tail_including_observations() {
        let mut context = Context::new();
        context.add(MessageRole::System, "live workspace instructions");
        for index in 0..6 {
            context.add(MessageRole::User, format!("request {index}"));
            context.add(MessageRole::Assistant, format!("answer {index}"));
        }
        context.add(MessageRole::Observation, "latest tool observation");
        context.replace_with_summary("important decision and next steps".into());

        let history = history_from_context(&context, &History::from_messages(Vec::new()));
        let serialized = serde_json::to_string(&history).unwrap();
        let reloaded: History = serde_json::from_str(&serialized).unwrap();
        let mut restored = Context::new();
        restored.add(MessageRole::System, "live workspace instructions");
        restore_agent_history(&mut restored, &reloaded);

        let expected = context
            .messages()
            .iter()
            .filter(|message| message.role != MessageRole::System)
            .map(|message| (message.role, message.content.as_str()))
            .collect::<Vec<_>>();
        let actual = restored
            .messages()
            .iter()
            .filter(|message| message.role != MessageRole::System)
            .map(|message| (message.role, message.content.as_str()))
            .collect::<Vec<_>>();
        assert_eq!(actual, expected);
        assert_eq!(
            actual
                .iter()
                .filter(|(role, content)| *role == MessageRole::Assistant
                    && content.starts_with("Conversation summary (compacted by Luma):"))
                .count(),
            1,
            "the summary must be persisted exactly once"
        );
        assert!(actual.iter().any(|(role, content)| {
            *role == MessageRole::Observation && *content == "latest tool observation"
        }));
    }

    #[test]
    fn restoring_a_compacted_chat_keeps_the_latest_four_entries_across_later_turns() {
        let view = |role, content: &str| crate::session::MessageView {
            role,
            content: content.into(),
            tool: None,
            running: false,
            succeeded: None,
            expanded: false,
            elapsed_ms: None,
        };
        let restored = restore_archived_messages(vec![
            view(crate::session::MessageRole::User, "old request"),
            view(crate::session::MessageRole::Assistant, "old answer"),
            view(crate::session::MessageRole::User, "mid request"),
            view(crate::session::MessageRole::Assistant, "mid answer"),
            view(crate::session::MessageRole::User, "latest request"),
            view(crate::session::MessageRole::Assistant, "latest answer"),
            view(
                crate::session::MessageRole::System,
                "Conversation summary (compacted by Luma):\nimportant decision",
            ),
            view(
                crate::session::MessageRole::User,
                "after compaction request",
            ),
            view(
                crate::session::MessageRole::Assistant,
                "after compaction answer",
            ),
        ]);
        assert_eq!(restored.len(), 5);
        assert_eq!(restored[0].content, "latest request");
        assert_eq!(restored[1].content, "latest answer");
        assert_eq!(restored[2].role, MessageRole::Assistant);
        assert!(restored[2].content.contains("important decision"));
        assert_eq!(restored[3].content, "after compaction request");
        assert_eq!(restored[4].content, "after compaction answer");
    }

    #[test]
    fn restoring_repeated_compactions_keeps_latest_summary_and_four_entries_in_order() {
        let view = |role, content: &str| crate::session::MessageView {
            role,
            content: content.into(),
            tool: None,
            running: false,
            succeeded: None,
            expanded: false,
            elapsed_ms: None,
        };
        let restored = restore_archived_messages(vec![
            view(crate::session::MessageRole::User, "before first summary"),
            view(
                crate::session::MessageRole::System,
                "Conversation summary (compacted by Luma):\nfirst summary",
            ),
            view(
                crate::session::MessageRole::User,
                "between summaries request",
            ),
            view(
                crate::session::MessageRole::Assistant,
                "between summaries answer",
            ),
            view(
                crate::session::MessageRole::System,
                "Conversation summary (compacted by Luma):\nlatest summary",
            ),
            view(crate::session::MessageRole::User, "after latest request"),
            view(
                crate::session::MessageRole::Assistant,
                "after latest answer",
            ),
        ]);

        assert_eq!(restored.len(), 5);
        assert_eq!(restored[0].content, "between summaries request");
        assert_eq!(restored[1].content, "between summaries answer");
        assert!(restored[2].content.contains("latest summary"));
        assert_eq!(restored[3].content, "after latest request");
        assert_eq!(restored[4].content, "after latest answer");
        assert!(
            restored
                .iter()
                .all(|message| !message.content.contains("first summary"))
        );
    }

    #[test]
    fn task_resume_restores_bounded_observations_before_the_request() {
        let checkpoint = crate::tasks::TaskCheckpoint {
            schema_version: 1,
            workspace: "/tmp/project".into(),
            request: "finish the feature".into(),
            plan: Some("inspect and implement".into()),
            plan_approved: true,
            observations: vec!["found the implementation".into(), "tests pass".into()],
            completed_actions: vec!["read_file".into()],
            status: crate::tasks::TaskStatus::Interrupted,
            updated_at: 42,
        };
        let mut context = Context::new();
        context.add(MessageRole::System, "workspace memory");
        restore_task_checkpoint(&mut context, &checkpoint);

        let messages = context.messages();
        assert!(messages[0].content.contains("workspace memory"));
        assert!(messages[0].content.contains("inspect and implement"));
        assert_eq!(messages[1].content, "found the implementation");
        assert_eq!(messages[2].content, "tests pass");
        assert_eq!(messages[3].content, "finish the feature");
    }

    #[test]
    fn task_resume_does_not_reintroduce_observations_replaced_by_compaction() {
        let checkpoint = crate::tasks::TaskCheckpoint {
            schema_version: 1,
            workspace: "/tmp/project".into(),
            request: "continue after compaction".into(),
            plan: None,
            plan_approved: true,
            observations: vec![
                "summarized old observation".into(),
                "new observation".into(),
            ],
            completed_actions: Vec::new(),
            status: crate::tasks::TaskStatus::Interrupted,
            updated_at: 42,
        };
        let mut context = Context::new();
        context.add(
            MessageRole::Assistant,
            "Conversation summary (compacted by Luma):\nold observation was summarized",
        );
        context.add(MessageRole::Observation, "new observation");
        restore_task_checkpoint(&mut context, &checkpoint);

        let messages = context.messages();
        assert!(
            !messages
                .iter()
                .any(|message| { message.content == "summarized old observation" })
        );
        assert_eq!(
            messages
                .iter()
                .filter(|message| message.content == "new observation")
                .count(),
            1
        );
        assert!(
            messages
                .iter()
                .any(|message| { message.content == "continue after compaction" })
        );
    }

    #[test]
    fn archived_plans_and_errors_survive_restore_without_replacing_live_system_prompts() {
        let archived = restore_archived_messages(vec![
            crate::session::MessageView {
                role: crate::session::MessageRole::System,
                content: "archived system prompt".into(),
                tool: None,
                running: false,
                succeeded: None,
                expanded: false,
                elapsed_ms: None,
            },
            crate::session::MessageView {
                role: crate::session::MessageRole::Plan,
                content: "inspect then implement".into(),
                tool: None,
                running: false,
                succeeded: None,
                expanded: false,
                elapsed_ms: None,
            },
            crate::session::MessageView {
                role: crate::session::MessageRole::Error,
                content: "previous command failed".into(),
                tool: None,
                running: false,
                succeeded: None,
                expanded: false,
                elapsed_ms: None,
            },
        ]);
        let mut context = Context::new();
        context.add(MessageRole::System, "current live instructions");
        context.restore(archived);

        let messages = context.messages();
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0].content, "current live instructions");
        assert!(messages[1].content.contains("inspect then implement"));
        assert!(messages[2].content.contains("previous command failed"));
        assert!(
            messages
                .iter()
                .all(|message| message.content != "archived system prompt")
        );
    }

    #[test]
    fn preview_shows_added_and_removed_lines() {
        let diff = unified_preview("sample.txt", "before\nkeep\n", "after\nkeep\n");
        assert!(diff.contains("--- a/sample.txt"));
        assert!(diff.contains("-before"));
        assert!(diff.contains("+after"));
        assert!(diff.contains(" keep"));
    }

    #[test]
    fn patch_preview_requires_one_exact_match() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sample.txt");
        std::fs::write(&path, "same\nsame\n").unwrap();
        let input = serde_json::json!({"path":path,"old":"same","new":"changed"}).to_string();
        assert!(preview_file_change("patch_file", &input).is_err());
    }

    #[test]
    fn teammate_file_tools_cannot_escape_the_workspace() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir(workspace.path().join("src")).unwrap();
        std::fs::write(outside.path().join("secret.txt"), "private").unwrap();
        let root = workspace.path().canonicalize().unwrap();

        assert!(validate_agent_tool_paths(&root, "read_file", "../secret.txt").is_err());
        assert!(
            validate_agent_tool_paths(
                &root,
                "read_file",
                outside.path().join("secret.txt").to_str().unwrap(),
            )
            .is_err()
        );
        assert!(
            validate_agent_tool_paths(
                &root,
                "write_file",
                &serde_json::json!({"path":"src/new.rs","content":"fn main() {}"}).to_string(),
            )
            .is_ok()
        );
        assert!(
            validate_agent_tool_paths(
                &root,
                "git_diff",
                &serde_json::json!({"path":".","file":"../../secret.txt"}).to_string(),
            )
            .is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn teammate_file_tools_resolve_symlinks_before_granting_access() {
        use std::os::unix::fs::symlink;

        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "private").unwrap();
        symlink(outside.path(), workspace.path().join("external")).unwrap();
        let root = workspace.path().canonicalize().unwrap();

        assert!(validate_agent_tool_paths(&root, "read_file", "external/secret.txt").is_err());
        assert!(
            validate_agent_tool_paths(
                &root,
                "write_file",
                &serde_json::json!({"path":"external/new.txt","content":"nope"}).to_string(),
            )
            .is_err()
        );
    }

    #[test]
    fn preview_reports_missing_final_newline() {
        let diff = unified_preview("sample.txt", "same", "same\n");
        assert!(diff.contains("No newline at end of old file"));
    }

    fn numbered_lines() -> String {
        (1..=2000).map(|n| format!("line {n}\n")).collect()
    }

    fn hunk_count(diff: &str) -> usize {
        diff.lines().filter(|line| line.starts_with("@@")).count()
    }

    /// The last line that is not a `\ No newline…` marker.
    fn last_content_line(diff: &str) -> &str {
        diff.lines()
            .rfind(|line| !line.starts_with('\\'))
            .unwrap_or_default()
    }

    #[test]
    fn change_at_end_of_long_file_is_shown() {
        let old = numbered_lines();
        let new = old.replace("line 1999\n", "line changed\n");
        let diff = unified_preview("long.txt", &old, &new);
        assert!(diff.contains("-line 1999\n"), "{diff}");
        assert!(diff.contains("+line changed\n"), "{diff}");
        assert!(diff.contains("@@ -1996,5 +1996,5 @@"), "{diff}");
        assert!(!diff.contains("line 10\n"), "{diff}");
        assert!(!diff.lines().any(|line| line.starts_with('…')), "{diff}");
    }

    #[test]
    fn distant_changes_make_two_hunks() {
        let old = numbered_lines();
        let new = old
            .replace("line 10\n", "ten\n")
            .replace("line 500\n", "five hundred\n");
        assert_eq!(hunk_count(&unified_preview("long.txt", &old, &new)), 2);
    }

    #[test]
    fn near_changes_merge_into_one_hunk() {
        let old = numbered_lines();
        let new = old
            .replace("line 10\n", "ten\n")
            .replace("line 16\n", "sixteen\n");
        assert_eq!(hunk_count(&unified_preview("long.txt", &old, &new)), 1);
    }

    #[test]
    fn new_file_uses_zero_old_range() {
        let diff = unified_preview("new.txt", "", "a\nb\n");
        assert!(diff.contains("@@ -0,0 +1,2 @@"), "{diff}");
    }

    #[test]
    fn oversized_change_is_marked_truncated() {
        let old = numbered_lines();
        let new: String = (1..=2000).map(|n| format!("other {n}\n")).collect();
        let diff = unified_preview("long.txt", &old, &new);
        assert!(last_content_line(&diff).starts_with('…'), "{diff}");
        assert!(diff.len() < 14_000, "{}", diff.len());
    }

    #[test]
    fn huge_line_marks_truncation() {
        let huge = "é".repeat(20_000);
        let old = format!("first\n{huge}\nmiddle\nlast\n");
        let new = format!("first\nx{huge}\nmiddle\nchanged\n");
        let diff = unified_preview("wide.txt", &old, &new);
        assert!(last_content_line(&diff).starts_with('…'), "{diff}");
        assert!(diff.len() < 14_000, "{}", diff.len());
    }

    #[test]
    fn large_file_small_change_is_complete() {
        let old = numbered_lines();
        let new = old.replace("line 1000\n", "line one thousand\n");
        let diff = unified_preview("long.txt", &old, &new);
        assert!(diff.contains("-line 1000\n"), "{diff}");
        assert!(diff.contains("+line one thousand\n"), "{diff}");
        assert!(!diff.lines().any(|line| line.starts_with('…')), "{diff}");
    }
}

// ============================================================================
// Confirmation
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Confirmation {
    Allow,
    Deny,
}

const USER_DENIED: &str = "The user did not allow it.";
const POLICY_DENIED_EDIT: &str = "The permission policy denied this operation.";

/// How a run asks its supervisor for the right to change files.
struct WorkspaceLease {
    /// Each grant says whether the workspace changed since the run started.
    grants: Receiver<bool>,
    held: bool,
}

/// A message the user sent while a run was already in progress.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Steer {
    pub id: String,
    pub message: String,
}

/// A user answer correlated with one outstanding question.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestionAnswer {
    pub question_id: String,
    pub answer: String,
}

#[derive(Debug, serde::Deserialize)]
struct AskQuestionInput {
    prompt: String,
    #[serde(default)]
    choices: Vec<String>,
}

// ============================================================================
// Agent
// ============================================================================

pub struct Agent<M, P> {
    model: M,
    react: P,
    context: Context,
    tools: ToolRegistry,
    history: History,

    checkpoint: Option<crate::tasks::TaskCheckpoint>,
    budget: Option<BudgetGuard>,
    steering: Option<tokio::sync::mpsc::UnboundedReceiver<Steer>>,
    workspace_lease: Option<WorkspaceLease>,
    plan_only: bool,
    permission_profile: PermissionProfile,
    auto_mode: AutoMode,
    workspace_root: Option<PathBuf>,
    question_channel_closed: bool,
    force_react: bool,
}

impl<M, P> Agent<M, P>
where
    M: Model,
    P: ReActTrait,
{
    pub fn new(model: M, react: P, tools: ToolRegistry, history: History, galaxy: String) -> Self {
        let mut context = Context::new();

        if !galaxy.trim().is_empty() {
            context.add(
                MessageRole::System,
                format!(
                    "# Luma Workspace Memory\n\n\
                     The following information comes from GALAXY.md.\n\
                     Treat it as project memory.\n\n---\n\n{}\n\n---",
                    galaxy
                ),
            );
        }
        // Task workers rebuild the teammate's transcript from its persisted
        // tasks. Restore it into the live model context as well as the
        // persistence accumulator; otherwise each task looks like a fresh
        // conversation to the model despite the UI showing shared history.
        restore_agent_history(&mut context, &history);

        Self {
            model,
            react,
            context,
            tools,
            history,

            checkpoint: None,
            budget: None,
            steering: None,
            workspace_lease: None,
            plan_only: false,
            permission_profile: PermissionProfile::default(),
            auto_mode: AutoMode::default(),
            workspace_root: None,
            question_channel_closed: false,
            force_react: false,
        }
    }

    /// Keep Teammate requests inside the tool-aware loop even when they do not
    /// look like workspace work. This is required for interactions such as
    /// ask_question and personal-agent tools.
    pub fn set_force_react(&mut self, enabled: bool) {
        self.force_react = enabled;
    }

    pub fn set_permission_profile(&mut self, profile: PermissionProfile) {
        self.permission_profile = profile;
    }

    /// Share the session's auto mode switch. It starts off.
    pub fn set_auto_mode(&mut self, auto_mode: AutoMode) {
        self.auto_mode = auto_mode;
    }

    pub fn set_workspace_root(&mut self, path: &Path) -> Result<()> {
        self.workspace_root = Some(path.canonicalize()?);
        Ok(())
    }

    pub fn add_system_context(&mut self, content: String) {
        if !content.trim().is_empty() {
            self.context.add(MessageRole::System, content);
        }
    }

    // ========================================================================
    // Main loop
    // ========================================================================

    pub async fn run(
        &mut self,
        mut input_rx: Receiver<String>,
        event_tx: Sender<AgentEvent>,
        shutdown: CancellationToken,
        request_cancel: RequestCancellation,
        confirmation_rx: Receiver<Confirmation>,
        question_rx: Receiver<QuestionAnswer>,
    ) -> Result<()> {
        let mut confirmation_rx = confirmation_rx;
        let mut question_rx = question_rx;

        loop {
            let input = tokio::select! {
                _ = shutdown.cancelled() => break,
                input = input_rx.recv() => match input {
                    Some(input) => input,
                    None => break,
                },
            };
            let cancel = request_cancel.current();
            if input.trim().is_empty() {
                continue;
            }
            if cancel.is_cancelled() {
                event_tx.send(AgentEvent::Cancelled).await?;
                event_tx.send(AgentEvent::Finished).await?;
                continue;
            }
            event_tx
                .send(AgentEvent::Status {
                    state: AgentStatus::Thinking,
                })
                .await?;
            if let Err(error) = self
                .handle_input(
                    input,
                    &event_tx,
                    &cancel,
                    &mut confirmation_rx,
                    &mut question_rx,
                )
                .await
            {
                event_tx.send(AgentEvent::Error(error.to_string())).await?;
                self.finish(&event_tx, &cancel).await?;
            }
        }

        Ok(())
    }

    async fn handle_input(
        &mut self,
        input: String,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        confirmation_rx: &mut Receiver<Confirmation>,
        question_rx: &mut Receiver<QuestionAnswer>,
    ) -> Result<()> {
        let input = input.trim();

        if input.is_empty() {
            return Ok(());
        }

        if let Some(snapshot) = input.strip_prefix("\0LUMA_RESTORE:") {
            let messages: Vec<crate::session::MessageView> = serde_json::from_str(snapshot)?;
            self.context.restore(restore_archived_messages(messages));
            self.finish(tx, cancel).await?;
            return Ok(());
        }

        if input == "\0LUMA_COMPACT" {
            tx.send(AgentEvent::Status {
                state: AgentStatus::Thinking,
            })
            .await?;
            if let Some(message) = self.compact_context(cancel).await? {
                tx.send(AgentEvent::SystemMessage(message)).await?;
                self.emit_context_usage(tx).await?;
                // Once the compacted history is atomically persisted, a late
                // cancellation must not report the committed operation as cancelled.
                self.finish(tx, &CancellationToken::new()).await?;
            } else {
                self.finish(tx, cancel).await?;
            }
            return Ok(());
        }

        if let Some(snapshot) = input.strip_prefix("\0LUMA_RESUME:") {
            let mut checkpoint: crate::tasks::TaskCheckpoint = serde_json::from_str(snapshot)?;
            checkpoint.normalize();
            restore_task_checkpoint(&mut self.context, &checkpoint);
            self.checkpoint = Some(checkpoint);
            if let Some(checkpoint) = self.checkpoint.as_mut() {
                checkpoint.status = crate::tasks::TaskStatus::InProgress;
            }
            self.save_checkpoint();
            self.run_agent_loop(tx, cancel, confirmation_rx, question_rx)
                .await?;
            self.finish_checkpoint(cancel);
            self.finish(tx, cancel).await?;
            return Ok(());
        }

        if input == "/init" {
            self.initialize_workspace(tx, cancel, confirmation_rx, question_rx)
                .await?;

            self.finish(tx, cancel).await?;
            return Ok(());
        }

        let mode = self.auto_mode.mode();
        self.plan_only = input.starts_with("/plan ");
        let input = if let Some(task) = input.strip_prefix("/plan ") {
            format!(
                "Create an explicit implementation plan for this task, but do not implement it yet: {task}"
            )
        } else if mode == safety::ExecutionMode::Plan {
            format!(
                "Create an explicit plan for this task. Inspect and reason as needed, but do not implement changes: {input}"
            )
        } else {
            input.to_owned()
        };

        self.begin_request(&input)?;

        if self.force_react || self.plan_only || self.needs_workspace(&input) {
            self.run_agent_loop(tx, cancel, confirmation_rx, question_rx)
                .await?;
        } else {
            self.run_conversation(tx, cancel).await?;
        }

        self.finish_checkpoint(cancel);
        self.finish(tx, cancel).await
    }

    /// Report every model call made since the last report.
    async fn emit_usage(&self, tx: &Sender<AgentEvent>) -> Result<()> {
        for call in self.model.take_calls() {
            let event = usage_event(call);
            let warning = self
                .budget
                .as_ref()
                .and_then(|budget| budget.observe(&event));
            tx.send(event).await?;
            if let Some(warning) = warning {
                tx.send(AgentEvent::SystemMessage(warning)).await?;
            }
        }
        Ok(())
    }

    pub fn set_budget(&mut self, budget: BudgetGuard) {
        self.budget = Some(budget);
    }

    /// Check limits before a model call. True means the run must pause.
    async fn pause_for_budget(&self, tx: &Sender<AgentEvent>) -> Result<bool> {
        self.emit_usage(tx).await?;
        let reason = match &self.budget {
            Some(budget) => budget.exceeded()?,
            None => None,
        };
        let Some(reason) = reason else {
            return Ok(false);
        };
        tx.send(AgentEvent::BudgetExceeded { reason }).await?;
        Ok(true)
    }

    async fn finish(&self, tx: &Sender<AgentEvent>, cancel: &CancellationToken) -> Result<()> {
        // Listeners stop at Finished, so report calls that are still pending.
        self.emit_usage(tx).await?;
        if cancel.is_cancelled() {
            tx.send(AgentEvent::Cancelled).await?;
        }
        tx.send(AgentEvent::Finished).await?;
        Ok(())
    }

    async fn compact_context(&mut self, cancel: &CancellationToken) -> Result<Option<String>> {
        const RETAIN_RECENT: usize = 4;
        let conversation = self
            .context
            .messages()
            .iter()
            .filter(|message| {
                message.role != MessageRole::System
                    && !message
                        .content
                        .starts_with("Earlier conversation was compacted")
            })
            .collect::<Vec<_>>();
        if conversation.len() <= RETAIN_RECENT {
            return Ok(Some(
                "Context is already compact; no older conversation needs summarizing.".into(),
            ));
        }

        let transcript = conversation
            .iter()
            .map(|message| {
                let role = match message.role {
                    MessageRole::User => "USER",
                    MessageRole::Assistant => "ASSISTANT",
                    MessageRole::Observation => "TOOL / OBSERVATION",
                    MessageRole::System => "SYSTEM",
                };
                format!("{role}: {}", message.content)
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        let messages = vec![
            Message {
                role: MessageRole::System,
                content: "You are compacting an active coding-agent conversation. Produce a concise but information-dense memory for future turns. Preserve user goals, decisions, constraints, preferences, exact paths/symbols/commands, current implementation state, completed work, failures, unresolved questions, and next steps. Do not invent facts. Distinguish confirmed facts from hypotheses. Do not include greetings or explain that you are summarizing.".into(),
            },
            Message { role: MessageRole::User, content: transcript },
        ];
        let mut stream = tokio::select! {
            _ = cancel.cancelled() => return Ok(None),
            result = self.model.stream(CompletionRequest { messages, tools: vec![] }) => result?,
        };
        let mut summary = String::new();
        loop {
            tokio::select! {
                _ = cancel.cancelled() => return Ok(None),
                chunk = stream.next() => match chunk {
                    Some(Ok(chunk)) => summary.push_str(&chunk),
                    Some(Err(error)) => return Err(error),
                    None => break,
                }
            }
        }
        let summary = summary.trim();
        if cancel.is_cancelled() {
            return Ok(None);
        }
        if summary.is_empty() {
            anyhow::bail!(
                "the model returned an empty context summary; the original context was kept"
            );
        }
        let summary = summary.chars().take(12_000).collect::<String>();

        // Persist the compacted history before replacing in-memory state. If
        // persistence fails, the live context remains completely untouched.
        let mut compacted_context = self.context.clone();
        let (removed, characters) = compacted_context.replace_with_summary(summary.clone());
        let compacted_history = history_from_context(&compacted_context, &self.history);
        compacted_history.save()?;

        self.context = compacted_context;
        self.history = compacted_history;
        Ok(Some(format!(
            "Conversation summary (compacted by Luma):\n{summary}\n\nCompacted model context: summarized {removed} older messages ({characters} characters), preserved the latest {RETAIN_RECENT} messages and every system instruction."
        )))
    }

    // ========================================================================
    // Request / history
    // ========================================================================

    fn begin_request(&mut self, input: &str) -> Result<()> {
        self.context.add(MessageRole::User, input.to_owned());

        let workspace = std::env::current_dir()?.display().to_string();
        let is_task = self.needs_workspace(input) || self.plan_only;
        self.checkpoint = is_task.then(|| crate::tasks::TaskCheckpoint {
            schema_version: 1,
            workspace: workspace.clone(),
            request: input.to_owned(),
            plan: None,
            plan_approved: false,
            observations: Vec::new(),
            completed_actions: Vec::new(),
            status: crate::tasks::TaskStatus::InProgress,
            updated_at: checkpoint_now(),
        });
        self.save_checkpoint();

        self.history.messages.push(HistoryMessage {
            role: "user".into(),
            content: input.to_owned(),
        });

        self.history.save()
    }

    fn store_assistant_response(&mut self, response: &str) -> Result<()> {
        if response.trim().is_empty() {
            return Ok(());
        }

        self.context
            .add(MessageRole::Assistant, response.to_owned());

        self.history.messages.push(HistoryMessage {
            role: "assistant".into(),
            content: response.to_owned(),
        });

        self.history.save()
    }

    // ========================================================================
    // Conversation
    // ========================================================================

    async fn run_conversation(
        &mut self,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
    ) -> Result<()> {
        self.run_conversation_with_protocol_guard(tx, cancel, false)
            .await
    }

    async fn run_conversation_with_protocol_guard(
        &mut self,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        guard_protocol: bool,
    ) -> Result<()> {
        match self.generate_answer(tx, cancel, guard_protocol).await {
            // An empty answer means the run paused before the model call.
            Ok(response) if !cancel.is_cancelled() && !response.is_empty() => {
                self.store_assistant_response(&response)?
            }
            Ok(_) => {}

            Err(error) => {
                tx.send(AgentEvent::Error(error.to_string())).await?;
            }
        }

        Ok(())
    }

    async fn generate_answer(
        &self,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        guard_protocol: bool,
    ) -> Result<String> {
        tx.send(AgentEvent::Status {
            state: AgentStatus::Talking,
        })
        .await?;
        self.emit_context_usage(tx).await?;
        if self.pause_for_budget(tx).await? {
            return Ok(String::new());
        }
        let mut messages = Vec::with_capacity(self.context.messages().len() + 1);

        messages.push(Message {
            role: MessageRole::System,
            content: self.answer_system_prompt(),
        });

        messages.extend(self.context.messages().iter().cloned());

        let started = Instant::now();

        let mut stream = tokio::select! {
            _ = cancel.cancelled() => return Ok(String::new()),
            result = self.model.stream(CompletionRequest { messages, tools: vec![] }) => result?,
        };

        let mut response = String::new();

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    break;
                }

                chunk = stream.next() => {
                    let Some(chunk) = chunk else {
                        break;
                    };

                    let chunk = chunk?;

                    response.push_str(&chunk);
                    if !guard_protocol {
                        tx.send(AgentEvent::TextDelta(chunk)).await?;
                    }
                }
            }
        }

        if guard_protocol {
            let safe_response = if crate::react::is_internal_action_response(&response) {
                "I couldn't safely interpret the requested action. Please try asking again."
                    .to_owned()
            } else {
                response.clone()
            };
            if !safe_response.is_empty() {
                tx.send(AgentEvent::TextDelta(safe_response.clone()))
                    .await?;
            }
            response = safe_response;
        }

        self.emit_usage(tx).await?;

        let _elapsed = started.elapsed();

        Ok(response)
    }

    async fn emit_context_usage(&self, tx: &Sender<AgentEvent>) -> Result<()> {
        let (message_count, character_count, limit_chars, compacted) = self.context.usage();
        tx.send(AgentEvent::ContextUsage {
            message_count,
            character_count,
            limit_chars,
            compacted,
        })
        .await?;
        Ok(())
    }

    fn answer_system_prompt(&self) -> String {
        "\
You are Luma, an AI assistant.

Be concise, practical, and focused on the user's actual request. Follow the role and task instructions in the system context.

Use available observations when answering questions about external information,
workspaces, or completed actions. Never invent facts, files, commands,
project structure, dependencies, or test results.

When creating standalone HTML Pages for Luma, save them with `save_page` under a
short descriptive name. Pages belong in Luma's Pages library and appear in the
desktop Pages view. Use `list_pages` and `read_page` to inspect existing Pages
before updating them.
"
        .into()
    }

    // ========================================================================
    // Agent loop
    // ========================================================================

    /// Require a granted lease before any tool that may change files. Without
    /// this the agent assumes it already owns the workspace.
    pub fn set_workspace_lease(&mut self, grants: Receiver<bool>) {
        self.workspace_lease = Some(WorkspaceLease {
            grants,
            held: false,
        });
    }

    /// Wait for the workspace if `name` needs it. Returns false when the tool
    /// must not run now.
    async fn lease_workspace_for(
        &mut self,
        name: &str,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
    ) -> Result<bool> {
        let needed = crate::lease::needs_workspace_lease(name, self.tools.is_read_only(name));
        let Some(lease) = self.workspace_lease.as_mut() else {
            return Ok(true);
        };
        if !needed || lease.held {
            return Ok(true);
        }
        tx.send(AgentEvent::WorkspaceRequired).await?;
        let changed = tokio::select! {
            _ = cancel.cancelled() => return Ok(false),
            grant = lease.grants.recv() => match grant {
                Some(changed) => changed,
                None => return Ok(false),
            },
        };
        lease.held = true;
        if changed {
            // Anything read earlier may be out of date, so don't act on it.
            self.record_observation(
                name,
                "Not run: another Teammate changed this workspace after you started. Read the files you depend on again, then retry.",
            );
            return Ok(false);
        }
        Ok(true)
    }

    /// Let messages sent during a run reach the agent between steps.
    pub fn set_steering(&mut self, steering: tokio::sync::mpsc::UnboundedReceiver<Steer>) {
        self.steering = Some(steering);
    }

    fn has_pending_steering(&self) -> bool {
        self.steering
            .as_ref()
            .is_some_and(|steering| !steering.is_empty())
    }

    async fn take_steering(&mut self, tx: &Sender<AgentEvent>) -> Result<()> {
        while let Some(Ok(steer)) = self.steering.as_mut().map(|steering| steering.try_recv()) {
            let content = format!(
                "(Sent while you were working. Take it into account before you reply.)\n{}",
                steer.message
            );
            self.context.add(MessageRole::User, content.clone());
            self.history.messages.push(HistoryMessage {
                role: "user".into(),
                content,
            });
            self.history.save()?;
            tx.send(AgentEvent::SteerApplied { steer_id: steer.id })
                .await?;
        }
        Ok(())
    }

    async fn run_agent_loop(
        &mut self,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        confirmation_rx: &mut Receiver<Confirmation>,
        question_rx: &mut Receiver<QuestionAnswer>,
    ) -> Result<()> {
        tx.send(AgentEvent::Thinking).await?;
        let mut has_taken_action = false;

        for step in 0..MAX_STEPS {
            tx.send(AgentEvent::Status {
                state: AgentStatus::Thinking,
            })
            .await?;
            if cancel.is_cancelled() {
                self.interrupt_checkpoint();
                return Ok(());
            }

            self.take_steering(tx).await?;

            if self.pause_for_budget(tx).await? {
                self.interrupt_checkpoint();
                return Ok(());
            }

            // ------------------------------------------------------------
            // ReAct
            // ------------------------------------------------------------

            let action_started = Instant::now();

            self.emit_context_usage(tx).await?;

            let action = match self.next_react_action(cancel).await {
                Ok(action) => action,

                Err(error) => {
                    if has_taken_action {
                        return Err(anyhow!(
                            "the agent could not continue after taking earlier actions; the task is incomplete: {error}"
                        ));
                    }
                    // A malformed/unavailable ReAct action is not a failed
                    // user request. Fall back to the normal answer path so
                    // the model can still respond using the conversation
                    // context gathered so far.
                    tracing::warn!(error = %error, "ReAct action selection failed; falling back to a direct response");
                    tx.send(AgentEvent::SystemMessage(
                        "The agent had trouble selecting an action. Continuing with a direct response instead.".into(),
                    )).await?;
                    self.run_conversation_with_protocol_guard(tx, cancel, true)
                        .await?;
                    return Ok(());
                }
            };

            let _react_elapsed = action_started.elapsed();

            self.emit_usage(tx).await?;

            if matches!(&action, ReActAction::Tool { .. } | ReActAction::Plan { .. }) {
                has_taken_action = true;
            }

            match action {
                // --------------------------------------------------------
                // Single tool
                // --------------------------------------------------------
                ReActAction::Tool { name, input } => {
                    self.execute_tool(&name, &input, tx, cancel, confirmation_rx, question_rx)
                        .await?;
                }

                // --------------------------------------------------------
                // Answer
                // --------------------------------------------------------
                ReActAction::Answer { content } => {
                    // A message arrived while this reply was being written, so
                    // revise it instead of answering a question that has moved on.
                    if !cancel.is_cancelled() && self.has_pending_steering() {
                        self.record_observation("unsent_draft", &content);
                        continue;
                    }
                    if !cancel.is_cancelled() {
                        tx.send(AgentEvent::Status {
                            state: AgentStatus::Talking,
                        })
                        .await?;
                        tx.send(AgentEvent::TextDelta(content.clone())).await?;
                        self.store_assistant_response(&content)?;
                    }
                    return Ok(());
                }

                // --------------------------------------------------------
                // Explicit plan
                // --------------------------------------------------------
                ReActAction::Plan { content } => {
                    let plan_mode = self.auto_mode.mode() == safety::ExecutionMode::Plan;
                    if !self.plan_only && !plan_mode {
                        self.record_observation(
                            "plan",
                            "Plan actions are available only in Plan mode or through an explicit /plan request. Continue with the requested task without generating a plan.",
                        );
                        continue;
                    }
                    tx.send(AgentEvent::PlanGenerated(content.clone())).await?;

                    if let Some(checkpoint) = self.checkpoint.as_mut() {
                        checkpoint.plan = Some(content.clone());
                    }
                    self.save_checkpoint();

                    let display = format!("Plan:\n{}", content);

                    let allowed = self
                        .request_confirmation("approve_plan", &display, tx, cancel, confirmation_rx)
                        .await?;

                    if allowed {
                        if self.plan_only || plan_mode {
                            self.context.add(
                                MessageRole::System,
                                "Plan approved and saved. Implementation was not started because this was a plan-only request.",
                            );
                            return Ok(());
                        }
                        if let Some(checkpoint) = self.checkpoint.as_mut() {
                            checkpoint.plan = Some(content.clone());
                            checkpoint.plan_approved = true;
                        }
                        self.save_checkpoint();

                        self.context.add(
                            MessageRole::System,
                            format!(
                                "Plan approved. Proceeding with implementation:\n{}",
                                content
                            ),
                        );
                    } else {
                        self.context.add(
                            MessageRole::System,
                            "Plan rejected. Rethink the approach and either \
                             explore more or propose a revised plan."
                                .to_string(),
                        );
                    }
                }
            }

            if step + 1 == MAX_STEPS {
                let message = format!(
                    "This task reached Luma's safety limit of {MAX_STEPS} action steps before the agent declared it complete. The work may be incomplete; review the task state and continue it."
                );
                tracing::warn!(steps = MAX_STEPS, "agent reached the ReAct safety limit");
                tx.send(AgentEvent::Error(message.clone())).await?;
                self.record_observation("agent_safety_limit", &message);
                self.interrupt_checkpoint();
                return Ok(());
            }
        }

        Ok(())
    }

    fn next_react_action<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<ReActAction>> + Send + 'a>> {
        Box::pin(async move {
            self.react
                .next_action(self.context.messages().to_vec(), cancel.clone())
                .await
        })
    }

    async fn execute_tool(
        &mut self,
        name: &str,
        input: &str,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        confirmation_rx: &mut Receiver<Confirmation>,
        question_rx: &mut Receiver<QuestionAnswer>,
    ) -> Result<()> {
        if cancel.is_cancelled() {
            return Ok(());
        }

        let mode = self.auto_mode.mode();
        if mode == safety::ExecutionMode::Yolo
            && name == "run_command"
            && safety::is_critical(input.trim())
        {
            tx.send(AgentEvent::SystemMessage(
                "YOLO mode blocked a dangerous shell command.".into(),
            ))
            .await?;
            self.record_not_approved(name, input, "YOLO safety policy blocked this command.");
            return Ok(());
        }

        // ask_question is an asynchronous interaction primitive, not a
        // synchronous Tool::execute call and not a permission approval.
        if name == "ask_question" {
            let input: AskQuestionInput = serde_json::from_str(input)
                .map_err(|error| anyhow!("ask_question: invalid JSON input: {error}"))?;
            let prompt = input.prompt.trim();
            if prompt.is_empty() || prompt.len() > 8_000 {
                return Err(anyhow!(
                    "ask_question: prompt must contain 1–8000 characters"
                ));
            }
            if input.choices.len() > 12
                || input
                    .choices
                    .iter()
                    .any(|choice| choice.trim().is_empty() || choice.len() > 500)
            {
                return Err(anyhow!(
                    "ask_question: choices must contain at most 12 non-empty options of at most 500 characters"
                ));
            }
            const TASK_FALLBACK: &str = "Interactive question input is unavailable in this task execution. Ask the user this question in your final response, do not guess, and wait for their reply in the next task. Previous task conversations are included in your history. Do not call ask_question again for this question.";
            if self.question_channel_closed || question_rx.is_closed() {
                self.question_channel_closed = true;
                self.record_observation(name, &format!("{TASK_FALLBACK}\nQuestion: {prompt}"));
                return Ok(());
            }
            let question_id = uuid::Uuid::new_v4().to_string();
            tx.send(AgentEvent::QuestionRequired {
                question_id: question_id.clone(),
                prompt: prompt.to_owned(),
                choices: input.choices,
            })
            .await?;

            let answer = loop {
                let response = tokio::select! {
                    _ = cancel.cancelled() => return Ok(()),
                    response = question_rx.recv() => match response {
                        Some(response) => response,
                        None => {
                            self.question_channel_closed = true;
                            self.record_observation(name, &format!("{TASK_FALLBACK}\nQuestion: {prompt}"));
                            return Ok(());
                        }
                    },
                };
                if response.question_id == question_id {
                    if cancel.is_cancelled() {
                        return Ok(());
                    }
                    let answer = response.answer.trim();
                    if answer.is_empty() || answer.len() > 8_000 {
                        return Err(anyhow!(
                            "ask_question: answer must contain 1–8000 characters"
                        ));
                    }
                    break answer.to_owned();
                }
                tracing::debug!(received = %response.question_id, expected = %question_id, "discarding stale question answer");
            };
            if cancel.is_cancelled() {
                return Ok(());
            }
            self.record_observation(name, &answer);
            return Ok(());
        }

        // `/plan` promises that nothing changes, including after approval.
        if (self.plan_only || mode == safety::ExecutionMode::Plan)
            && (name == "run_command" || !self.tools.is_read_only(name))
        {
            let message =
                format!("Cannot execute '{name}' during a plan-only request. Propose a plan.");
            tx.send(AgentEvent::Error(message.clone())).await?;
            self.record_observation(name, &message);
            return Ok(());
        }

        // Luma-scoped tools address Luma's own storage and enforce their own
        // root and symlink checks; their paths are not workspace paths.
        if let Some(root) = &self.workspace_root
            && !self.tools.capabilities(name).luma_scoped
            && let Err(error) = validate_agent_tool_paths(root, name, input)
        {
            let message = format!(
                "Failed to run tool\n{name}: workspace policy denied this operation: {error}"
            );
            tx.send(AgentEvent::Error(message.clone())).await?;
            self.record_observation(name, &message);
            return Ok(());
        }

        if !self.lease_workspace_for(name, tx, cancel).await? {
            return Ok(());
        }

        tx.send(AgentEvent::Status {
            state: AgentStatus::Doing,
        })
        .await?;
        let display = Self::format_tool_display(name, input);

        let mut tool_diff = None;
        if matches!(name, "write_file" | "patch_file") {
            let (path, diff) = match preview_file_change(name, input) {
                Ok(preview) => preview,
                Err(error) => {
                    let message = format!("Failed to run tool\n{name}: {error}");
                    tx.send(AgentEvent::Error(message.clone())).await?;
                    self.record_observation(name, &message);
                    return Ok(());
                }
            };
            if name == "patch_file" {
                tool_diff = Some(diff.clone());
            }
            tx.send(AgentEvent::ChangePreview {
                path: path.clone(),
                diff,
            })
            .await?;
            let allowed = match self
                .permission_profile
                .decide(name, self.tools.capabilities(name))
            {
                PermissionDecision::Allow => {
                    self.approve_tool_for_mode(name, input, mode, tx, cancel, confirmation_rx)
                        .await?
                }
                PermissionDecision::Deny => {
                    self.record_not_approved(name, &path, POLICY_DENIED_EDIT);
                    return Ok(());
                }
                PermissionDecision::RequireApproval => {
                    self.approve_tool_for_mode(name, input, mode, tx, cancel, confirmation_rx)
                        .await?
                }
            };
            if !allowed {
                self.record_not_approved(name, &path, USER_DENIED);
                return Ok(());
            }
        } else {
            // HTTP requests other than the dedicated read-only web tools are
            // treated as side effects and always go through approval.
            match self
                .permission_profile
                .decide(name, self.tools.capabilities(name))
            {
                PermissionDecision::Allow => {
                    if !self
                        .approve_tool_for_mode(name, input, mode, tx, cancel, confirmation_rx)
                        .await?
                    {
                        self.record_not_approved(name, &display, USER_DENIED);
                        return Ok(());
                    }
                }
                PermissionDecision::Deny => {
                    let message = format!(
                        "Failed to run tool\n{name}: permission policy denied this operation."
                    );
                    tx.send(AgentEvent::Error(message.clone())).await?;
                    self.record_observation(name, &message);
                    return Ok(());
                }
                PermissionDecision::RequireApproval => {
                    if !self
                        .approve_tool_for_mode(name, input, mode, tx, cancel, confirmation_rx)
                        .await?
                    {
                        self.record_not_approved(name, &display, USER_DENIED);
                        return Ok(());
                    }
                }
            }
        }

        tx.send(AgentEvent::ToolStarted {
            name: name.to_owned(),
            input: display.clone(),
        })
        .await?;
        if cancel.is_cancelled() {
            tx.send(AgentEvent::ToolFinished {
                name: name.to_owned(),
                duration_ms: 0,
                failed: true,
                diff: None,
                output: None,
                error: None,
            })
            .await?;
            return Ok(());
        }

        let started = Instant::now();
        let execution = if name == "run_command" {
            let command = input.trim().to_owned();
            tokio::select! {
                _ = cancel.cancelled() => {
                    tx.send(AgentEvent::ToolFinished {
                        name: name.to_owned(),
                        duration_ms: started.elapsed().as_millis() as u64,
                        failed: true,
                        diff: None,
                        output: None,
                        error: None,
                    }).await?;
                    return Ok(());
                },
                result = tokio::time::timeout(
                    std::time::Duration::from_secs(120),
                    crate::tools::shell::run_process(command),
                ) => match result {
                    Ok(output) => Ok(output),
                    Err(_) => Err(anyhow!("command timed out after 120s and was terminated")),
                }
            }
        } else {
            self.tools.execute(name, input.trim())
        };

        let (result, failed) = match execution {
            Ok(result) => (result, false),
            Err(error) => {
                let message = format!("Failed to run tool\n{name}: {error}");
                tx.send(AgentEvent::ToolFinished {
                    name: name.to_owned(),
                    duration_ms: started.elapsed().as_millis() as u64,
                    failed: true,
                    diff: None,
                    output: None,
                    error: Some(crate::event::display_excerpt(&format!("{error:#}"))),
                })
                .await?;
                tx.send(AgentEvent::Error(message.clone())).await?;
                self.record_observation(name, &message);
                return Ok(());
            }
        };

        if cancel.is_cancelled() {
            tx.send(AgentEvent::ToolFinished {
                name: name.to_owned(),
                duration_ms: started.elapsed().as_millis() as u64,
                failed: true,
                diff: None,
                output: None,
                error: None,
            })
            .await?;
            return Ok(());
        }
        tx.send(AgentEvent::ToolFinished {
            name: name.to_owned(),
            duration_ms: started.elapsed().as_millis() as u64,
            failed,
            diff: tool_diff,
            output: Some(crate::event::display_excerpt(&result)),
            error: None,
        })
        .await?;
        self.record_observation(name, &result);
        if let Some(checkpoint) = self.checkpoint.as_mut() {
            checkpoint
                .completed_actions
                .push(format!("{name}: {display}"));
        }
        self.save_checkpoint();
        Ok(())
    }

    async fn approve_tool_for_mode(
        &self,
        name: &str,
        input: &str,
        mode: safety::ExecutionMode,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        confirmation_rx: &mut Receiver<Confirmation>,
    ) -> Result<bool> {
        if cancel.is_cancelled() {
            return Ok(false);
        }
        match mode {
            safety::ExecutionMode::Yolo => {
                if name == "run_command" && safety::is_critical(input.trim()) {
                    tx.send(AgentEvent::SystemMessage(
                        "YOLO mode blocked a dangerous shell command.".into(),
                    ))
                    .await?;
                    Ok(false)
                } else {
                    Ok(true)
                }
            }
            safety::ExecutionMode::Auto => {
                if self.auto_mode_clears_tool(name, input, tx, cancel).await? {
                    Ok(true)
                } else {
                    self.request_confirmation(name, input, tx, cancel, confirmation_rx)
                        .await
                }
            }
            safety::ExecutionMode::Normal | safety::ExecutionMode::Plan => {
                if mode == safety::ExecutionMode::Plan && self.tools.is_read_only(name) {
                    Ok(true)
                } else {
                    self.request_confirmation(name, input, tx, cancel, confirmation_rx)
                        .await
                }
            }
        }
    }

    async fn auto_mode_clears_tool(
        &self,
        name: &str,
        input: &str,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
    ) -> Result<bool> {
        if cancel.is_cancelled() {
            return Ok(false);
        }
        if name == "run_command" {
            return self.auto_mode_clears(input.trim(), tx, cancel).await;
        }
        if self.tools.is_read_only(name) {
            tx.send(AgentEvent::SystemMessage(format!(
                "Auto mode approved read-only tool: {name}."
            )))
            .await?;
            return Ok(true);
        }
        let (instructions, request) = safety::tool_judge_prompt(name, input);
        let messages = vec![
            Message {
                role: MessageRole::System,
                content: instructions.into(),
            },
            Message {
                role: MessageRole::User,
                content: request,
            },
        ];
        let verdict = async {
            let mut stream = self
                .model
                .stream(CompletionRequest {
                    messages,
                    tools: vec![],
                })
                .await
                .ok()?;
            let mut reply = String::new();
            while let Some(chunk) = stream.next().await {
                reply.push_str(&chunk.ok()?);
                if reply.len() > 2_000 {
                    return None;
                }
            }
            safety::parse_judgement(&reply)
        };
        let judgement = tokio::select! {
            _ = cancel.cancelled() => return Ok(false),
            result = tokio::time::timeout(JUDGE_TIMEOUT, verdict) => result.ok().flatten(),
        };
        if cancel.is_cancelled() {
            return Ok(false);
        }
        let approved = judgement.as_ref().is_some_and(|verdict| verdict.safe)
            && self.auto_mode.mode() == safety::ExecutionMode::Auto;
        let note = match judgement {
            Some(verdict) if approved => format!("Auto mode approved {name}: {}", verdict.reason),
            Some(verdict) => format!("Auto mode rejected {name}: {}", verdict.reason),
            None => format!("Auto mode could not verify {name}; asking for approval."),
        };
        tx.send(AgentEvent::SystemMessage(note)).await?;
        Ok(approved)
    }

    /// Tells later turns that an action was refused, so the model neither
    /// assumes it ran nor simply tries it again.
    fn record_not_approved(&mut self, tool: &str, what: &str, why: &str) {
        self.record_observation(tool, &format!("Not approved: {what} was not run. {why}"));
    }

    fn record_observation(&mut self, tool: &str, result: &str) {
        let observation = format!(
            "Observation from `{}`:\n{}",
            tool,
            compact_tool_output(result)
        );
        self.context
            .add(MessageRole::Observation, observation.clone());
        self.history.messages.push(HistoryMessage {
            role: "observation".into(),
            content: observation.clone(),
        });
        if let Err(error) = self.history.save() {
            tracing::warn!(%error, "could not persist tool observation in history");
        }
        if let Some(checkpoint) = self.checkpoint.as_mut() {
            checkpoint.observations.push(observation);
        }
        self.save_checkpoint();
    }

    fn save_checkpoint(&self) {
        if let Some(checkpoint) = &self.checkpoint {
            let mut checkpoint = checkpoint.clone();
            checkpoint.updated_at = checkpoint_now();
            if let Err(error) = crate::tasks::save(&checkpoint) {
                tracing::warn!(%error, "could not save task checkpoint");
            }
        }
    }

    fn interrupt_checkpoint(&mut self) {
        if let Some(checkpoint) = self.checkpoint.as_mut() {
            checkpoint.status = crate::tasks::TaskStatus::Interrupted;
        }
        self.save_checkpoint();
    }

    fn complete_checkpoint(&mut self) {
        if let Some(checkpoint) = self.checkpoint.as_mut()
            && checkpoint.status == crate::tasks::TaskStatus::InProgress
        {
            checkpoint.status = crate::tasks::TaskStatus::Completed;
        }
        self.save_checkpoint();
    }

    fn finish_checkpoint(&mut self, cancel: &CancellationToken) {
        if cancel.is_cancelled() {
            self.interrupt_checkpoint();
        } else {
            self.complete_checkpoint();
        }
    }

    /// Whether auto mode lets `command` run without asking. Any doubt,
    /// error or timeout is a no.
    async fn auto_mode_clears(
        &self,
        command: &str,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
    ) -> Result<bool> {
        let (cleared, note) = match safety::classify(command) {
            // Routine reads would only add noise to the transcript.
            safety::Verdict::ReadOnly => return Ok(true),
            safety::Verdict::Risky(reason) => (false, reason),
            safety::Verdict::Unsure => match self.judge_command(command, cancel).await {
                Some(judgement) => (judgement.safe, judgement.reason),
                None => (false, "the safety check didn't give a clear answer".into()),
            },
        };
        if cancel.is_cancelled() {
            return Ok(false);
        }
        // The user may have switched auto mode off while the model was judging.
        let cleared = cleared && self.auto_mode.is_on();
        let note = match (cleared, note.is_empty()) {
            (true, true) => "Auto mode judged this command safe.".to_owned(),
            (true, false) => format!("Auto mode judged this command safe: {note}"),
            (false, true) => "Auto mode is asking you first.".to_owned(),
            (false, false) => format!("Auto mode is asking you first: {note}"),
        };
        tx.send(AgentEvent::SystemMessage(note)).await?;
        Ok(cleared)
    }

    /// Asks the model about one command. It sees only the command and the
    /// workspace path, so earlier tool output cannot argue for it.
    async fn judge_command(
        &self,
        command: &str,
        cancel: &CancellationToken,
    ) -> Option<safety::Judgement> {
        if command.len() > MAX_JUDGED_COMMAND {
            return None;
        }
        let workspace = self
            .workspace_root
            .clone()
            .or_else(|| std::env::current_dir().ok())?;
        let (instructions, request) =
            safety::judge_prompt(&workspace.display().to_string(), command);
        let messages = vec![
            Message {
                role: MessageRole::System,
                content: instructions.into(),
            },
            Message {
                role: MessageRole::User,
                content: request,
            },
        ];
        let verdict = async {
            let mut stream = self
                .model
                .stream(CompletionRequest {
                    messages,
                    tools: vec![],
                })
                .await
                .ok()?;
            let mut reply = String::new();
            while let Some(chunk) = stream.next().await {
                reply.push_str(&chunk.ok()?);
                if reply.len() > 2_000 {
                    return None;
                }
            }
            safety::parse_judgement(&reply)
        };
        tokio::select! {
            _ = cancel.cancelled() => None,
            verdict = tokio::time::timeout(JUDGE_TIMEOUT, verdict) => verdict.ok().flatten(),
        }
    }

    async fn request_confirmation(
        &self,
        name: &str,
        input: &str,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        confirmation_rx: &mut Receiver<Confirmation>,
    ) -> Result<bool> {
        // A rejection that lost the race with its own cancellation is still
        // queued. Nothing can have answered this request yet, because it has
        // not been announced.
        while confirmation_rx.try_recv().is_ok() {}

        tx.send(AgentEvent::ConfirmationRequired {
            name: name.to_owned(),
            input: input.to_owned(),
        })
        .await?;

        let confirmation = tokio::select! {
            // A cancelled request is never allowed to run, even if an approval
            // arrived at the same moment.
            biased;

            _ = cancel.cancelled() => {
                return Ok(false);
            }

            result = confirmation_rx.recv() => {
                result.ok_or_else(|| {
                    anyhow!("Confirmation channel closed")
                })?
            }
        };

        match confirmation {
            Confirmation::Allow => Ok(true),

            Confirmation::Deny => {
                tx.send(AgentEvent::SystemMessage(format!("Skipped {}.", name)))
                    .await?;

                Ok(false)
            }
        }
    }

    fn format_tool_display(name: &str, input: &str) -> String {
        match name {
            "read_file" => {
                format!("read_file → {}", input)
            }

            "write_file" | "patch_file" => match serde_json::from_str::<serde_json::Value>(input) {
                Ok(json) => {
                    let path = json
                        .get("path")
                        .and_then(|value| value.as_str())
                        .unwrap_or("?");

                    format!("{} → {}", name, path)
                }

                Err(_) => {
                    format!("{} → invalid JSON", name)
                }
            },

            "run_command" => {
                format!("run_command → {}", input)
            }

            _ => {
                format!("{} {}", name, input)
            }
        }
    }

    // ========================================================================
    // Workspace detection
    // ========================================================================

    fn needs_workspace(&self, input: &str) -> bool {
        let input = input.trim().to_lowercase();

        if input.is_empty() {
            return false;
        }

        if Self::contains_path_reference(&input) {
            return true;
        }

        const FILE_ACTIONS: &[&str] = &[
            "read", "open", "edit", "modify", "change", "update", "rewrite", "refactor", "rename",
            "move", "delete", "remove", "create", "write", "patch", "fix", "replace", "add",
        ];

        const FILE_TARGETS: &[&str] = &[
            "file",
            "files",
            "code",
            "source",
            "source code",
            "implementation",
            "function",
            "method",
            "class",
            "module",
            "struct",
            "enum",
            "trait",
            "variable",
            "config",
            "configuration",
            "script",
        ];

        if Self::contains_action_target(&input, FILE_ACTIONS, FILE_TARGETS) {
            return true;
        }

        const WORKSPACE_TERMS: &[&str] = &[
            "workspace",
            "project",
            "repository",
            "repo",
            "codebase",
            "code base",
            "current project",
            "this project",
            "my project",
            "my code",
            "this code",
            "current code",
            "working directory",
            "directory",
            "folder",
            "file tree",
            "project tree",
            "project structure",
            "directory structure",
            "project layout",
            "codebase structure",
        ];

        if Self::contains_any(&input, WORKSPACE_TERMS) {
            return true;
        }

        const INSPECTION_PATTERNS: &[&str] = &[
            "search for ",
            "search ",
            "find ",
            "where is ",
            "locate ",
            "show me the files",
            "show the files",
            "show files",
            "list the files",
            "list files",
            "list the directory",
            "list directory",
            "show the directory",
            "show directory",
            "what files",
            "which files",
            "find the file",
            "find files",
            "find where",
            "search the code",
            "search my code",
            "search the project",
            "search the repository",
            "look through the code",
            "look through my code",
            "look through the project",
            "browse the project",
            "explore the project",
            "inspect the project",
            "inspect the code",
            "inspect my code",
            "what's in this project",
            "what is in this project",
            "what's in the project",
            "what is in the project",
            "how is this project structured",
            "how is the project structured",
        ];

        if Self::contains_any(&input, INSPECTION_PATTERNS) {
            return true;
        }

        const WORKSPACE_OPERATIONS: &[&str] = &[
            "build this",
            "build the project",
            "build my project",
            "compile this",
            "compile the project",
            "run the tests",
            "run tests",
            "test this",
            "test the project",
            "run the project",
            "run this project",
            "start the project",
            "launch the project",
            "lint the project",
            "format the project",
            "format this project",
            "check the project",
            "check my code",
            "debug this",
            "debug the project",
            "debug my code",
            "why does this fail",
            "why is this failing",
            "why doesn't this work",
            "why does this not work",
            "fix this error",
            "fix this bug",
            "fix the error",
            "fix the bug",
        ];

        if Self::contains_any(&input, WORKSPACE_OPERATIONS) {
            return true;
        }

        const TOOL_COMMANDS: &[&str] = &[
            "cargo ",
            "cargo",
            "npm ",
            "npm",
            "pnpm ",
            "pnpm",
            "yarn ",
            "yarn",
            "bun ",
            "bun",
            "python ",
            "pytest ",
            "pip ",
            "poetry ",
            "uv ",
            "go ",
            "go test",
            "go build",
            "cmake ",
            "make ",
            "swift ",
            "xcodebuild ",
            "dotnet ",
            "gradle ",
            "mvn ",
        ];

        Self::contains_any(&input, TOOL_COMMANDS)
    }

    fn contains_any(input: &str, terms: &[&str]) -> bool {
        terms.iter().any(|term| input.contains(term))
    }

    fn contains_action_target(input: &str, actions: &[&str], targets: &[&str]) -> bool {
        actions.iter().any(|action| {
            targets.iter().any(|target| {
                input.contains(&format!("{action} {target}"))
                    || input.contains(&format!("{action} the {target}"))
                    || input.contains(&format!("{action} my {target}"))
                    || input.contains(&format!("{action} this {target}"))
            })
        })
    }

    fn contains_path_reference(input: &str) -> bool {
        if input.contains('/') {
            return true;
        }

        if input.contains("~/") {
            return true;
        }

        const EXTENSIONS: &[&str] = &[
            ".rs", ".py", ".js", ".jsx", ".ts", ".tsx", ".go", ".java", ".kt", ".swift", ".c",
            ".h", ".cpp", ".hpp", ".cc", ".zig", ".lua", ".rb", ".php", ".cs", ".fs", ".fsx",
            ".dart", ".vue", ".svelte", ".html", ".css", ".scss", ".json", ".toml", ".yaml",
            ".yml", ".xml", ".md", ".txt", ".lock",
        ];

        EXTENSIONS.iter().any(|ext| input.contains(ext))
    }

    // ========================================================================
    // Inspection
    // ========================================================================

    async fn initialize_workspace(
        &mut self,
        tx: &Sender<AgentEvent>,
        cancel: &CancellationToken,
        confirmation_rx: &mut Receiver<Confirmation>,
        question_rx: &mut Receiver<QuestionAnswer>,
    ) -> Result<()> {
        self.execute_tool(
            "list_directory",
            ".",
            tx,
            cancel,
            confirmation_rx,
            question_rx,
        )
        .await?;

        let (project, language, important_files) = self.detect_project();

        let structure = self.directory_structure();

        let galaxy = format!(
            "# GALAXY.md\n\n\
             Generated by Luma.\n\n\
             ## Project\n\n\
             {}\n\n\
             ## Language\n\n\
             {}\n\n\
             ## Important Files\n\n\
             {}\n\n\
             ## Structure\n\n\
             {}\n\n\
             ## Notes\n\n\
             This file is Luma's workspace memory.\n\n\
             Update it when major architecture changes happen.\n",
            project,
            language,
            if important_files.is_empty() {
                "No important files detected.".to_owned()
            } else {
                important_files.join("\n")
            },
            structure,
        );

        let input = serde_json::json!({
            "path": "GALAXY.md",
            "content": galaxy,
        });

        self.execute_tool(
            "write_file",
            &input.to_string(),
            tx,
            cancel,
            confirmation_rx,
            question_rx,
        )
        .await?;

        self.context.add(
            MessageRole::System,
            format!("Updated GALAXY.md workspace memory:\n\n{}", galaxy),
        );

        Ok(())
    }

    fn detect_project(&self) -> (String, String, Vec<String>) {
        let mut project = "Unknown project".to_owned();
        let mut language = "Unknown".to_owned();
        let mut files = Vec::new();

        if Path::new("Cargo.toml").exists() {
            language = "Rust".into();
            files.push("Cargo.toml".into());

            if let Ok(content) = std::fs::read_to_string("Cargo.toml") {
                for line in content.lines() {
                    let Some(name) = line.strip_prefix("name =") else {
                        continue;
                    };

                    project = name.replace('"', "").trim().to_owned();
                    break;
                }
            }
        }

        if Path::new("package.json").exists() {
            language = "JavaScript / TypeScript".into();
            files.push("package.json".into());
        }

        if Path::new("pyproject.toml").exists() || Path::new("requirements.txt").exists() {
            language = "Python".into();

            if Path::new("pyproject.toml").exists() {
                files.push("pyproject.toml".into());
            }

            if Path::new("requirements.txt").exists() {
                files.push("requirements.txt".into());
            }
        }

        if language == "Unknown"
            && let Ok(entries) = std::fs::read_dir(".")
        {
            for entry in entries.filter_map(Result::ok) {
                let name = entry.file_name().to_string_lossy().into_owned();
                let detected = crate::workspace::language::detect_from_file(&name);
                if detected != crate::workspace::language::ProgrammingLanguage::Unknown {
                    language = format!("{detected:?}");
                    break;
                }
            }
        }

        (project, language, files)
    }

    fn directory_structure(&self) -> String {
        std::fs::read_dir(".")
            .map(|entries| {
                entries
                    .filter_map(Result::ok)
                    .filter_map(|entry| entry.file_name().into_string().ok())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_else(|_| "Unable to inspect.".into())
    }
}

// ============================================================================
// Output compaction
// ============================================================================

/// Make tool output suitable for another LLM.
///
/// This is deliberately separate from the actual tool output shown in the UI.
/// The react generally does not need every byte of a compiler log or file.
fn compact_tool_output(result: &str) -> String {
    truncate_text(result, MAX_TOOL_OBSERVATION)
}

/// UTF-8-safe truncation.
///
/// Never slice a String by byte index because that can split a UTF-8
/// character and panic.
fn truncate_text(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }

    let mut output = String::with_capacity(max_chars + 64);

    for ch in text.chars().take(max_chars) {
        output.push(ch);
    }

    output.push_str("\n\n[output truncated by Luma]");

    output
}

// ============================================================================
// Helpers
// ============================================================================
