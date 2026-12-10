//! Lets a Teammate suggest an action for the user to approve.

use anyhow::{Context, Result};
use serde::Deserialize;

use crate::notifications::Priority;
use crate::proposals::NewProposal;
use crate::runtime::RuntimeStore;

use super::Tool;

pub struct ProposeAction {
    store: RuntimeStore,
    agent_id: String,
    task_id: String,
    from_outside_event: bool,
}

impl ProposeAction {
    pub fn new(
        store: RuntimeStore,
        agent_id: impl Into<String>,
        task_id: impl Into<String>,
        from_outside_event: bool,
    ) -> Self {
        Self {
            store,
            agent_id: agent_id.into(),
            task_id: task_id.into(),
            from_outside_event,
        }
    }
}

#[derive(Deserialize)]
struct ProposeInput {
    title: String,
    reason: String,
    action: String,
    #[serde(default)]
    priority: Option<Priority>,
    #[serde(default)]
    dedup_key: Option<String>,
}

impl Tool for ProposeAction {
    fn name(&self) -> &str {
        "propose_action"
    }

    // Only records a suggestion and notifies the user; nothing runs until
    // the user accepts it.
    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Suggest something for the user to approve instead of doing it yourself, for example a fix you found in a background run. Nothing happens until the user accepts; then \"action\" becomes your next task, run with your normal permissions. Write action as a complete, self-contained request. Use dedup_key for a suggestion you might repeat (the same open suggestion is updated, not repeated). priority: low, normal (default) or high. Input JSON: {\"title\":\"Fix flaky network test\",\"reason\":\"CI failed twice in tests/net.rs because of a fixed port.\",\"action\":\"Make tests/net.rs pick a free port, then run cargo test net.\",\"priority\":\"normal\",\"dedup_key\":\"flaky-net-test\"}."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: ProposeInput =
            serde_json::from_str(input).context("propose_action: invalid JSON input")?;
        let proposal = self.store.propose(NewProposal {
            agent_id: &self.agent_id,
            origin_task_id: Some(&self.task_id),
            title: &input.title,
            reason: &input.reason,
            action: &input.action,
            priority: input
                .priority
                .unwrap_or(crate::notifications::Priority::Normal),
            dedup_key: input.dedup_key.as_deref(),
            from_outside_event: self.from_outside_event,
        })?;
        Ok(format!(
            "Suggested \"{}\" ({}). The user was notified and decides whether it runs; don't do it yourself in this run.",
            proposal.title, proposal.id
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{AgentConfiguration, AgentKind, PermissionDecision};
    use crate::tools::delegation::{CreateMonitor, ListMonitors, StopMonitor};

    fn teammate(store: &RuntimeStore, workspace: &std::path::Path) -> String {
        let path = workspace.display().to_string();
        store
            .create_agent(
                "Ada",
                None,
                AgentKind::Teammates,
                AgentConfiguration {
                    workspace: Some(path.clone()),
                    allowed_workspaces: vec![path],
                    ..AgentConfiguration::default()
                },
            )
            .unwrap()
            .id
    }

    #[test]
    fn suggestions_are_allowed_even_in_capped_runs_and_change_nothing_until_accepted() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let workspace = std::env::temp_dir();
        let agent = teammate(&store, &workspace);
        let tool = ProposeAction::new(store.clone(), &agent, "task_origin", true);
        let capabilities = crate::tools::ToolCapabilities::of(&tool);
        let ceiling =
            crate::event_sources::external_ceiling(&crate::runtime::PermissionProfile::default());
        assert_eq!(
            ceiling.decide("propose_action", capabilities),
            PermissionDecision::Allow
        );
        assert!(!crate::lease::needs_workspace_lease(
            "propose_action",
            capabilities.read_only
        ));

        let reply = tool
            .execute(r#"{"title":"Bump serde","reason":"A fix landed upstream.","action":"Update serde and run the tests.","priority":"urgent"}"#)
            .unwrap();
        assert!(reply.contains("don't do it yourself"));
        let open = store.list_proposals(Some(&agent), false, 10).unwrap();
        assert_eq!(open.len(), 1);
        assert!(open[0].from_outside_event);
        assert_eq!(open[0].priority, crate::notifications::Priority::High);
        assert_eq!(open[0].origin_task_id.as_deref(), Some("task_origin"));
        assert!(store.list_tasks(Some(&agent), 10).unwrap().is_empty());
        assert!(
            tool.execute(r#"{"title":"","reason":"x","action":"y"}"#)
                .is_err()
        );
    }

    #[test]
    fn file_change_monitors_watch_the_workspace_and_stop_cleanly() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let workspace = std::env::temp_dir().join(format!("luma-monitor-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&workspace).unwrap();
        let workspace = workspace.canonicalize().unwrap();
        let agent = teammate(&store, &workspace);
        let create = CreateMonitor::new(store.clone(), &agent);
        let first: serde_json::Value = serde_json::from_str(
            &create
                .execute(r#"{"monitor_type":"security","on":"file_changes","paths":["*.rs"]}"#)
                .unwrap(),
        )
        .unwrap();
        create
            .execute(r#"{"monitor_type":"dependencies","on":"file_changes","paths":["Cargo.lock"],"cooldown_minutes":30}"#)
            .unwrap();
        // Both monitors share one watched folder, and no schedule was made.
        assert_eq!(store.list_event_sources(Some(&agent)).unwrap().len(), 1);
        assert!(store.list_schedules(Some(&agent)).unwrap().is_empty());
        let triggers = store.list_event_triggers(Some(&agent)).unwrap();
        assert_eq!(triggers.len(), 2);
        assert!(
            triggers
                .iter()
                .all(|trigger| trigger.prompt.contains("propose_action"))
        );
        let listed: serde_json::Value = serde_json::from_str(
            &ListMonitors::new(store.clone(), &agent)
                .execute("{}")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 2);

        // Outside the Teammate's workspaces: refused.
        assert!(
            create
                .execute(r#"{"monitor_type":"security","on":"file_changes","folder":"/"}"#)
                .is_err()
        );
        // Scheduled monitors still need an interval.
        assert!(create.execute(r#"{"monitor_type":"ci"}"#).is_err());

        let stop = StopMonitor::new(store.clone(), &agent);
        let id = first["monitor_id"].as_str().unwrap();
        stop.execute(&format!(r#"{{"monitor_id":"{id}"}}"#))
            .unwrap();
        assert_eq!(store.list_event_sources(Some(&agent)).unwrap().len(), 1);
        let last = store.list_event_triggers(Some(&agent)).unwrap()[0]
            .id
            .clone();
        stop.execute(&format!(r#"{{"monitor_id":"{last}"}}"#))
            .unwrap();
        // The folder is no longer watched once no monitor uses it.
        assert!(store.list_event_sources(Some(&agent)).unwrap().is_empty());
        assert!(stop.execute(r#"{"monitor_id":"trigger_missing"}"#).is_err());
    }
}
