//! The only messages the interface may send to Core.

use std::time::Duration;

/// Messages that expect no reply.
pub const SEND_ONLY: [&str; 5] = [
    "get_session",
    "prompt",
    "confirm",
    "answer_question",
    "cancel",
];

/// The reply type for a request, and how long to wait for it.
pub fn reply_for(message_type: &str) -> Option<(&'static str, Duration)> {
    let reply = match message_type {
        "history_list" => "history_list",
        "get_commands" => "commands",
        "run_command" => "command_output",
        "agents_list" => "agents",
        "agent_create" | "agent_update" | "agent_set_status" => "agent_saved",
        "agent_delete" => "agent_deleted",
        "tasks_list" => "tasks",
        "task_create"
        | "task_cancel"
        | "task_steer"
        | "task_answer_question"
        | "task_retry"
        | "task_rename" => "task_saved",
        "task_delete" => "task_deleted",
        "task_actions_list" => "task_actions",
        "task_actions_reconcile" => "task_actions_reconciled",
        "events_since" => "runtime_events",
        "usage_summary" => "usage_summary",
        "runtime_subscribe" => "runtime_subscribed",
        "browser_view" | "browser_take_control" | "browser_release" | "browser_clear" => {
            "browser_view"
        }
        "groups_list" | "group_create" | "group_delete" => "groups",
        "group_post" | "group_transcript" => "group_transcript",
        "agent_presence_list" => "agent_presence",
        "plugins_list" => "plugins",
        "plugin_install" | "plugin_set_enabled" => "plugin_saved",
        "plugin_uninstall" => "plugin_deleted",
        "mcp_list" => "mcp_servers",
        "mcp_catalog" => "mcp_catalog_result",
        "mcp_catalog_install"
        | "mcp_add_stdio"
        | "mcp_add_http"
        | "mcp_set_enabled"
        | "mcp_update"
        | "mcp_sign_in"
        | "mcp_sign_out" => "mcp_saved",
        "mcp_remove" => "mcp_deleted",
        "approvals_list" => "approvals",
        "approval_resolve" => "approval_resolved",
        "memory_list" => "memory",
        "memory_add" => "memory_saved",
        "memory_delete" => "memory_deleted",
        "schedules_list" | "check_in_set" => "schedules",
        "schedule_create" | "schedule_set_enabled" => "schedule_saved",
        "schedule_delete" => "schedule_deleted",
        "event_triggers_list" => "event_triggers",
        "event_trigger_create" | "event_trigger_set_enabled" => "event_trigger_saved",
        "event_trigger_delete" => "event_trigger_deleted",
        "get_providers" => "providers",
        "get_models" => "models",
        "get_setup_config" => "setup_config",
        "save_setup_config" => "setup_saved",
        "set_model" | "set_session_model" => "model_changed",
        _ => return None,
    };
    let seconds = match message_type {
        // Opening and closing a real window takes longer than an ordinary request.
        "browser_take_control" => 60,
        "browser_release" | "browser_clear" => 30,
        // Core allows the download 15 seconds before using its saved copy.
        "mcp_catalog" => 25,
        // The user signs in in the browser; Core gives up after five minutes.
        "mcp_sign_in" => 320,
        // Provider calls can be slow, especially for cold local models.
        "get_models" | "set_model" | "set_session_model" => 60,
        _ => 10,
    };
    Some((reply, Duration::from_secs(seconds)))
}
