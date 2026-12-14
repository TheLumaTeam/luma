//! The single wire protocol between the Luma core and any front end.
//!
//! One protocol serves all three clients:
//!
//! - `luma` in the terminal (today Ratatui, soon Ink)
//! - `luma dashboard` (the browser)
//! - `luma desktop-server` (the desktop shell, over stdio JSONL)
//!
//! Messages are newline-delimited JSON objects on a transport-agnostic
//! channel, so the same types work for stdio, a WebSocket, or an in-process
//! `mpsc`. Every message carries `type`, and every request carries a
//! `request_id` so a client can match a response to what it asked for.

use serde::{Deserialize, Serialize};

use crate::chats::{ChatArchive, ChatSummary};
use crate::config::Config;
use crate::event::AgentEvent;
use crate::provider::{SupportedModel, SupportedProvider};
use crate::session::AgentCommand;

// ============================================================================
// Client -> Core
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
pub enum ClientMessage {
    // -- Conversation --------------------------------------------------
    /// Submit a line of user input. Handled by the session, which may
    /// resolve it locally (`/help`) or forward it to the agent.
    Prompt {
        text: String,
    },

    /// Answer a pending tool confirmation.
    Confirm {
        allowed: bool,
    },

    /// Submit the answer to the currently pending Agent question.
    AnswerQuestion {
        question_id: String,
        answer: String,
    },

    /// Cancel the request in flight.
    Cancel,

    /// Drop everything after transcript index `index` so the user can
    /// re-send a corrected version of that turn.
    Rollback {
        index: usize,
    },

    /// Expand or collapse a transcript entry.
    ToggleExpanded {
        index: usize,
    },

    /// Run an explicit context compaction without adding a transcript turn.
    CompactContext,

    // -- Introspection -------------------------------------------------
    /// Ask for the full current session state. The reply is a [`ServerEvent::Session`].
    GetSession,

    /// Return the Core-owned command registry used by interactive clients.
    GetCommands {
        request_id: String,
    },

    /// Execute a safe, named Core command for an interactive workspace view.
    RunCommand {
        request_id: String,
        id: String,
        query: Option<String>,
    },

    /// Inspect or operate the persistent Code computer from the desktop UI.
    ComputerRequest {
        request_id: String,
        action: serde_json::Value,
    },

    // -- Setup ---------------------------------------------------------
    GetSetupConfig {
        request_id: String,
    },

    SaveSetupConfig {
        request_id: String,
        config: Config,
    },

    GetProviders {
        request_id: String,
    },

    GetModels {
        request_id: String,
        provider: SupportedProvider,
        api_key: Option<String>,
        endpoint: Option<String>,
        /// Answer from the saved list without asking the provider. Without
        /// it, the provider is asked and any new models are added to the
        /// saved list. Advertised as the `model_cache` capability.
        #[serde(default)]
        cached: bool,
    },

    TestProvider {
        request_id: String,
        provider: SupportedProvider,
        api_key: Option<String>,
        endpoint: Option<String>,
        model: String,
    },

    /// Switch the active agent model without restarting the core.
    SetModel {
        request_id: String,
        model: String,
    },

    /// Change the active model for this session without saving global config.
    SetSessionModel {
        request_id: String,
        model: crate::config::ModelConfig,
    },

    /// List archived conversations without loading the agent model.
    HistoryList {
        request_id: String,
    },

    /// Load one archived conversation by its stable id.
    HistoryShow {
        request_id: String,
        id: String,
    },

    /// Delete one archived conversation.
    HistoryDelete {
        request_id: String,
        id: String,
    },

    /// Permanently remove all saved conversation archives.
    HistoryPrune {
        request_id: String,
    },

    /// Save or replace the summary attached to an archived conversation.
    SummaryAdd {
        request_id: String,
        id: String,
        summary: String,
    },

    /// Start the browser dashboard within this core process.
    StartDashboard {
        request_id: String,
        host: String,
        port: u16,
    },

    // -- Persistent runtime ---------------------------------------------
    AgentsList {
        request_id: String,
    },
    AgentCreate {
        request_id: String,
        name: String,
        description: Option<String>,
        kind: crate::runtime::AgentKind,
        configuration: crate::runtime::AgentConfiguration,
        /// Have the new Teammate send the first message.
        #[serde(default)]
        welcome: bool,
    },
    AgentDelete {
        request_id: String,
        id: String,
    },
    AgentUpdate {
        request_id: String,
        id: String,
        name: Option<String>,
        description: Option<String>,
        configuration: Option<crate::runtime::AgentConfiguration>,
    },
    AgentSetStatus {
        request_id: String,
        id: String,
        status: crate::runtime::AgentStatus,
    },
    TasksList {
        request_id: String,
        agent_id: Option<String>,
        limit: Option<usize>,
    },
    TaskCreate {
        request_id: String,
        agent_id: String,
        request: String,
        title: Option<String>,
        workspace: Option<String>,
        recover_on_restart: bool,
        #[serde(default)]
        conversation_id: Option<String>,
    },
    TaskCancel {
        request_id: String,
        id: String,
    },
    /// Approve the sole pending tool request belonging to a task.
    TaskApprove {
        request_id: String,
        id: String,
    },
    AgentPresenceList {
        request_id: String,
    },
    /// What a Teammate's browser last showed.
    BrowserView {
        request_id: String,
        agent_id: String,
    },
    /// Open the Teammate's browser in a window the user drives.
    BrowserTakeControl {
        request_id: String,
        agent_id: String,
    },
    BrowserRelease {
        request_id: String,
        agent_id: String,
    },
    BrowserClear {
        request_id: String,
        agent_id: String,
    },
    GroupsList {
        request_id: String,
    },
    GroupCreate {
        request_id: String,
        name: String,
        member_ids: Vec<String>,
    },
    GroupDelete {
        request_id: String,
        id: String,
    },
    GroupPost {
        request_id: String,
        id: String,
        message: String,
    },
    GroupTranscript {
        request_id: String,
        id: String,
    },
    /// Choose the lead Teammate that checks in; `None` turns check-ins off.
    CheckInSet {
        request_id: String,
        agent_id: Option<String>,
    },
    /// Ask for `runtime_update` events as the runtime records them.
    RuntimeSubscribe {
        request_id: String,
    },
    TaskSteer {
        request_id: String,
        id: String,
        message: String,
    },
    TaskAnswerQuestion {
        request_id: String,
        id: String,
        question_id: String,
        answer: String,
    },
    TaskRetry {
        request_id: String,
        id: String,
    },
    TaskActionsList {
        request_id: String,
        id: String,
    },
    TaskActionsReconcile {
        request_id: String,
        id: String,
        acknowledgement: String,
    },
    TaskRename {
        request_id: String,
        id: String,
        title: String,
    },
    TaskDelete {
        request_id: String,
        id: String,
    },
    PluginsList {
        request_id: String,
    },
    PluginInstall {
        request_id: String,
        path: String,
    },
    PluginSetEnabled {
        request_id: String,
        id: String,
        enabled: bool,
    },
    PluginUninstall {
        request_id: String,
        id: String,
    },
    McpList {
        request_id: String,
    },
    McpCatalog {
        request_id: String,
    },
    McpCatalogInstall {
        request_id: String,
        entry_id: String,
        option_id: String,
        inputs: std::collections::BTreeMap<String, String>,
    },
    McpAddStdio {
        request_id: String,
        id: String,
        command: String,
        args: Vec<String>,
        env: std::collections::BTreeMap<String, String>,
    },
    McpAddHttp {
        request_id: String,
        id: String,
        url: String,
        headers: std::collections::BTreeMap<String, String>,
    },
    McpSetEnabled {
        request_id: String,
        id: String,
        enabled: bool,
    },
    McpUpdate {
        request_id: String,
        server: crate::mcp::McpServerConfig,
    },
    McpRemove {
        request_id: String,
        id: String,
    },
    ApprovalsList {
        request_id: String,
    },
    ApprovalResolve {
        request_id: String,
        id: String,
        allowed: bool,
    },
    MemoryList {
        request_id: String,
        scope: crate::runtime::MemoryScope,
        scope_id: String,
        query: Option<String>,
        limit: Option<usize>,
    },
    MemoryAdd {
        request_id: String,
        scope: crate::runtime::MemoryScope,
        scope_id: String,
        content: String,
        source: Option<String>,
    },
    MemoryDelete {
        request_id: String,
        id: String,
    },
    SchedulesList {
        request_id: String,
        agent_id: Option<String>,
    },
    ScheduleCreate {
        request_id: String,
        agent_id: String,
        title: String,
        prompt: String,
        run_at: Option<i64>,
        every_seconds: Option<u64>,
    },
    ScheduleDelete {
        request_id: String,
        id: String,
    },
    ScheduleSetEnabled {
        request_id: String,
        id: String,
        enabled: bool,
    },
    EventTriggersList {
        request_id: String,
        agent_id: Option<String>,
    },
    EventTriggerCreate {
        request_id: String,
        agent_id: String,
        title: String,
        prompt: String,
        event_type: String,
        cooldown_seconds: u64,
        /// Required for `workspace.files_changed` and `webhook.received`.
        #[serde(default)]
        source_id: Option<String>,
        #[serde(default)]
        path_filter: Vec<String>,
    },
    EventTriggerDelete {
        request_id: String,
        id: String,
    },
    EventTriggerSetEnabled {
        request_id: String,
        id: String,
        enabled: bool,
    },
    EventsSince {
        request_id: String,
        sequence: i64,
        limit: Option<usize>,
        agent_id: Option<String>,
    },
    RuntimeCapabilities {
        request_id: String,
    },
    UsageSummary {
        request_id: String,
        agent_id: String,
    },
    /// Notification history, newest first. Additive: `notifications`.
    NotificationsList {
        request_id: String,
        #[serde(default)]
        limit: Option<usize>,
        #[serde(default)]
        unread_only: bool,
    },
    /// Mark notifications read; all of them when `ids` is null.
    NotificationsMarkRead {
        request_id: String,
        #[serde(default)]
        ids: Option<Vec<String>>,
    },
    NotificationSettingsGet {
        request_id: String,
    },
    NotificationSettingsSave {
        request_id: String,
        settings: crate::notifications::NotificationSettings,
    },
    /// Query (`enabled: null`) or change whether the gateway starts at
    /// login. Additive: `gateway_autostart`.
    GatewayAutostart {
        request_id: String,
        #[serde(default)]
        enabled: Option<bool>,
    },
    /// Inspect or control the detached Teammates gateway process.
    GatewayControl {
        request_id: String,
        action: String,
    },
    /// Workspace and webhook event sources. Additive: `event_sources`.
    EventSourcesList {
        request_id: String,
        #[serde(default)]
        agent_id: Option<String>,
    },
    EventSourceCreate {
        request_id: String,
        agent_id: String,
        kind: crate::event_sources::SourceKind,
        title: String,
        #[serde(default)]
        workspace: Option<String>,
    },
    EventSourceSetEnabled {
        request_id: String,
        id: String,
        enabled: bool,
    },
    EventSourceDelete {
        request_id: String,
        id: String,
    },
    /// Suggestions from Teammates. Additive: `proposals`.
    ProposalsList {
        request_id: String,
        #[serde(default)]
        agent_id: Option<String>,
        #[serde(default)]
        include_resolved: bool,
    },
    /// Accept (queue the action as a task) or dismiss a suggestion.
    ProposalResolve {
        request_id: String,
        id: String,
        accept: bool,
    },

    // -- Live Voices (local speech) ---------------------------------------
    /// Get the persisted voice preferences. Additive: `voice`.
    VoiceConfig {
        request_id: String,
    },
    /// Merge `config` into persisted voice preferences without overwriting
    /// unrelated settings.
    VoiceSaveConfig {
        request_id: String,
        config: crate::voice::config::VoiceConfig,
    },
    /// Enumerate input or output audio devices.
    VoiceDevices {
        request_id: String,
        kind: crate::voice::audio::DeviceKind,
    },
    /// Scan installed STT models and TTS voices.
    VoiceCatalog {
        request_id: String,
    },
    /// List the speech models and voices that can be downloaded in the app.
    VoiceDownloads {
        request_id: String,
    },
    /// Start downloading a catalog entry by id. Progress is pushed as
    /// `voice_download_progress` events until it finishes, fails or is cancelled.
    VoiceDownloadStart {
        request_id: String,
        id: String,
    },
    /// Cancel a running download. Not answered; progress reports `cancelled`.
    VoiceDownloadCancel {
        request_id: String,
        id: String,
    },
    /// Transcribe a recorded audio file with the configured STT provider.
    VoiceTranscribe {
        request_id: String,
        audio: String,
        model: Option<String>,
        language: Option<String>,
    },
    /// Synthesize `text` with the configured TTS provider; `output` optionally
    /// pins the destination WAV path.
    VoiceSynthesize {
        request_id: String,
        text: String,
        voice: Option<String>,
        #[serde(default)]
        output: Option<String>,
    },
    /// Start a live voice session. Status and turns are pushed as
    /// `voice_session_status` / `voice_turn` events until stopped.
    VoiceSessionStart {
        request_id: String,
        /// Partial voice preferences to apply before starting; `None` uses the
        /// saved config.
        #[serde(default)]
        config: Option<crate::voice::config::VoiceConfig>,
        /// The name of the agent whose replies this session speaks. `None`
        /// uses the conversation model as a lightweight spoken assistant.
        agent: Option<String>,
    },
    VoiceSessionStop {
        request_id: String,
        session: String,
    },
    VoiceSessionMute {
        request_id: String,
        session: String,
        muted: bool,
    },
    VoiceSessionInterrupt {
        request_id: String,
        session: String,
    },
}

impl ClientMessage {
    /// The `request_id` this message expects a response for, if any.
    ///
    /// Fire-and-forget conversation messages have none.
    pub fn request_id(&self) -> Option<&str> {
        match self {
            Self::GetSession
            | Self::Prompt { .. }
            | Self::Confirm { .. }
            | Self::AnswerQuestion { .. }
            | Self::Cancel
            | Self::Rollback { .. }
            | Self::ToggleExpanded { .. }
            | Self::CompactContext => None,

            Self::GetSetupConfig { request_id }
            | Self::SaveSetupConfig { request_id, .. }
            | Self::GetProviders { request_id }
            | Self::GetModels { request_id, .. }
            | Self::TestProvider { request_id, .. }
            | Self::SetModel { request_id, .. }
            | Self::SetSessionModel { request_id, .. }
            | Self::HistoryList { request_id }
            | Self::HistoryShow { request_id, .. }
            | Self::HistoryDelete { request_id, .. }
            | Self::HistoryPrune { request_id }
            | Self::SummaryAdd { request_id, .. }
            | Self::StartDashboard { request_id, .. }
            | Self::AgentsList { request_id }
            | Self::AgentCreate { request_id, .. }
            | Self::AgentDelete { request_id, .. }
            | Self::AgentUpdate { request_id, .. }
            | Self::AgentSetStatus { request_id, .. }
            | Self::TasksList { request_id, .. }
            | Self::TaskCreate { request_id, .. }
            | Self::TaskCancel { request_id, .. }
            | Self::TaskApprove { request_id, .. }
            | Self::TaskSteer { request_id, .. }
            | Self::RuntimeSubscribe { request_id }
            | Self::AgentPresenceList { request_id }
            | Self::GroupsList { request_id }
            | Self::BrowserView { request_id, .. }
            | Self::BrowserTakeControl { request_id, .. }
            | Self::BrowserRelease { request_id, .. }
            | Self::BrowserClear { request_id, .. }
            | Self::GroupCreate { request_id, .. }
            | Self::GroupDelete { request_id, .. }
            | Self::GroupPost { request_id, .. }
            | Self::GroupTranscript { request_id, .. }
            | Self::CheckInSet { request_id, .. }
            | Self::TaskAnswerQuestion { request_id, .. }
            | Self::TaskRetry { request_id, .. }
            | Self::TaskActionsList { request_id, .. }
            | Self::TaskActionsReconcile { request_id, .. }
            | Self::TaskRename { request_id, .. }
            | Self::TaskDelete { request_id, .. }
            | Self::PluginsList { request_id }
            | Self::PluginInstall { request_id, .. }
            | Self::PluginSetEnabled { request_id, .. }
            | Self::PluginUninstall { request_id, .. }
            | Self::McpList { request_id }
            | Self::McpCatalog { request_id }
            | Self::McpCatalogInstall { request_id, .. }
            | Self::McpAddStdio { request_id, .. }
            | Self::McpAddHttp { request_id, .. }
            | Self::McpSetEnabled { request_id, .. }
            | Self::McpUpdate { request_id, .. }
            | Self::McpRemove { request_id, .. }
            | Self::ApprovalsList { request_id }
            | Self::ApprovalResolve { request_id, .. }
            | Self::MemoryList { request_id, .. }
            | Self::MemoryAdd { request_id, .. }
            | Self::MemoryDelete { request_id, .. }
            | Self::SchedulesList { request_id, .. }
            | Self::ScheduleCreate { request_id, .. }
            | Self::ScheduleDelete { request_id, .. }
            | Self::ScheduleSetEnabled { request_id, .. }
            | Self::EventTriggersList { request_id, .. }
            | Self::EventTriggerCreate { request_id, .. }
            | Self::EventTriggerDelete { request_id, .. }
            | Self::EventTriggerSetEnabled { request_id, .. }
            | Self::EventsSince { request_id, .. }
            | Self::UsageSummary { request_id, .. }
            | Self::NotificationsList { request_id, .. }
            | Self::NotificationsMarkRead { request_id, .. }
            | Self::NotificationSettingsGet { request_id }
            | Self::NotificationSettingsSave { request_id, .. }
            | Self::GatewayAutostart { request_id, .. }
            | Self::GatewayControl { request_id, .. }
            | Self::EventSourcesList { request_id, .. }
            | Self::EventSourceCreate { request_id, .. }
            | Self::EventSourceSetEnabled { request_id, .. }
            | Self::EventSourceDelete { request_id, .. }
            | Self::ProposalsList { request_id, .. }
            | Self::ProposalResolve { request_id, .. }
            | Self::VoiceConfig { request_id }
            | Self::VoiceSaveConfig { request_id, .. }
            | Self::VoiceDevices { request_id, .. }
            | Self::VoiceCatalog { request_id }
            | Self::VoiceDownloads { request_id }
            | Self::VoiceDownloadStart { request_id, .. }
            | Self::VoiceDownloadCancel { request_id, .. }
            | Self::VoiceTranscribe { request_id, .. }
            | Self::VoiceSynthesize { request_id, .. }
            | Self::VoiceSessionStart { request_id, .. }
            | Self::VoiceSessionStop { request_id, .. }
            | Self::VoiceSessionMute { request_id, .. }
            | Self::VoiceSessionInterrupt { request_id, .. }
            | Self::RuntimeCapabilities { request_id } => Some(request_id),
            Self::GetCommands { request_id } => Some(request_id),
            Self::RunCommand { request_id, .. } => Some(request_id),
            Self::ComputerRequest { request_id, .. } => Some(request_id),
        }
    }
}

impl From<AgentCommand> for ClientMessage {
    fn from(command: AgentCommand) -> Self {
        match command {
            AgentCommand::Submit(text) => Self::Prompt { text },
            AgentCommand::CompactContext => Self::CompactContext,
            AgentCommand::Confirm { allowed } => Self::Confirm { allowed },
            AgentCommand::AnswerQuestion {
                question_id,
                answer,
            } => Self::AnswerQuestion {
                question_id,
                answer,
            },
            AgentCommand::Cancel => Self::Cancel,
            AgentCommand::Rollback { index } => Self::Rollback { index },
            AgentCommand::ToggleExpanded { index } => Self::ToggleExpanded { index },
        }
    }
}

impl ClientMessage {
    /// The session command this message carries, or `None` for setup and
    /// introspection messages the session does not handle.
    pub fn into_command(self) -> Option<AgentCommand> {
        match self {
            Self::Prompt { text } => Some(AgentCommand::Submit(text)),
            Self::CompactContext => Some(AgentCommand::CompactContext),
            Self::Confirm { allowed } => Some(AgentCommand::Confirm { allowed }),
            Self::AnswerQuestion {
                question_id,
                answer,
            } => Some(AgentCommand::AnswerQuestion {
                question_id,
                answer,
            }),
            Self::Cancel => Some(AgentCommand::Cancel),
            Self::Rollback { index } => Some(AgentCommand::Rollback { index }),
            Self::ToggleExpanded { index } => Some(AgentCommand::ToggleExpanded { index }),

            Self::GetSession
            | Self::GetCommands { .. }
            | Self::RunCommand { .. }
            | Self::ComputerRequest { .. }
            | Self::GetSetupConfig { .. }
            | Self::SaveSetupConfig { .. }
            | Self::GetProviders { .. }
            | Self::GetModels { .. }
            | Self::TestProvider { .. }
            | Self::SetModel { .. }
            | Self::SetSessionModel { .. }
            | Self::HistoryList { .. }
            | Self::HistoryShow { .. }
            | Self::HistoryDelete { .. }
            | Self::HistoryPrune { .. }
            | Self::SummaryAdd { .. }
            | Self::StartDashboard { .. }
            | Self::AgentsList { .. }
            | Self::AgentCreate { .. }
            | Self::AgentDelete { .. }
            | Self::AgentUpdate { .. }
            | Self::AgentSetStatus { .. }
            | Self::TasksList { .. }
            | Self::TaskCreate { .. }
            | Self::TaskCancel { .. }
            | Self::TaskApprove { .. }
            | Self::TaskSteer { .. }
            | Self::TaskAnswerQuestion { .. }
            | Self::TaskRetry { .. }
            | Self::TaskActionsList { .. }
            | Self::TaskActionsReconcile { .. }
            | Self::TaskRename { .. }
            | Self::TaskDelete { .. }
            | Self::PluginsList { .. }
            | Self::PluginInstall { .. }
            | Self::PluginSetEnabled { .. }
            | Self::PluginUninstall { .. }
            | Self::McpList { .. }
            | Self::McpCatalog { .. }
            | Self::McpCatalogInstall { .. }
            | Self::McpAddStdio { .. }
            | Self::McpAddHttp { .. }
            | Self::McpSetEnabled { .. }
            | Self::McpUpdate { .. }
            | Self::McpRemove { .. }
            | Self::ApprovalsList { .. }
            | Self::ApprovalResolve { .. }
            | Self::MemoryList { .. }
            | Self::MemoryAdd { .. }
            | Self::MemoryDelete { .. }
            | Self::SchedulesList { .. }
            | Self::ScheduleCreate { .. }
            | Self::ScheduleDelete { .. }
            | Self::ScheduleSetEnabled { .. }
            | Self::EventTriggersList { .. }
            | Self::EventTriggerCreate { .. }
            | Self::EventTriggerDelete { .. }
            | Self::EventTriggerSetEnabled { .. }
            | Self::EventsSince { .. }
            | Self::UsageSummary { .. }
            | Self::NotificationsList { .. }
            | Self::NotificationsMarkRead { .. }
            | Self::NotificationSettingsGet { .. }
            | Self::NotificationSettingsSave { .. }
            | Self::GatewayAutostart { .. }
            | Self::GatewayControl { .. }
            | Self::EventSourcesList { .. }
            | Self::EventSourceCreate { .. }
            | Self::EventSourceSetEnabled { .. }
            | Self::EventSourceDelete { .. }
            | Self::ProposalsList { .. }
            | Self::ProposalResolve { .. }
            | Self::VoiceConfig { .. }
            | Self::VoiceSaveConfig { .. }
            | Self::VoiceDevices { .. }
            | Self::VoiceCatalog { .. }
            | Self::VoiceDownloads { .. }
            | Self::VoiceDownloadStart { .. }
            | Self::VoiceDownloadCancel { .. }
            | Self::VoiceTranscribe { .. }
            | Self::VoiceSynthesize { .. }
            | Self::VoiceSessionStart { .. }
            | Self::VoiceSessionStop { .. }
            | Self::VoiceSessionMute { .. }
            | Self::VoiceSessionInterrupt { .. }
            | Self::RuntimeCapabilities { .. }
            | Self::RuntimeSubscribe { .. }
            | Self::AgentPresenceList { .. }
            | Self::GroupsList { .. }
            | Self::BrowserView { .. }
            | Self::BrowserTakeControl { .. }
            | Self::BrowserRelease { .. }
            | Self::BrowserClear { .. }
            | Self::GroupCreate { .. }
            | Self::GroupDelete { .. }
            | Self::GroupPost { .. }
            | Self::GroupTranscript { .. }
            | Self::CheckInSet { .. } => None,
        }
    }
}

// ============================================================================
// Core -> Client
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
pub enum ServerEvent {
    /// Handshake, sent once the core is ready to accept prompts.
    Ready {
        /// Protocol major version. Additive runtime operations are discovered
        /// through RuntimeCapabilities and do not require a major bump.
        version: u32,
        /// Optional capabilities keep older v3 clients compatible while
        /// allowing newer clients to discover additive runtime support.
        #[serde(default)]
        features: Vec<String>,
    },

    /// The transcript advanced. Clients that keep their own copy of the
    /// state fold this in; clients that render from a snapshot can ignore it.
    Agent {
        event: AgentEvent,
    },

    /// Full session state, in reply to `GetSession`.
    Session {
        session: crate::session::SessionView,
    },

    /// Core-owned command metadata for palette and autocomplete clients.
    Commands {
        request_id: String,
        commands: Vec<crate::commands::CommandDescriptor>,
    },

    CommandOutput {
        request_id: String,
        id: String,
        content: String,
    },

    ComputerResult {
        request_id: String,
        result: serde_json::Value,
    },

    // -- Setup ---------------------------------------------------------
    Error {
        request_id: Option<String>,
        message: String,
        category: ErrorCategory,
    },

    SetupConfig {
        request_id: String,
        config: Config,
    },

    SetupSaved {
        request_id: String,
    },

    Providers {
        request_id: String,
        providers: Vec<SupportedProvider>,
    },

    Models {
        request_id: String,
        models: Vec<SupportedModel>,
    },

    ProviderTested {
        request_id: String,
    },

    ModelChanged {
        request_id: String,
        provider: String,
        model: String,
    },

    HistoryList {
        request_id: String,
        chats: Vec<ChatSummary>,
    },
    HistoryChat {
        request_id: String,
        chat: ChatArchive,
    },
    HistoryDeleted {
        request_id: String,
        id: String,
        deleted: bool,
    },
    HistoryPruned {
        request_id: String,
        removed: usize,
    },
    SummarySaved {
        request_id: String,
        id: String,
    },
    DashboardStarted {
        request_id: String,
        address: String,
    },
    Agents {
        request_id: String,
        agents: Vec<crate::runtime::AgentRecord>,
    },
    AgentSaved {
        request_id: String,
        agent: crate::runtime::AgentRecord,
    },
    AgentDeleted {
        request_id: String,
        id: String,
        deleted: bool,
    },
    Tasks {
        request_id: String,
        tasks: Vec<crate::runtime::TaskRecord>,
    },
    TaskSaved {
        request_id: String,
        task: crate::runtime::TaskRecord,
    },
    TaskActions {
        request_id: String,
        id: String,
        actions: Vec<crate::runtime::TaskActionRecord>,
    },
    TaskActionsReconciled {
        request_id: String,
        id: String,
        reconciled: usize,
    },
    TaskDeleted {
        request_id: String,
        id: String,
        deleted: bool,
    },
    Plugins {
        request_id: String,
        plugins: Vec<(
            crate::plugins::InstalledPlugin,
            crate::plugins::PluginManifest,
        )>,
    },
    PluginSaved {
        request_id: String,
        plugin: crate::plugins::InstalledPlugin,
    },
    PluginDeleted {
        request_id: String,
        id: String,
        deleted: bool,
    },
    McpServers {
        request_id: String,
        servers: Vec<crate::mcp::McpServerConfig>,
    },
    McpCatalogResult {
        request_id: String,
        entries: Vec<crate::mcp::catalog::CatalogEntry>,
        /// The URL or file the entries came from.
        source: String,
        warning: Option<String>,
    },
    McpSaved {
        request_id: String,
        server: crate::mcp::McpServerConfig,
    },
    McpDeleted {
        request_id: String,
        id: String,
        deleted: bool,
    },
    Approvals {
        request_id: String,
        approvals: Vec<crate::runtime::ApprovalRecord>,
    },
    ApprovalResolved {
        request_id: String,
        approval: crate::runtime::ApprovalRecord,
    },
    Memory {
        request_id: String,
        entries: Vec<crate::runtime::MemoryEntry>,
    },
    MemorySaved {
        request_id: String,
        entry: crate::runtime::MemoryEntry,
    },
    MemoryDeleted {
        request_id: String,
        deleted: bool,
    },
    Schedules {
        request_id: String,
        schedules: Vec<crate::runtime::ScheduleRecord>,
    },
    ScheduleSaved {
        request_id: String,
        schedule: crate::runtime::ScheduleRecord,
    },
    ScheduleDeleted {
        request_id: String,
        deleted: bool,
    },
    EventTriggers {
        request_id: String,
        triggers: Vec<crate::runtime::EventTriggerRecord>,
    },
    EventTriggerSaved {
        request_id: String,
        trigger: crate::runtime::EventTriggerRecord,
    },
    EventTriggerDeleted {
        request_id: String,
        deleted: bool,
    },
    AgentPresence {
        request_id: String,
        presence: Vec<crate::runtime::AgentPresence>,
    },
    BrowserView {
        request_id: String,
        view: crate::tools::browser_session::BrowserView,
    },
    Groups {
        request_id: String,
        groups: Vec<crate::groups::GroupRecord>,
    },
    GroupTranscript {
        request_id: String,
        messages: Vec<crate::groups::GroupMessage>,
    },
    RuntimeSubscribed {
        request_id: String,
    },
    /// Pushed to subscribers: runtime events recorded since the last push.
    RuntimeUpdate {
        events: Vec<crate::runtime::RuntimeEvent>,
    },
    RuntimeEvents {
        request_id: String,
        events: Vec<crate::runtime::RuntimeEvent>,
    },
    RuntimeCapabilities {
        request_id: String,
        features: Vec<String>,
        storage_schema: u32,
    },
    UsageSummary {
        request_id: String,
        agent_id: String,
        summary: crate::usage::UsageSummary,
    },
    RuntimeNotice {
        event: crate::runtime::RuntimeEvent,
    },
    Notifications {
        request_id: String,
        notifications: Vec<crate::notifications::NotificationRecord>,
        unread: u64,
    },
    NotificationsMarked {
        request_id: String,
        changed: usize,
        unread: u64,
    },
    NotificationSettings {
        request_id: String,
        settings: crate::notifications::NotificationSettings,
    },
    GatewayAutostart {
        request_id: String,
        status: crate::autostart::AutostartStatus,
    },
    GatewayControl {
        request_id: String,
        running: bool,
    },
    EventSources {
        request_id: String,
        sources: Vec<crate::event_sources::EventSourceRecord>,
    },
    /// A created or changed source. `token` is set only on creating a
    /// webhook source, the one time it is shown.
    EventSourceSaved {
        request_id: String,
        source: crate::event_sources::EventSourceRecord,
        #[serde(default)]
        token: Option<String>,
    },
    EventSourceDeleted {
        request_id: String,
        deleted: bool,
    },
    Proposals {
        request_id: String,
        proposals: Vec<crate::proposals::ProposalRecord>,
    },
    /// `task` is the task an accepted proposal queued.
    ProposalResolved {
        request_id: String,
        proposal: crate::proposals::ProposalRecord,
        #[serde(default)]
        task: Option<crate::runtime::TaskRecord>,
    },

    // -- Live Voices ------------------------------------------------------
    VoiceConfig {
        request_id: String,
        config: crate::voice::config::VoiceConfig,
    },
    VoiceDevices {
        request_id: String,
        kind: crate::voice::audio::DeviceKind,
        devices: Vec<crate::voice::audio::DeviceInfo>,
    },
    VoiceCatalog {
        request_id: String,
        stt_models: Vec<crate::voice::stt::ModelInfo>,
        tts_voices: Vec<crate::voice::tts::VoiceInfo>,
    },
    VoiceDownloads {
        request_id: String,
        items: Vec<crate::voice::download::DownloadInfo>,
    },
    VoiceDownloadStarted {
        request_id: String,
        id: String,
    },
    /// Pushed while a download runs and once when it ends.
    VoiceDownloadProgress {
        id: String,
        received: u64,
        total: u64,
        state: crate::voice::download::DownloadState,
        message: Option<String>,
    },
    VoiceTranscription {
        request_id: String,
        transcription: crate::voice::stt::Transcription,
    },
    VoiceSynthesized {
        request_id: String,
        path: String,
    },
    /// A started session's id.
    VoiceSessionStarted {
        request_id: String,
        session: String,
    },
    VoiceSessionStopped {
        request_id: String,
        session: String,
    },
    /// Pushed while a live session runs: the current phase for the activity
    /// indicator and session status.
    VoiceSessionStatus {
        session: String,
        status: crate::voice::live::SessionStatus,
    },
    /// Pushed as a live session recognizes/speaks a turn.
    VoiceTurn {
        session: String,
        turn: crate::voice::live::Turn,
    },
}

pub const PROTOCOL_VERSION: u32 = 4;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCategory {
    /// Worth retrying as-is: a network blip, a rate limit.
    Transient,

    /// The request will never succeed in its current form.
    Fatal,

    /// The core could not start at all.
    InitializationFailed,
}

// ============================================================================
// Framing
// ============================================================================

/// Serialize one message as a single line of JSON, newline-terminated.
pub fn encode(message: &impl Serialize) -> serde_json::Result<String> {
    let mut line = serde_json::to_string(message)?;

    line.push('\n');

    Ok(line)
}

/// Parse one line into a [`ClientMessage`].
pub fn decode(line: &str) -> Result<ClientMessage, serde_json::Error> {
    serde_json::from_str(line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::AgentCommand;

    #[test]
    fn every_agent_command_has_a_wire_form() {
        let commands = [
            AgentCommand::Submit("hi".into()),
            AgentCommand::CompactContext,
            AgentCommand::Confirm { allowed: true },
            AgentCommand::AnswerQuestion {
                question_id: "q-1".into(),
                answer: "yes".into(),
            },
            AgentCommand::Cancel,
            AgentCommand::Rollback { index: 2 },
            AgentCommand::ToggleExpanded { index: 0 },
        ];

        for command in commands {
            let message = ClientMessage::from(command.clone());
            let line = encode(&message).unwrap();

            assert!(!line.trim_end().contains('\n'), "must encode to one line");

            let decoded: ClientMessage = decode(line.trim_end()).unwrap();

            assert_eq!(decoded.into_command(), Some(command));
        }
    }

    #[test]
    fn request_ids_survive_a_round_trip() {
        let message = ClientMessage::GetProviders {
            request_id: "abc-123".into(),
        };

        let line = encode(&message).unwrap();
        assert!(line.contains(r#""type":"get_providers""#), "got {line}");
        let decoded: ClientMessage = decode(line.trim_end()).unwrap();

        assert_eq!(decoded.request_id(), Some("abc-123"));

        let gateway = ClientMessage::GatewayControl {
            request_id: "gateway-1".into(),
            action: "restart".into(),
        };
        let decoded = decode(&encode(&gateway).unwrap()).unwrap();
        assert_eq!(decoded.request_id(), Some("gateway-1"));
        assert!(
            matches!(decoded, ClientMessage::GatewayControl { action, .. } if action == "restart")
        );
        let event = ServerEvent::GatewayControl {
            request_id: "gateway-1".into(),
            running: true,
        };
        assert_eq!(
            serde_json::to_value(event).unwrap()["type"],
            "gateway_control"
        );
    }

    #[test]
    fn command_registry_request_has_a_correlated_response() {
        let message = ClientMessage::GetCommands {
            request_id: "commands-1".into(),
        };
        let decoded = decode(&encode(&message).unwrap()).unwrap();
        assert_eq!(decoded.request_id(), Some("commands-1"));
        let event = ServerEvent::Commands {
            request_id: "commands-1".into(),
            commands: crate::commands::registry(),
        };
        let value = serde_json::to_value(event).unwrap();
        assert_eq!(value["type"], "commands");
        assert!(
            value["data"]["commands"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["command"] == "/compact")
        );
        let run = ClientMessage::RunCommand {
            request_id: "run-1".into(),
            id: "git".into(),
            query: Some("status".into()),
        };
        assert_eq!(
            decode(&encode(&run).unwrap()).unwrap().request_id(),
            Some("run-1")
        );
        let output = ServerEvent::CommandOutput {
            request_id: "run-1".into(),
            id: "git".into(),
            content: "branch main".into(),
        };
        assert_eq!(
            serde_json::to_value(output).unwrap()["type"],
            "command_output"
        );
    }

    #[test]
    fn conversation_messages_carry_no_request_id() {
        assert!(ClientMessage::Cancel.request_id().is_none());
        assert!(ClientMessage::GetSession.request_id().is_none());
        assert!(ClientMessage::CompactContext.request_id().is_none());
    }

    #[test]
    fn model_switch_requests_keep_the_request_id() {
        let message = ClientMessage::SetModel {
            request_id: "switch-1".into(),
            model: "gpt-4.1".into(),
        };
        let line = encode(&message).unwrap();
        let decoded = decode(line.trim_end()).unwrap();

        assert_eq!(decoded.request_id(), Some("switch-1"));
        assert!(matches!(decoded, ClientMessage::SetModel { model, .. } if model == "gpt-4.1"));
    }

    #[test]
    fn session_model_switch_carries_full_config_without_losing_request_id() {
        let message = ClientMessage::SetSessionModel {
            request_id: "session-switch-1".into(),
            model: crate::config::ModelConfig {
                provider: "openai".into(),
                endpoint: "https://api.openai.com/v1".into(),
                name: "gpt-4.1".into(),
                api_key: Some("secret".into()),
            },
        };
        let line = encode(&message).unwrap();
        assert!(line.contains(r#""type":"set_session_model""#));
        let decoded = decode(line.trim_end()).unwrap();
        assert_eq!(decoded.request_id(), Some("session-switch-1"));
        assert!(
            matches!(decoded, ClientMessage::SetSessionModel { model, .. } if model.name == "gpt-4.1")
        );
    }

    #[test]
    fn archive_and_dashboard_requests_keep_their_ids() {
        let requests = [
            ClientMessage::HistoryList {
                request_id: "history-list".into(),
            },
            ClientMessage::HistoryShow {
                request_id: "history-show".into(),
                id: "chat-1".into(),
            },
            ClientMessage::HistoryDelete {
                request_id: "history-delete".into(),
                id: "chat-1".into(),
            },
            ClientMessage::HistoryPrune {
                request_id: "history-prune".into(),
            },
            ClientMessage::SummaryAdd {
                request_id: "summary-add".into(),
                id: "chat-1".into(),
                summary: "summary".into(),
            },
            ClientMessage::StartDashboard {
                request_id: "dashboard".into(),
                host: "127.0.0.1".into(),
                port: 3000,
            },
        ];

        for request in requests {
            let expected = request.request_id().unwrap().to_owned();
            let encoded = encode(&request).unwrap();
            let decoded = decode(encoded.trim_end()).unwrap();
            assert_eq!(decoded.request_id(), Some(expected.as_str()));
        }
    }

    #[test]
    fn agent_delete_requests_keep_their_request_id() {
        let message = ClientMessage::AgentDelete {
            request_id: "delete-agent-1".into(),
            id: "agent_123".into(),
        };
        let decoded = decode(encode(&message).unwrap().trim_end()).unwrap();
        assert_eq!(decoded.request_id(), Some("delete-agent-1"));
        assert!(matches!(decoded, ClientMessage::AgentDelete { id, .. } if id == "agent_123"));
    }

    #[test]
    fn task_and_extension_management_requests_keep_their_request_ids() {
        let requests = [
            ClientMessage::TaskApprove {
                request_id: "task-approve".into(),
                id: "task-1".into(),
            },
            ClientMessage::TaskRename {
                request_id: "task-rename".into(),
                id: "task-1".into(),
                title: "A title".into(),
            },
            ClientMessage::TaskDelete {
                request_id: "task-delete".into(),
                id: "task-1".into(),
            },
            ClientMessage::TaskActionsList {
                request_id: "task-actions-list".into(),
                id: "task-1".into(),
            },
            ClientMessage::TaskActionsReconcile {
                request_id: "task-actions-reconcile".into(),
                id: "task-1".into(),
                acknowledgement: "I inspected the external state.".into(),
            },
            ClientMessage::PluginsList {
                request_id: "plugins-list".into(),
            },
            ClientMessage::PluginInstall {
                request_id: "plugin-install".into(),
                path: "/tmp/plugin".into(),
            },
            ClientMessage::PluginSetEnabled {
                request_id: "plugin-toggle".into(),
                id: "sample".into(),
                enabled: true,
            },
            ClientMessage::PluginUninstall {
                request_id: "plugin-remove".into(),
                id: "sample".into(),
            },
            ClientMessage::McpList {
                request_id: "mcp-list".into(),
            },
            ClientMessage::McpCatalog {
                request_id: "mcp-catalog".into(),
            },
            ClientMessage::McpCatalogInstall {
                request_id: "mcp-catalog-install".into(),
                entry_id: "linear".into(),
                option_id: "api-key".into(),
                inputs: Default::default(),
            },
            ClientMessage::McpAddStdio {
                request_id: "mcp-stdio".into(),
                id: "filesystem".into(),
                command: "npx".into(),
                args: vec!["-y".into()],
                env: Default::default(),
            },
            ClientMessage::McpAddHttp {
                request_id: "mcp-http".into(),
                id: "hosted".into(),
                url: "https://example.com/mcp".into(),
                headers: Default::default(),
            },
            ClientMessage::McpSetEnabled {
                request_id: "mcp-toggle".into(),
                id: "hosted".into(),
                enabled: true,
            },
            ClientMessage::McpUpdate {
                request_id: "mcp-update".into(),
                server: crate::mcp::McpServerConfig {
                    id: "hosted".into(),
                    name: "Hosted MCP".into(),
                    transport: crate::mcp::McpTransport::Http,
                    url: Some("https://example.com/mcp".into()),
                    headers: Default::default(),
                    command: String::new(),
                    args: Vec::new(),
                    env: Default::default(),
                    enabled: true,
                    catalog_id: None,
                },
            },
            ClientMessage::McpRemove {
                request_id: "mcp-remove".into(),
                id: "hosted".into(),
            },
            ClientMessage::ScheduleSetEnabled {
                request_id: "schedule-toggle".into(),
                id: "schedule-1".into(),
                enabled: false,
            },
        ];
        for request in requests {
            let expected = request.request_id().unwrap().to_owned();
            let decoded = decode(encode(&request).unwrap().trim_end()).unwrap();
            assert_eq!(decoded.request_id(), Some(expected.as_str()));
        }
    }

    #[test]
    fn server_events_use_snake_case_tags() {
        let line = encode(&ServerEvent::Ready {
            version: PROTOCOL_VERSION,
            features: vec!["persistent_agents".into()],
        })
        .unwrap();

        assert!(line.contains(r#""type":"ready""#), "got {line}");

        let actions = encode(&ServerEvent::TaskActionsReconciled {
            request_id: "reconcile-1".into(),
            id: "task-1".into(),
            reconciled: 2,
        })
        .unwrap();
        assert!(actions.contains(r#""type":"task_actions_reconciled""#));
    }

    /// `shared/protocol-fixtures/presence.json` is also parsed by the
    /// TypeScript tests, so both copies of the protocol must accept it.
    #[test]
    fn presence_fixtures_parse_in_rust_as_in_typescript() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../shared/protocol-fixtures/presence.json"))
                .unwrap();
        for message in fixtures["client_messages"].as_array().unwrap() {
            let parsed: ClientMessage = serde_json::from_value(message.clone())
                .unwrap_or_else(|error| panic!("{message}: {error}"));
            assert!(parsed.request_id().is_some(), "{message}");
        }
        for event in fixtures["server_events"].as_array().unwrap() {
            let parsed: ServerEvent = serde_json::from_value(event.clone())
                .unwrap_or_else(|error| panic!("{event}: {error}"));
            // Serializing again yields the same wire shape.
            assert_eq!(&serde_json::to_value(&parsed).unwrap(), event);
        }
    }
}
