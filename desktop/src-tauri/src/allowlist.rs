//! The only messages the interface may send to Core.

use std::time::Duration;

/// Messages that expect no reply.
pub const SEND_ONLY: [&str; 8] = [
    "get_session",
    "prompt",
    "confirm",
    "answer_question",
    "cancel",
    // Live voice controls act immediately and Core does not reply to them.
    "voice_session_mute",
    "voice_session_interrupt",
    "voice_download_cancel",
];

/// The reply type for a request, and how long to wait for it.
pub fn reply_for(message_type: &str) -> Option<(&'static str, Duration)> {
    let reply = match message_type {
        "history_list" => "history_list",
        "get_commands" => "commands",
        "run_command" => "command_output",
        "computer_request" => "computer_result",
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
        "task_approve" => "approval_resolved",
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
        | "mcp_update" => "mcp_saved",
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
        "notifications_list" => "notifications",
        "notifications_mark_read" => "notifications_marked",
        "notification_settings_get" | "notification_settings_save" => "notification_settings",
        "gateway_autostart" => "gateway_autostart",
        "event_sources_list" => "event_sources",
        "event_source_create" | "event_source_set_enabled" => "event_source_saved",
        "event_source_delete" => "event_source_deleted",
        "proposals_list" => "proposals",
        "proposal_resolve" => "proposal_resolved",
        "voice_config" | "voice_save_config" => "voice_config",
        "voice_devices" => "voice_devices",
        "voice_catalog" => "voice_catalog",
        "voice_downloads" => "voice_downloads",
        "voice_download_start" => "voice_download_started",
        "voice_transcribe" => "voice_transcription",
        "voice_synthesize" => "voice_synthesized",
        "voice_session_start" => "voice_session_started",
        "voice_session_stop" => "voice_session_stopped",
        _ => return None,
    };
    let seconds = match message_type {
        // Opening and closing a real window takes longer than an ordinary request.
        "browser_take_control" => 60,
        "browser_release" | "browser_clear" => 30,
        // Loading or unloading the launch agent goes through launchctl.
        "gateway_autostart" => 20,
        // Core allows the download 15 seconds before using its saved copy.
        "mcp_catalog" => 25,
        // Provider calls can be slow, especially for cold local models.
        "get_models" | "set_model" | "set_session_model" => 60,
        // Speech inference on a long recording or text runs on CPU.
        "voice_transcribe" | "voice_synthesize" => 120,
        // Starting a session loads the speech models.
        "voice_session_start" => 30,
        _ => 10,
    };
    Some((reply, Duration::from_secs(seconds)))
}
