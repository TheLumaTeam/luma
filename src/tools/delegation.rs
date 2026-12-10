//! Bounded delegation between persistent Teammates.

use anyhow::{Context, Result};
use serde::Deserialize;

use crate::runtime::{AgentKind, PermissionProfile, RuntimeStore, TaskStatus};

use super::Tool;

pub struct ListTeammates {
    store: RuntimeStore,
}

pub struct DelegateTask {
    store: RuntimeStore,
    parent_task_id: String,
    parent_agent_id: String,
    parent_permissions: PermissionProfile,
}

pub struct GetDelegatedTask {
    store: RuntimeStore,
    parent_agent_id: String,
    conversation_id: String,
}

pub struct ListDelegatedTasks {
    store: RuntimeStore,
    parent_agent_id: String,
    conversation_id: String,
}

pub struct CreateTeam {
    store: RuntimeStore,
}

pub struct ListTeams {
    store: RuntimeStore,
}

pub struct AddTeamMember {
    store: RuntimeStore,
}

pub struct AddTaskDependency {
    store: RuntimeStore,
    parent_task_id: String,
    parent_agent_id: String,
    conversation_id: String,
}

pub struct CreateMonitor {
    store: RuntimeStore,
    agent_id: String,
}

#[derive(Deserialize)]
struct DelegateInput {
    agent_id: String,
    task: String,
    #[serde(default)]
    workspace: Option<String>,
}

#[derive(Deserialize)]
struct ChildInput {
    task_id: String,
}

#[derive(Deserialize)]
struct CreateTeamInput {
    name: String,
    description: Option<String>,
}

#[derive(Deserialize)]
struct AddTeamMemberInput {
    team_id: String,
    agent_id: String,
    role: String,
}

#[derive(Deserialize)]
struct AddTaskDependencyInput {
    task_id: String,
    depends_on_task_id: String,
}

#[derive(Deserialize)]
struct CreateMonitorInput {
    monitor_type: String,
    /// "schedule" (default) or "file_changes".
    #[serde(default)]
    on: Option<String>,
    #[serde(default)]
    interval_seconds: Option<u64>,
    scope: Option<String>,
    /// For file_changes: the folder to watch; defaults to your workspace.
    #[serde(default)]
    folder: Option<String>,
    /// For file_changes: only changes to paths matching these globs count.
    #[serde(default)]
    paths: Vec<String>,
    /// For file_changes: minimum minutes between runs (default 10).
    #[serde(default)]
    cooldown_minutes: Option<u64>,
}

pub struct ListMonitors {
    store: RuntimeStore,
    agent_id: String,
}

pub struct StopMonitor {
    store: RuntimeStore,
    agent_id: String,
}

impl ListMonitors {
    pub fn new(store: RuntimeStore, agent_id: impl Into<String>) -> Self {
        Self {
            store,
            agent_id: agent_id.into(),
        }
    }
}

impl StopMonitor {
    pub fn new(store: RuntimeStore, agent_id: impl Into<String>) -> Self {
        Self {
            store,
            agent_id: agent_id.into(),
        }
    }
}

impl ListTeammates {
    pub fn new(store: RuntimeStore) -> Self {
        Self { store }
    }
}

impl DelegateTask {
    pub fn new(
        store: RuntimeStore,
        parent_task_id: impl Into<String>,
        parent_agent_id: impl Into<String>,
        parent_permissions: PermissionProfile,
    ) -> Self {
        Self {
            store,
            parent_task_id: parent_task_id.into(),
            parent_agent_id: parent_agent_id.into(),
            parent_permissions,
        }
    }
}

impl GetDelegatedTask {
    pub fn new(
        store: RuntimeStore,
        parent_agent_id: impl Into<String>,
        conversation_id: impl Into<String>,
    ) -> Self {
        Self {
            store,
            parent_agent_id: parent_agent_id.into(),
            conversation_id: conversation_id.into(),
        }
    }
}

impl ListDelegatedTasks {
    pub fn new(
        store: RuntimeStore,
        parent_agent_id: impl Into<String>,
        conversation_id: impl Into<String>,
    ) -> Self {
        Self {
            store,
            parent_agent_id: parent_agent_id.into(),
            conversation_id: conversation_id.into(),
        }
    }
}

impl CreateTeam {
    pub fn new(store: RuntimeStore) -> Self {
        Self { store }
    }
}

impl ListTeams {
    pub fn new(store: RuntimeStore) -> Self {
        Self { store }
    }
}

impl AddTeamMember {
    pub fn new(store: RuntimeStore) -> Self {
        Self { store }
    }
}

impl AddTaskDependency {
    pub fn new(
        store: RuntimeStore,
        parent_task_id: impl Into<String>,
        parent_agent_id: impl Into<String>,
        conversation_id: impl Into<String>,
    ) -> Self {
        Self {
            store,
            parent_task_id: parent_task_id.into(),
            parent_agent_id: parent_agent_id.into(),
            conversation_id: conversation_id.into(),
        }
    }
}

impl CreateMonitor {
    pub fn new(store: RuntimeStore, agent_id: impl Into<String>) -> Self {
        Self {
            store,
            agent_id: agent_id.into(),
        }
    }
}

impl Tool for CreateTeam {
    fn name(&self) -> &str {
        "create_team"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Create a persistent Team of Teammates. Teams have a shared purpose and named specialist roles. Input JSON: {\"name\":\"Game Engine Development\",\"description\":\"Build and review the engine\"}."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: CreateTeamInput =
            serde_json::from_str(input).context("create_team: invalid JSON input")?;
        Ok(serde_json::to_string_pretty(
            &self.store.create_team(&input.name, input.description)?,
        )?)
    }
}

impl Tool for ListTeams {
    fn name(&self) -> &str {
        "list_teams"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "List persistent Teams and their Teammate members, including each member's assigned role. Input JSON: {}."
    }

    fn execute(&self, _input: &str) -> Result<String> {
        let teams = self.store.list_teams()?;
        let mut result = Vec::with_capacity(teams.len());
        for team in teams {
            let members = self.store.list_team_members(&team.id)?;
            let members = members
                .into_iter()
                .map(|member| {
                    let agent = self.store.get_agent(&member.agent_id).ok().flatten();
                    serde_json::json!({
                        "agent_id": member.agent_id,
                        "name": agent.map(|agent| agent.name),
                        "role": member.role,
                    })
                })
                .collect::<Vec<_>>();
            result.push(serde_json::json!({
                "id": team.id,
                "name": team.name,
                "description": team.description,
                "members": members,
            }));
        }
        Ok(serde_json::to_string_pretty(&result)?)
    }
}

impl Tool for AddTeamMember {
    fn name(&self) -> &str {
        "add_team_member"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Add a Teammate to a Team or update its role. Input JSON: {\"team_id\":\"team ID\",\"agent_id\":\"teammate ID\",\"role\":\"Graphics Engineer\"}. Use list_teammates to discover IDs."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: AddTeamMemberInput =
            serde_json::from_str(input).context("add_team_member: invalid JSON input")?;
        Ok(serde_json::to_string_pretty(&self.store.add_team_member(
            &input.team_id,
            &input.agent_id,
            &input.role,
        )?)?)
    }
}

impl Tool for AddTaskDependency {
    fn name(&self) -> &str {
        "add_task_dependency"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Make one delegated task wait for another task in this conversation. The dependent task starts only after its prerequisite succeeds. Input JSON: {\"task_id\":\"dependent task ID\",\"depends_on_task_id\":\"prerequisite task ID\"}. Cycles are rejected."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: AddTaskDependencyInput =
            serde_json::from_str(input).context("add_task_dependency: invalid JSON input")?;
        let visible = self
            .store
            .list_conversation_child_tasks(&self.parent_agent_id, &self.conversation_id)?;
        let allowed =
            |id: &str| id == self.parent_task_id || visible.iter().any(|task| task.id == id);
        if !allowed(&input.task_id) || !allowed(&input.depends_on_task_id) {
            anyhow::bail!("both tasks must belong to the current Teammate conversation");
        }
        self.store
            .add_task_dependency(&input.task_id, &input.depends_on_task_id)?;
        Ok(serde_json::to_string_pretty(&serde_json::json!({
            "task_id": input.task_id,
            "depends_on_task_id": input.depends_on_task_id,
            "status": "dependency_added",
        }))?)
    }
}

impl CreateMonitor {
    /// A monitor that runs when files change: a workspace event source
    /// (reused if this Teammate already watches the folder) and a trigger.
    fn watch_files(
        &self,
        input: &CreateMonitorInput,
        title: &str,
        instructions: &str,
    ) -> Result<String> {
        use crate::event_sources::{FILES_CHANGED, SourceKind};
        let agent = self
            .store
            .get_agent(&self.agent_id)?
            .ok_or_else(|| anyhow::anyhow!("agent not found"))?;
        let folder = input
            .folder
            .clone()
            .or(agent.configuration.workspace.clone())
            .ok_or_else(|| anyhow::anyhow!("you have no workspace; give a folder to watch"))?;
        let canonical = std::path::Path::new(&folder)
            .canonicalize()
            .with_context(|| format!("folder does not exist: {folder}"))?
            .display()
            .to_string();
        let source = match self
            .store
            .list_event_sources(Some(&self.agent_id))?
            .into_iter()
            .find(|source| {
                source.kind == SourceKind::Workspace
                    && source.workspace.as_deref() == Some(canonical.as_str())
            }) {
            Some(source) => source,
            None => {
                let name = std::path::Path::new(&canonical).file_name().map_or_else(
                    || canonical.clone(),
                    |name| name.to_string_lossy().into_owned(),
                );
                self.store
                    .create_event_source(
                        &self.agent_id,
                        SourceKind::Workspace,
                        &format!("Files in {name}"),
                        Some(&canonical),
                    )?
                    .source
            }
        };
        let cooldown = input.cooldown_minutes.unwrap_or(10).clamp(1, 1_440);
        let prompt = format!(
            "Run the {title} monitor on the files that just changed.\n\n{instructions}\n\nLook only at what changed. If something should be fixed or changed, don't do it: suggest it with propose_action. If there is nothing the user needs to know, say so briefly."
        );
        let trigger = self.store.create_event_trigger_with(
            &self.agent_id,
            title,
            &prompt,
            FILES_CHANGED,
            cooldown * 60,
            Some(&source.id),
            &input.paths,
        )?;
        Ok(serde_json::to_string_pretty(&serde_json::json!({
            "monitor_id": trigger.id,
            "title": trigger.title,
            "folder": source.workspace,
            "paths": trigger.path_filter,
            "cooldown_minutes": cooldown,
            "status": "watching for file changes",
        }))?)
    }
}

impl Tool for ListMonitors {
    fn name(&self) -> &str {
        "list_monitors"
    }

    fn is_read_only(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "List your monitors that run when files change or webhooks arrive, with their IDs for stop_monitor. Scheduled monitors are listed by list_scheduled_tasks. Input JSON: {}."
    }

    fn execute(&self, _input: &str) -> Result<String> {
        let sources = self.store.list_event_sources(Some(&self.agent_id))?;
        let monitors = self
            .store
            .list_event_triggers(Some(&self.agent_id))?
            .into_iter()
            .filter(|trigger| trigger.source_id.is_some())
            .map(|trigger| {
                let source = sources
                    .iter()
                    .find(|source| Some(&source.id) == trigger.source_id.as_ref());
                serde_json::json!({
                    "monitor_id": trigger.id,
                    "title": trigger.title,
                    "on": trigger.event_type,
                    "source": source.map(|source| source.title.clone()),
                    "folder": source.and_then(|source| source.workspace.clone()),
                    "paths": trigger.path_filter,
                    "enabled": trigger.enabled,
                    "source_error": source.and_then(|source| source.error.clone()),
                })
            })
            .collect::<Vec<_>>();
        Ok(serde_json::to_string_pretty(&monitors)?)
    }
}

impl Tool for StopMonitor {
    fn name(&self) -> &str {
        "stop_monitor"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Stop one of your file-change or webhook monitors. A folder nothing watches anymore is no longer watched. Input JSON: {\"monitor_id\":\"trigger_...\"}."
    }

    fn execute(&self, input: &str) -> Result<String> {
        #[derive(Deserialize)]
        struct StopInput {
            monitor_id: String,
        }
        let input: StopInput =
            serde_json::from_str(input).context("stop_monitor: invalid JSON input")?;
        let trigger = self
            .store
            .list_event_triggers(Some(&self.agent_id))?
            .into_iter()
            .find(|trigger| trigger.id == input.monitor_id && trigger.source_id.is_some())
            .ok_or_else(|| anyhow::anyhow!("you have no monitor {}", input.monitor_id))?;
        self.store.delete_event_trigger(&trigger.id)?;
        // Stop watching a folder no trigger uses. Webhooks stay: their
        // senders were configured by the user.
        if let Some(source_id) = trigger.source_id.as_deref() {
            let unused = !self
                .store
                .list_event_triggers(Some(&self.agent_id))?
                .iter()
                .any(|other| other.source_id.as_deref() == Some(source_id));
            if unused
                && self
                    .store
                    .get_event_source(source_id)?
                    .is_some_and(|source| {
                        source.kind == crate::event_sources::SourceKind::Workspace
                    })
            {
                self.store.delete_event_source(source_id)?;
            }
        }
        Ok(format!("Stopped monitor {}.", trigger.id))
    }
}

impl Tool for CreateMonitor {
    fn name(&self) -> &str {
        "create_monitor"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Create a background monitor for a repository. Supported monitor_type values: repository_health, ci, dependencies, security. By default it runs on a schedule: {\"monitor_type\":\"repository_health\",\"interval_seconds\":3600,\"scope\":\"current repository\"}. With \"on\":\"file_changes\" it runs only when files in your workspace (or \"folder\", which you must be allowed to use) change, which avoids idle runs: {\"monitor_type\":\"repository_health\",\"on\":\"file_changes\",\"paths\":[\"src/**\"],\"cooldown_minutes\":10}. File-change runs have no network access, need approval for every change, and should suggest fixes with propose_action. Permissions and approval rules always apply."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: CreateMonitorInput =
            serde_json::from_str(input).context("create_monitor: invalid JSON input")?;
        let on_file_changes = match input.on.as_deref().map(str::trim) {
            None | Some("") | Some("schedule") => false,
            Some("file_changes") => true,
            Some(other) => {
                anyhow::bail!("unsupported on value {other}; use schedule or file_changes")
            }
        };
        let scope = input
            .scope
            .as_deref()
            .unwrap_or("the configured workspace")
            .trim();
        if scope.is_empty() || scope.len() > 1_000 {
            anyhow::bail!("monitor scope must contain between 1 and 1000 characters");
        }
        let (title, instructions) = match input.monitor_type.as_str() {
            "repository_health" => (
                "Repository health",
                "Inspect git status, recent history, TODOs, test/build health, and obvious regressions. Report only actionable changes since the previous run; do not modify files.",
            ),
            "ci" => (
                "CI monitor",
                "Inspect the repository's available CI configuration and latest CI/check results using configured local tools or connected integrations. Identify failed jobs and likely causes. Do not rerun expensive jobs or modify files without a clear need.",
            ),
            "dependencies" => (
                "Dependency monitor",
                "Inspect dependency manifests and lockfiles for outdated or deprecated dependencies. Use available package-manager metadata and configured network tools to identify safe updates. Report compatibility risks; never update dependencies automatically.",
            ),
            "security" => (
                "Security monitor",
                "Review dependency advisories, exposed secrets indicators, unsafe configuration, and security-relevant code changes using available local and approved network tools. Do not print secret values; report file paths and remediation steps.",
            ),
            _ => anyhow::bail!(
                "unsupported monitor_type; choose repository_health, ci, dependencies, or security"
            ),
        };
        if on_file_changes {
            return self.watch_files(&input, title, instructions);
        }
        let prompt = format!(
            "Run the {title} monitor for {scope}.\n\n{instructions}\n\nCompare with prior monitor runs in this conversation when available. Save only durable, non-sensitive findings to memory. Summarize new findings, severity, evidence, and recommended next steps."
        );
        let interval_seconds = input
            .interval_seconds
            .ok_or_else(|| anyhow::anyhow!("a scheduled monitor needs interval_seconds"))?;
        let schedule = self.store.create_schedule(
            &self.agent_id,
            title,
            &prompt,
            None,
            Some(interval_seconds),
        )?;
        Ok(serde_json::to_string_pretty(&serde_json::json!({
            "schedule_id": schedule.id,
            "title": schedule.title,
            "next_run_at": schedule.next_run_at,
            "interval_seconds": schedule.every_seconds,
            "enabled": schedule.enabled,
        }))?)
    }
}

impl Tool for ListTeammates {
    fn name(&self) -> &str {
        "list_teammates"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "List available Teammates and their stable IDs/status. Use this to choose another Teammate for an independent subtask. Input JSON: {}."
    }

    fn execute(&self, _input: &str) -> Result<String> {
        let teammates = self
            .store
            .list_agents()?
            .into_iter()
            .filter(|agent| agent.kind == AgentKind::Teammates)
            .map(|agent| {
                serde_json::json!({
                    "id": agent.id,
                    "name": agent.name,
                    "description": agent.description,
                    "specialization": agent.configuration.specialization,
                    "status": agent.status,
                })
            })
            .collect::<Vec<_>>();
        Ok(serde_json::to_string_pretty(&teammates)?)
    }

    fn is_read_only(&self) -> bool {
        true
    }
}

/// Say something to another Teammate without delegating a subtask to it.
pub struct MessageTeammate {
    store: RuntimeStore,
    task_id: String,
    agent_id: String,
    permissions: PermissionProfile,
}

impl MessageTeammate {
    pub fn new(
        store: RuntimeStore,
        task_id: String,
        agent_id: String,
        permissions: PermissionProfile,
    ) -> Self {
        Self {
            store,
            task_id,
            agent_id,
            permissions,
        }
    }
}

#[derive(serde::Deserialize)]
struct MessageTeammateInput {
    teammate: String,
    message: String,
}

impl Tool for MessageTeammate {
    fn name(&self) -> &str {
        "message_teammate"
    }

    fn is_luma_scoped(&self) -> bool {
        true
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Send another Teammate a message: a question, a heads-up or an answer. It wakes them in their own chat, where the user can see it; it doesn't wait for a reply. Use delegate_task instead when you need the result back to finish your own work. Include the context they need and never secrets. At most 3 per run. Input JSON: {\"teammate\":\"name or ID\",\"message\":\"...\"}."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: MessageTeammateInput =
            serde_json::from_str(input).context("message_teammate: invalid JSON input")?;
        self.store.send_peer_message(
            &self.task_id,
            &self.agent_id,
            &input.teammate,
            &input.message,
            &self.permissions,
        )?;
        Ok("Sent. They'll read it in their own chat; don't wait for a reply.".into())
    }
}

impl Tool for DelegateTask {
    fn name(&self) -> &str {
        "delegate_task"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Delegate an independent subtask to another Teammate. This queues a child task and returns its ID; it does not block the current task. Use list_teammates first, include enough context in the task, and do not delegate secrets or work requiring broader permissions. Input JSON: {\"agent_id\":\"target teammate ID\",\"task\":\"specific independent subtask\",\"workspace\":\"optional alternate checkout path\"}. Tasks inherit the current workspace by default. Set workspace to a separate checkout for parallel work; both Teammates must have that path in their workspace grants. Delegation requires the current task to be running and is bounded to depth 3, 3 children per task, and 8 descendants per root task."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: DelegateInput =
            serde_json::from_str(input).context("delegate_task: invalid JSON input")?;
        let child = self.store.create_child_task_in_workspace(
            &self.parent_task_id,
            &self.parent_agent_id,
            input.agent_id.trim(),
            &input.task,
            &self.parent_permissions,
            input.workspace.as_deref(),
        )?;
        Ok(serde_json::to_string_pretty(&serde_json::json!({
            "task_id": child.id,
            "conversation_id": child.conversation_id,
            "agent_id": child.agent_id,
            "title": child.title,
            "status": child.status,
            "parent_task_id": child.parent_task_id,
            "delegation_depth": child.delegation_depth,
            "message": "Child task queued. Continue your own task, then use get_delegated_task to inspect its result.",
        }))?)
    }
}

impl Tool for GetDelegatedTask {
    fn name(&self) -> &str {
        "get_delegated_task"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "Inspect a child task previously delegated anywhere in this conversation. Returns status, error, and any recorded assistant response. Input JSON: {\"task_id\":\"child task ID returned by delegate_task or list_delegated_tasks\"}."
    }

    fn execute(&self, input: &str) -> Result<String> {
        let input: ChildInput =
            serde_json::from_str(input).context("get_delegated_task: invalid JSON input")?;
        let child = self
            .store
            .conversation_child_task(
                &self.parent_agent_id,
                &self.conversation_id,
                input.task_id.trim(),
            )?
            .ok_or_else(|| anyhow::anyhow!("child task not found for this parent task"))?;
        let response = self.store.task_text_response(&child.id)?;
        Ok(serde_json::to_string_pretty(&serde_json::json!({
            "task_id": child.id,
            "agent_id": child.agent_id,
            "title": child.title,
            "status": child.status,
            "error": child.error,
            "response": response,
            "complete": matches!(child.status, TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled | TaskStatus::Interrupted),
        }))?)
    }

    fn is_read_only(&self) -> bool {
        true
    }
}

impl Tool for ListDelegatedTasks {
    fn name(&self) -> &str {
        "list_delegated_tasks"
    }

    fn is_builtin(&self) -> bool {
        true
    }

    fn description(&self) -> &str {
        "List child tasks delegated during this conversation, including tasks delegated in earlier turns. Use this to inspect task status and collect results; Luma also automatically resumes the parent after all delegated work finishes. Input JSON: {}."
    }

    fn execute(&self, _input: &str) -> Result<String> {
        let tasks = self
            .store
            .list_conversation_child_tasks(&self.parent_agent_id, &self.conversation_id)?
            .into_iter()
            .map(|task| {
                serde_json::json!({
                    "task_id": task.id,
                    "agent_id": task.agent_id,
                    "title": task.title,
                    "status": task.status,
                    "error": task.error,
                    "parent_task_id": task.parent_task_id,
                    "delegation_depth": task.delegation_depth,
                })
            })
            .collect::<Vec<_>>();
        Ok(serde_json::to_string_pretty(&tasks)?)
    }

    fn is_read_only(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{AgentConfiguration, AgentStatus, TaskStatus};

    #[test]
    fn teammate_can_list_peers_and_inspect_only_its_own_child_tasks() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let coordinator_configuration = AgentConfiguration {
            network_access: Some(false),
            ..AgentConfiguration::default()
        };
        let first = store
            .create_agent(
                "Coordinator",
                None,
                AgentKind::Teammates,
                coordinator_configuration,
            )
            .unwrap();
        let second = store
            .create_agent(
                "Researcher",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        let parent = store
            .create_task(&first.id, "Coordinate research", None, None, false, None)
            .unwrap();
        store
            .transition_task(&parent.id, TaskStatus::Running, None, None)
            .unwrap();
        let delegate = DelegateTask::new(
            store.clone(),
            parent.id.clone(),
            first.id.clone(),
            first.configuration.permissions.clone(),
        );
        let output = delegate
            .execute(&format!(
                "{{\"agent_id\":\"{}\",\"task\":\"Research the API design\"}}",
                second.id
            ))
            .unwrap();
        let child_id = serde_json::from_str::<serde_json::Value>(&output).unwrap()["task_id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(store.list_child_tasks(&parent.id).unwrap().len(), 1);
        let child = store
            .delegated_task(&parent.id, &child_id)
            .unwrap()
            .unwrap();
        assert_eq!(child.status, TaskStatus::Queued);
        assert!(
            store
                .list_tasks(None, 500)
                .unwrap()
                .iter()
                .any(|task| task.id == child_id && task.status == TaskStatus::Queued)
        );
        assert_eq!(child.parent_task_id.as_deref(), Some(parent.id.as_str()));
        assert_eq!(child.delegation_depth, 1);
        assert_eq!(child.conversation_id, parent.conversation_id);
        assert!(!child.permission_ceiling.as_ref().unwrap().allow_network);
        assert!(
            store
                .delegated_task("another-parent", &child_id)
                .unwrap()
                .is_none()
        );
        let peers = ListTeammates::new(store.clone()).execute("{}").unwrap();
        assert!(peers.contains("Researcher"));
        let child_list = ListDelegatedTasks::new(
            store.clone(),
            first.id.clone(),
            parent.conversation_id.clone(),
        )
        .execute("{}")
        .unwrap();
        assert!(child_list.contains(&child_id));
        let child_result =
            GetDelegatedTask::new(store, first.id.clone(), parent.conversation_id.clone())
                .execute(&format!("{{\"task_id\":\"{child_id}\"}}"))
                .unwrap();
        assert!(child_result.contains("queued"));
    }

    #[test]
    fn delegation_rejects_paused_target_and_caps_permissions() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let parent_agent = store
            .create_agent(
                "Coordinator",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        let target_agent = store
            .create_agent(
                "Restricted",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        store
            .set_agent_status(&target_agent.id, AgentStatus::Paused)
            .unwrap();
        let parent = store
            .create_task(&parent_agent.id, "Coordinate", None, None, false, None)
            .unwrap();
        store
            .transition_task(&parent.id, TaskStatus::Running, None, None)
            .unwrap();
        assert!(
            store
                .create_child_task(
                    &parent.id,
                    &parent_agent.id,
                    &target_agent.id,
                    "Research",
                    &parent_agent.configuration.permissions,
                )
                .is_err()
        );

        let mut parent_permissions = parent_agent.configuration.permissions.clone();
        parent_permissions.allow_network = false;
        let mut target_permissions = target_agent.configuration.permissions.clone();
        target_permissions.allow_network = true;
        let intersection = parent_permissions.intersect(&target_permissions);
        assert!(!intersection.allow_network);
        assert!(intersection.require_approval_for_mutations);

        parent_permissions.allowed_tools = vec!["read_file".into(), "git_status".into()];
        parent_permissions.denied_tools = vec!["git_status".into()];
        target_permissions.allowed_tools = vec!["read_file".into(), "write_file".into()];
        target_permissions.denied_tools = vec!["write_file".into()];
        let intersection = parent_permissions.intersect(&target_permissions);
        assert_eq!(intersection.allowed_tools, vec!["read_file"]);
        assert_eq!(intersection.denied_tools, vec!["git_status", "write_file"]);
    }

    #[test]
    fn delegation_enforces_depth_and_direct_child_limits() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let workspace = tempfile::tempdir().unwrap();
        let workspace_path = workspace.path().display().to_string();
        let configuration = crate::runtime::AgentConfiguration {
            workspace: Some(workspace_path.clone()),
            allowed_workspaces: vec![workspace_path.clone()],
            ..crate::runtime::AgentConfiguration::default()
        };
        let agents = (0..5)
            .map(|index| {
                store
                    .create_agent(
                        &format!("Teammate {index}"),
                        None,
                        AgentKind::Teammates,
                        configuration.clone(),
                    )
                    .unwrap()
            })
            .collect::<Vec<_>>();
        let root = store
            .create_task(
                &agents[0].id,
                "Root task",
                None,
                Some(workspace_path),
                false,
                None,
            )
            .unwrap();
        store
            .transition_task(&root.id, TaskStatus::Running, None, None)
            .unwrap();
        for index in 1..=3 {
            store
                .create_child_task(
                    &root.id,
                    &agents[0].id,
                    &agents[index].id,
                    "Independent child",
                    &agents[0].configuration.permissions,
                )
                .unwrap();
        }
        assert!(
            store
                .create_child_task(
                    &root.id,
                    &agents[0].id,
                    &agents[4].id,
                    "Fourth direct child",
                    &agents[0].configuration.permissions,
                )
                .is_err()
        );

        let mut parent_id = root.id.clone();
        for depth in 1..=3 {
            let parent_agent = &agents[depth];
            let child = if depth == 1 {
                store.list_child_tasks(&root.id).unwrap()[0].clone()
            } else {
                store.list_child_tasks(&parent_id).unwrap()[0].clone()
            };
            assert_eq!(child.delegation_depth, depth as u32);
            store
                .transition_task(&child.id, TaskStatus::Running, None, None)
                .unwrap();
            parent_id = child.id.clone();
            if depth < 3 {
                store
                    .create_child_task(
                        &child.id,
                        &child.agent_id,
                        &agents[depth + 1].id,
                        "Next level child",
                        &parent_agent.configuration.permissions,
                    )
                    .unwrap();
            } else {
                assert!(
                    store
                        .create_child_task(
                            &child.id,
                            &child.agent_id,
                            &agents[4].id,
                            "Too deep",
                            &agents[depth].configuration.permissions,
                        )
                        .is_err()
                );
            }
        }
    }

    #[test]
    fn delegation_enforces_eight_descendants_across_the_entire_tree() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let workspace = tempfile::tempdir().unwrap();
        let workspace_path = workspace.path().display().to_string();
        let configuration = AgentConfiguration {
            workspace: Some(workspace_path.clone()),
            allowed_workspaces: vec![workspace_path],
            ..AgentConfiguration::default()
        };
        let agents = (0..10)
            .map(|index| {
                store
                    .create_agent(
                        &format!("Tree teammate {index}"),
                        None,
                        AgentKind::Teammates,
                        configuration.clone(),
                    )
                    .unwrap()
            })
            .collect::<Vec<_>>();
        let root = store
            .create_task(&agents[0].id, "Root", None, None, false, None)
            .unwrap();
        store
            .transition_task(&root.id, TaskStatus::Running, None, None)
            .unwrap();
        let mut children = Vec::new();
        for target in &agents[1..=3] {
            children.push(
                store
                    .create_child_task(
                        &root.id,
                        &agents[0].id,
                        &target.id,
                        "First-level work",
                        &agents[0].configuration.permissions,
                    )
                    .unwrap(),
            );
        }

        let mut descendants = 3;
        for (index, child) in children.iter().enumerate() {
            store
                .transition_task(&child.id, TaskStatus::Running, None, None)
                .unwrap();
            let count = if index < 2 { 2 } else { 1 };
            for offset in 0..count {
                let target = &agents[4 + descendants - 3 + offset];
                store
                    .create_child_task(
                        &child.id,
                        &child.agent_id,
                        &target.id,
                        "Second-level work",
                        &agents[index + 1].configuration.permissions,
                    )
                    .unwrap();
                descendants += 1;
            }
        }
        assert_eq!(descendants, 8);
        assert!(
            store
                .create_child_task(
                    &children[2].id,
                    &children[2].agent_id,
                    &agents[9].id,
                    "Ninth descendant",
                    &agents[3].configuration.permissions,
                )
                .is_err()
        );
    }
}
