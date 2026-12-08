/**
 * Canonical TypeScript contract for the Rust core's JSONL protocol.
 * Keep this file aligned with `src/protocol.rs`, `src/event.rs`,
 * `src/session.rs`, `src/provider.rs`, and `src/config/mod.rs`.
 * Both the Ink and Electron clients import these definitions directly.
 */

// Runtime operations are additive to the v3 JSONL contract. New features are
// discovered with runtime_capabilities rather than breaking existing clients.
export const PROTOCOL_VERSION = 4;

/** The one schedule that makes a Teammate the lead. Mirrors `src/runtime.rs`. */
export const LEAD_CHECK_IN_SCHEDULE_ID = "sch_lead_check_in";

/** A background run's reply when there is nothing to report. Mirrors `SILENT_REPLY` in `src/runtime.rs`. */
export const SILENT_REPLY = "NOTHING_TO_REPORT";

/** A Teammate's one ongoing conversation. Mirrors `main_conversation_id` in `src/runtime.rs`. */
export interface AgentPresence {
  agent_id: string;
  state: "idle" | "working" | "waiting_for_workspace" | "needs_you";
  tool: string | null;
  preview: string | null;
  last_reply_at: number | null;
  last_reply_sequence: number;
}

function isAgentPresence(value: unknown): value is AgentPresence {
  return isRecord(value) && isString(value.agent_id) && isString(value.state) && isNumber(value.last_reply_sequence)
    && (value.tool === null || isString(value.tool)) && (value.preview === null || isString(value.preview))
    && (value.last_reply_at === null || isNumber(value.last_reply_at));
}

export interface BrowserView {
  agent_id: string;
  url: string | null;
  title: string | null;
  updated_at: number | null;
  /** The latest JPEG screenshot, base64 encoded. */
  image: string | null;
  in_control: boolean;
}

function isBrowserView(value: unknown): value is BrowserView {
  return isRecord(value) && isString(value.agent_id) && typeof value.in_control === "boolean"
    && (value.url === null || isString(value.url)) && (value.title === null || isString(value.title))
    && (value.updated_at === null || isNumber(value.updated_at)) && (value.image === null || isString(value.image));
}

export interface GroupRecord {
  id: string;
  name: string;
  member_ids: string[];
}

/** One line of a group transcript; a null author is the user. */
export interface GroupMessage {
  id: string;
  task_id: string;
  author_id: string | null;
  text: string;
  status: TaskRecord["status"] | null;
  created_at: number;
}

function isGroupRecord(value: unknown): value is GroupRecord {
  return isRecord(value) && isString(value.id) && isString(value.name) && Array.isArray(value.member_ids) && value.member_ids.every(isString);
}

function isGroupMessage(value: unknown): value is GroupMessage {
  return isRecord(value) && isString(value.id) && isString(value.task_id) && isString(value.text) && isNumber(value.created_at)
    && (value.author_id === null || isString(value.author_id)) && (value.status === null || isString(value.status));
}

export const mainConversationId = (agentId: string): string => `conversation_main_${agentId}`;

export type ProviderProtocol = "OpenAiCompatible" | "Anthropic" | "Gemini";
export type ProviderCategory = "Local" | "Cloud" | "Custom";

export type SupportedProvider = {
  id: string;
  name: string;
  description: string;
  category: ProviderCategory;
  protocol: ProviderProtocol;
  endpoint: string;
  requires_api_key: boolean;
  supports_model_discovery: boolean;
  api_key_env: string | null;
};

export type SupportedModel = {
  id: string;
  name: string;
  description: string | null;
  context_window: number | null;
};

export type ModelConfig = {
  provider: string;
  endpoint: string;
  name: string;
  api_key: string | null;
};

export type ModelConfigInput = Omit<ModelConfig, "api_key"> & {
  api_key?: string | null;
};

export type AppConfig = {
  model: ModelConfig;
  providers: SupportedProvider[];
  provider_api_keys: Record<string, string>;
};

export type AppConfigInput = {
  model: ModelConfigInput;
  providers?: SupportedProvider[];
  provider_api_keys?: Record<string, string>;
};

export type SessionInfo = {
  workspace: string;
  provider: string;
  model: string;
  tools: string[];
};

export type SessionMessage = {
  role: "user" | "assistant" | "tool" | "plan" | "preview" | "system" | "error";
  content: string;
  tool: string | null;
  running: boolean;
  succeeded: boolean | null;
  expanded: boolean;
  elapsed_ms: number | null;
};

export type SessionView = {
  chat_id: string;
  info: SessionInfo;
  messages: SessionMessage[];
  confirmation: { name: string; input: string } | null;
  question?: { question_id: string; prompt: string; choices: string[] } | null;
  busy: boolean;
  fresh: boolean;
  status: string;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cost_usd_micros: number;
    /** Calls with unknown cost. Older cores omit it. */
    unpriced_calls?: number;
  };
  elapsed_ms: number | null;
  /** Safe shell commands run without asking. Older cores omit it. */
  auto_mode?: boolean;
};

export type ChatSummary = {
  id: string;
  created_at: number;
  updated_at: number;
  workspace: string;
  title: string;
  messages: number;
  summary: string | null;
};

export type ArchivedMessage = SessionMessage;

export type ChatArchive = {
  id: string;
  created_at: number;
  updated_at: number;
  info: SessionInfo;
  messages: ArchivedMessage[];
  summary: string | null;
};

export type AgentKind = "code" | "teammates";
export type AgentStatus = "created" | "idle" | "active" | "waiting" | "paused" | "recovering" | "stopped" | "error";
export type TaskStatus = "queued" | "running" | "waiting_for_approval" | "waiting_for_input" | "paused" | "completed" | "failed" | "cancelled" | "interrupted";
export type MemoryScope = "user" | "agent" | "project" | "conversation" | "task";

export type PermissionProfile = {
  allowed_tools: string[];
  denied_tools: string[];
  auto_approve_read_only: boolean;
  require_approval_for_mutations: boolean;
  allow_network: boolean;
};

/** Summed model usage. The cost is a lower bound while unpriced_calls > 0. */
export type UsageTotals = {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd_micros: number;
  unpriced_calls: number;
  unreported_calls: number;
};

export type UsageSummary = {
  /** Since local midnight. */
  today: UsageTotals;
  all_time: UsageTotals;
  /** Why queued work is waiting for the daily budget to reset. */
  blocked?: string | null;
  tasks: Array<{ task_id: string; totals: UsageTotals }>;
};

export type AgentConfiguration = {
  system_prompt: string;
  specialization: string | null;
  mascot: string;
  use_global_context: boolean;
  skills: string[];
  provider: string | null;
  model: string | null;
  endpoint: string | null;
  workspace: string | null;
  allowed_workspaces: string[];
  enabled_tools: string[];
  network_access?: boolean | null;
  permissions: PermissionProfile;
  max_concurrent_tasks: number;
  /** Spending limits; omitted means no limit. Older cores ignore them. */
  daily_budget_usd?: number | null;
  daily_token_budget?: number | null;
  task_budget_usd?: number | null;
  task_token_budget?: number | null;
  recover_interrupted_tasks: boolean;
};

export type AgentRecord = {
  id: string;
  name: string;
  description: string | null;
  kind: AgentKind;
  status: AgentStatus;
  configuration: AgentConfiguration;
  configuration_revision: number;
  created_at: number;
  updated_at: number;
};

export type TaskRecord = {
  id: string;
  conversation_id: string;
  parent_task_id: string | null;
  origin_trigger_id?: string | null;
  delegation_depth: number;
  permission_ceiling: PermissionProfile | null;
  agent_id: string;
  title: string;
  request: string;
  status: TaskStatus;
  workspace: string | null;
  checkpoint: unknown | null;
  error: string | null;
  attempt: number;
  recover_on_restart: boolean;
  schedule_id: string | null;
  created_at: number;
  updated_at: number;
};

export type TaskActionRecord = {
  id: string;
  task_id: string;
  sequence: number;
  attempt: number;
  tool_name: string;
  input: string;
  output: string | null;
  status: "started" | "finished" | "failed" | "uncertain" | "reconciled";
  started_at: number;
  updated_at: number;
  finished_at: number | null;
  reconciliation: string | null;
};

export type InstalledPlugin = { id: string; enabled: boolean; installed_at: number };
export type PluginToolManifest = { name: string; description: string; model_guide?: string | null; read_only: boolean; requires_network: boolean; input_schema?: unknown };
export type PluginManifest = { schema_version: number; id: string; name: string; version: string; description: string; command: string; args: string[]; tools: PluginToolManifest[] };
export type PluginEntry = [InstalledPlugin, PluginManifest];
export type McpServerConfig = { id: string; name: string; transport: "stdio" | "http"; url: string | null; headers: Record<string, string>; command: string; args: string[]; env: Record<string, string>; enabled: boolean; catalog_id?: string | null; /** Signs in with OAuth instead of a fixed header. */ oauth?: boolean; /** A sign-in is saved. Reported by Core, never sent back. */ signed_in?: boolean };
export type McpCatalogInput = { key: string; label: string; secret: boolean; required: boolean; default?: string };
/** Empty fields are left off the wire. `{{KEY}}` marks where an input goes. */
export type McpCatalogOption = { id: string; label: string; transport: "stdio" | "http"; auth: "none" | "api_key" | "oauth"; url?: string; headers?: Record<string, string>; command?: string; args?: string[]; env?: Record<string, string>; inputs?: McpCatalogInput[] };
export type McpCatalogEntry = { id: string; name: string; publisher: string; description: string; category: string; docs_url: string; verified_at: string; notes?: string[]; options: McpCatalogOption[] };
export type McpCatalog = { entries: McpCatalogEntry[]; source: string; warning: string | null };
export const DEFAULT_MCP_CATALOG_URL = "https://raw.githubusercontent.com/TheLumaTeam/mcps/main/index.json";

export type MemoryEntry = {
  id: string;
  scope: MemoryScope;
  scope_id: string;
  content: string;
  source: string | null;
  created_at: number;
  updated_at: number;
};

export type ScheduleRecord = {
  id: string;
  agent_id: string;
  title: string;
  prompt: string;
  run_at: number | null;
  every_seconds: number | null;
  /** Calendar recurrence in local time; days run Monday = 1, and none means daily. */
  recurrence?: { times: string[]; days: number[] } | null;
  enabled: boolean;
  next_run_at: number;
  last_run_at: number | null;
  created_at: number;
};

export type EventTriggerRecord = {
  id: string;
  agent_id: string;
  title: string;
  prompt: string;
  event_type: "task.completed" | "task.failed" | "approval.requested" | "memory.created";
  cooldown_seconds: number;
  enabled: boolean;
  last_triggered_at: number | null;
  created_after_sequence: number;
  created_at: number;
};

export type RuntimeEvent = {
  sequence: number;
  event_id: string;
  agent_id: string | null;
  task_id: string | null;
  event_type: string;
  payload: unknown;
  created_at: number;
};

export type ApprovalRecord = {
  id: string;
  agent_id: string;
  task_id: string;
  tool: string;
  arguments: string;
  status: string;
  created_at: number;
  resolved_at: number | null;
};

export type ClientMessage =
  | { type: "prompt"; data: { text: string } }
  | { type: "confirm"; data: { allowed: boolean } }
  | { type: "answer_question"; data: { question_id: string; answer: string } }
  | { type: "cancel" }
  | { type: "rollback"; data: { index: number } }
  | { type: "toggle_expanded"; data: { index: number } }
  | { type: "compact_context" }
  | { type: "get_session" }
  | { type: "get_commands"; data: { request_id: string } }
  | { type: "run_command"; data: { request_id: string; id: string; query: string | null } }
  | { type: "get_setup_config"; data: { request_id: string } }
  | { type: "save_setup_config"; data: { request_id: string; config: AppConfigInput } }
  | { type: "get_providers"; data: { request_id: string } }
  | {
      type: "get_models";
      data: {
        request_id: string;
        provider: SupportedProvider;
        api_key: string | null;
        endpoint: string | null;
      };
    }
  | {
      type: "test_provider";
      data: {
        request_id: string;
        provider: SupportedProvider;
        api_key: string | null;
        endpoint: string | null;
        model: string;
      };
    }
  | { type: "set_model"; data: { request_id: string; model: string } }
  | { type: "set_session_model"; data: { request_id: string; model: ModelConfig } }
  | { type: "history_list"; data: { request_id: string } }
  | { type: "history_show"; data: { request_id: string; id: string } }
  | { type: "history_delete"; data: { request_id: string; id: string } }
  | { type: "history_prune"; data: { request_id: string } }
  | { type: "summary_add"; data: { request_id: string; id: string; summary: string } }
  | { type: "start_dashboard"; data: { request_id: string; host: string; port: number } }
  | { type: "agents_list"; data: { request_id: string } }
  | { type: "agent_create"; data: { request_id: string; name: string; description: string | null; kind: AgentKind; configuration: AgentConfiguration; welcome?: boolean } }
  | { type: "agent_delete"; data: { request_id: string; id: string } }
  | { type: "agent_update"; data: { request_id: string; id: string; name: string | null; description: string | null; configuration: AgentConfiguration | null } }
  | { type: "agent_set_status"; data: { request_id: string; id: string; status: AgentStatus } }
  | { type: "tasks_list"; data: { request_id: string; agent_id: string | null; limit: number | null } }
  | { type: "task_create"; data: { request_id: string; agent_id: string; request: string; title: string | null; workspace: string | null; recover_on_restart: boolean; conversation_id?: string | null } }
  | { type: "task_cancel"; data: { request_id: string; id: string } }
  | { type: "check_in_set"; data: { request_id: string; agent_id: string | null } }
  | { type: "browser_view"; data: { request_id: string; agent_id: string } }
  | { type: "browser_take_control"; data: { request_id: string; agent_id: string } }
  | { type: "browser_release"; data: { request_id: string; agent_id: string } }
  | { type: "browser_clear"; data: { request_id: string; agent_id: string } }
  | { type: "groups_list"; data: { request_id: string } }
  | { type: "group_create"; data: { request_id: string; name: string; member_ids: string[] } }
  | { type: "group_delete"; data: { request_id: string; id: string } }
  | { type: "group_post"; data: { request_id: string; id: string; message: string } }
  | { type: "group_transcript"; data: { request_id: string; id: string } }
  | { type: "agent_presence_list"; data: { request_id: string } }
  | { type: "runtime_subscribe"; data: { request_id: string } }
  | { type: "task_steer"; data: { request_id: string; id: string; message: string } }
  | { type: "task_answer_question"; data: { request_id: string; id: string; question_id: string; answer: string } }
  | { type: "task_retry"; data: { request_id: string; id: string } }
  | { type: "task_actions_list"; data: { request_id: string; id: string } }
  | { type: "task_actions_reconcile"; data: { request_id: string; id: string; acknowledgement: string } }
  | { type: "task_rename"; data: { request_id: string; id: string; title: string } }
  | { type: "task_delete"; data: { request_id: string; id: string } }
  | { type: "plugins_list"; data: { request_id: string } }
  | { type: "plugin_install"; data: { request_id: string; path: string } }
  | { type: "plugin_set_enabled"; data: { request_id: string; id: string; enabled: boolean } }
  | { type: "plugin_uninstall"; data: { request_id: string; id: string } }
  | { type: "mcp_list"; data: { request_id: string } }
  | { type: "mcp_catalog"; data: { request_id: string } }
  | { type: "mcp_catalog_install"; data: { request_id: string; entry_id: string; option_id: string; inputs: Record<string, string> } }
  | { type: "mcp_add_stdio"; data: { request_id: string; id: string; command: string; args: string[]; env: Record<string, string> } }
  | { type: "mcp_add_http"; data: { request_id: string; id: string; url: string; headers: Record<string, string> } }
  | { type: "mcp_set_enabled"; data: { request_id: string; id: string; enabled: boolean } }
  | { type: "mcp_update"; data: { request_id: string; server: McpServerConfig } }
  | { type: "mcp_remove"; data: { request_id: string; id: string } }
  /** Opens the browser and answers with mcp_saved once the user finishes, which can take minutes. Needs the "mcp_oauth" capability. */
  | { type: "mcp_sign_in"; data: { request_id: string; id: string } }
  | { type: "mcp_sign_out"; data: { request_id: string; id: string } }
  | { type: "approvals_list"; data: { request_id: string } }
  | { type: "approval_resolve"; data: { request_id: string; id: string; allowed: boolean } }
  | { type: "memory_list"; data: { request_id: string; scope: MemoryScope; scope_id: string; query: string | null; limit: number | null } }
  | { type: "memory_add"; data: { request_id: string; scope: MemoryScope; scope_id: string; content: string; source: string | null } }
  | { type: "memory_delete"; data: { request_id: string; id: string } }
  | { type: "schedules_list"; data: { request_id: string; agent_id: string | null } }
  | { type: "schedule_create"; data: { request_id: string; agent_id: string; title: string; prompt: string; run_at: number | null; every_seconds: number | null } }
  | { type: "schedule_delete"; data: { request_id: string; id: string } }
  | { type: "schedule_set_enabled"; data: { request_id: string; id: string; enabled: boolean } }
  | { type: "event_triggers_list"; data: { request_id: string; agent_id: string | null } }
  | { type: "event_trigger_create"; data: { request_id: string; agent_id: string; title: string; prompt: string; event_type: EventTriggerRecord["event_type"]; cooldown_seconds: number } }
  | { type: "event_trigger_delete"; data: { request_id: string; id: string } }
  | { type: "event_trigger_set_enabled"; data: { request_id: string; id: string; enabled: boolean } }
  | { type: "events_since"; data: { request_id: string; sequence: number; limit: number | null; agent_id?: string | null } }
  | { type: "runtime_capabilities"; data: { request_id: string } }
  | { type: "usage_summary"; data: { request_id: string; agent_id: string } };

export type AgentEvent =
  | { type: "Status"; data: { state: "idle" | "thinking" | "doing" | "talking" | "waiting" | "error" } }
  | { type: "Cancelled" }
  | { type: "TextDelta"; data: string }
  | { type: "Thinking" }
  | { type: "PlanGenerated"; data: string }
  | { type: "ChangePreview"; data: { path: string; diff: string } }
  | { type: "ToolStarted"; data: { name: string; input: string } }
  | { type: "ToolFinished"; data: { name: string; duration_ms: number; failed: boolean; diff?: string | null; output?: string | null; error?: string | null } }
  | { type: "ConfirmationRequired"; data: { name: string; input: string } }
  | { type: "WorkspaceRequired" }
  | { type: "SteerApplied"; data: { steer_id: string } }
  | { type: "QuestionRequired"; data: { question_id: string; prompt: string; choices: string[] } }
  | { type: "SystemMessage"; data: string }
  | { type: "Error"; data: string }
  | { type: "BudgetExceeded"; data: { reason: string } }
  | { type: "Usage"; data: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost_usd: number; priced?: boolean; cache_read_tokens?: number; cache_write_tokens?: number; provider?: string; model?: string; reported?: boolean } }
  | { type: "Finished" }
  | { type: "ToolProgress"; data: { name: string; output: string; progress_percent: number | null } }
  | { type: "SessionInfo"; data: { workspace: string; model: string; provider: string; tool_count: number; messages_count: number } }
  | { type: "ThinkingContent"; data: string };

export type ServerEvent =
  | { type: "ready"; data: { version: number; features?: string[] } }
  | { type: "agent"; data: { event: AgentEvent } }
  | { type: "session"; data: { session: SessionView } }
  | { type: "commands"; data: { request_id: string; commands: CommandDescriptor[] } }
  | { type: "command_output"; data: { request_id: string; id: string; content: string } }
  | { type: "error"; data: { request_id: string | null; message: string; category: "transient" | "fatal" | "initialization_failed" } }
  | { type: "setup_config"; data: { request_id: string; config: AppConfig } }
  | { type: "setup_saved"; data: { request_id: string } }
  | { type: "providers"; data: { request_id: string; providers: SupportedProvider[] } }
  | { type: "models"; data: { request_id: string; models: SupportedModel[] } }
  | { type: "provider_tested"; data: { request_id: string } }
  | { type: "model_changed"; data: { request_id: string; provider: string; model: string } }
  | { type: "history_list"; data: { request_id: string; chats: ChatSummary[] } }
  | { type: "history_chat"; data: { request_id: string; chat: ChatArchive } }
  | { type: "history_deleted"; data: { request_id: string; id: string; deleted: boolean } }
  | { type: "history_pruned"; data: { request_id: string; removed: number } }
  | { type: "summary_saved"; data: { request_id: string; id: string } }
  | { type: "dashboard_started"; data: { request_id: string; address: string } }
  | { type: "agents"; data: { request_id: string; agents: AgentRecord[] } }
  | { type: "agent_saved"; data: { request_id: string; agent: AgentRecord } }
  | { type: "agent_deleted"; data: { request_id: string; id: string; deleted: boolean } }
  | { type: "tasks"; data: { request_id: string; tasks: TaskRecord[] } }
  | { type: "task_saved"; data: { request_id: string; task: TaskRecord } }
  | { type: "task_actions"; data: { request_id: string; id: string; actions: TaskActionRecord[] } }
  | { type: "task_actions_reconciled"; data: { request_id: string; id: string; reconciled: number } }
  | { type: "task_deleted"; data: { request_id: string; id: string; deleted: boolean } }
  | { type: "plugins"; data: { request_id: string; plugins: PluginEntry[] } }
  | { type: "plugin_saved"; data: { request_id: string; plugin: InstalledPlugin } }
  | { type: "plugin_deleted"; data: { request_id: string; id: string; deleted: boolean } }
  | { type: "mcp_servers"; data: { request_id: string; servers: McpServerConfig[] } }
  | { type: "mcp_catalog_result"; data: { request_id: string } & McpCatalog }
  | { type: "mcp_saved"; data: { request_id: string; server: McpServerConfig } }
  | { type: "mcp_deleted"; data: { request_id: string; id: string; deleted: boolean } }
  | { type: "approvals"; data: { request_id: string; approvals: ApprovalRecord[] } }
  | { type: "approval_resolved"; data: { request_id: string; approval: ApprovalRecord } }
  | { type: "memory"; data: { request_id: string; entries: MemoryEntry[] } }
  | { type: "memory_saved"; data: { request_id: string; entry: MemoryEntry } }
  | { type: "memory_deleted"; data: { request_id: string; deleted: boolean } }
  | { type: "schedules"; data: { request_id: string; schedules: ScheduleRecord[] } }
  | { type: "schedule_saved"; data: { request_id: string; schedule: ScheduleRecord } }
  | { type: "schedule_deleted"; data: { request_id: string; deleted: boolean } }
  | { type: "event_triggers"; data: { request_id: string; triggers: EventTriggerRecord[] } }
  | { type: "event_trigger_saved"; data: { request_id: string; trigger: EventTriggerRecord } }
  | { type: "event_trigger_deleted"; data: { request_id: string; deleted: boolean } }
  | { type: "agent_presence"; data: { request_id: string; presence: AgentPresence[] } }
  | { type: "browser_view"; data: { request_id: string; view: BrowserView } }
  | { type: "groups"; data: { request_id: string; groups: GroupRecord[] } }
  | { type: "group_transcript"; data: { request_id: string; messages: GroupMessage[] } }
  | { type: "runtime_subscribed"; data: { request_id: string } }
  | { type: "runtime_update"; data: { events: RuntimeEvent[] } }
  | { type: "runtime_events"; data: { request_id: string; events: RuntimeEvent[] } }
  | { type: "runtime_capabilities"; data: { request_id: string; features: string[]; storage_schema: number } }
  | { type: "usage_summary"; data: { request_id: string; agent_id: string; summary: UsageSummary } }
  | { type: "runtime_notice"; data: { event: RuntimeEvent } };

export type CommandDescriptor = {
  id: string;
  command: string;
  description: string;
  category: string;
  shortcut: string | null;
};

export function encodeClientMessage(message: ClientMessage): string {
  return `${JSON.stringify(message)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isString(value);
}

export function isSupportedProvider(value: unknown): value is SupportedProvider {
  if (!isRecord(value)) return false;
  return isString(value.id) && isString(value.name) && isString(value.description)
    && ["Local", "Cloud", "Custom"].includes(String(value.category))
    && ["OpenAiCompatible", "Anthropic", "Gemini"].includes(String(value.protocol))
    && isString(value.endpoint) && typeof value.requires_api_key === "boolean"
    && typeof value.supports_model_discovery === "boolean"
    && isNullableString(value.api_key_env);
}

function isModel(value: unknown): value is SupportedModel {
  if (!isRecord(value)) return false;
  return isString(value.id) && isString(value.name)
    && isNullableString(value.description)
    && (value.context_window === null || isNumber(value.context_window));
}

function isModelConfig(value: unknown): value is ModelConfig {
  if (!isRecord(value)) return false;
  return isString(value.provider) && isString(value.endpoint)
    && isString(value.name) && isNullableString(value.api_key);
}

function isModelConfigInput(value: unknown): value is ModelConfigInput {
  if (!isRecord(value)) return false;
  return isString(value.provider) && isString(value.endpoint)
    && isString(value.name)
    && (value.api_key === undefined || isNullableString(value.api_key));
}

export function isAppConfig(value: unknown): value is AppConfig {
  if (!isRecord(value)) return false;
  return isModelConfig(value.model)
    && Array.isArray(value.providers) && value.providers.every(isSupportedProvider)
    && isRecord(value.provider_api_keys)
    && Object.values(value.provider_api_keys).every(isString);
}

export function isAppConfigInput(value: unknown): value is AppConfigInput {
  if (!isRecord(value) || !isModelConfigInput(value.model)) {
    return false;
  }
  const validProviders = value.providers === undefined
    || (Array.isArray(value.providers) && value.providers.every(isSupportedProvider));
  const validKeys = value.provider_api_keys === undefined
    || (isRecord(value.provider_api_keys) && Object.values(value.provider_api_keys).every(isString));
  return validProviders && validKeys;
}

function isAgentEvent(value: unknown): value is AgentEvent {
  if (!isRecord(value) || !isString(value.type)) return false;
  const data = value.data;
  switch (value.type) {
    case "Thinking":
    case "Finished":
    case "Cancelled":
      return data === undefined;
    case "TextDelta":
    case "PlanGenerated":
    case "SystemMessage":
    case "Error":
    case "ThinkingContent":
      return isString(data);
    case "Status":
      return isRecord(data) && ["idle", "thinking", "doing", "talking", "waiting", "error"].includes(String(data.state));
    case "ChangePreview":
      return isRecord(data) && isString(data.path) && isString(data.diff);
    case "ToolStarted":
    case "ConfirmationRequired":
      return isRecord(data) && isString(data.name) && isString(data.input);
    case "SteerApplied":
      return isRecord(data) && isString(data.steer_id);
    case "QuestionRequired":
      return isRecord(data) && isString(data.question_id) && isString(data.prompt)
        && Array.isArray(data.choices) && data.choices.every(isString);
    case "ToolFinished":
      return isRecord(data) && isString(data.name) && isNumber(data.duration_ms)
        && typeof data.failed === "boolean"
        && (data.diff === undefined || data.diff === null || isString(data.diff))
        && (data.output === undefined || data.output === null || isString(data.output))
        && (data.error === undefined || data.error === null || isString(data.error));
    case "BudgetExceeded":
      return isRecord(data) && isString(data.reason);
    case "Usage":
      return isRecord(data) && isNumber(data.prompt_tokens)
        && isNumber(data.completion_tokens) && isNumber(data.total_tokens)
        && isNumber(data.cost_usd);
    case "ToolProgress":
      return isRecord(data) && isString(data.name) && isString(data.output)
        && (data.progress_percent === null || isNumber(data.progress_percent));
    case "SessionInfo":
      return isRecord(data) && isString(data.workspace) && isString(data.model)
        && isString(data.provider) && isNumber(data.tool_count)
        && isNumber(data.messages_count);
    default:
      return false;
  }
}

function isSessionView(value: unknown): value is SessionView {
  if (!isRecord(value) || !isString(value.chat_id) || !isRecord(value.info) || !isString(value.info.workspace)
    || !isString(value.info.provider) || !isString(value.info.model)
    || !Array.isArray(value.info.tools) || !value.info.tools.every(isString)
    || !Array.isArray(value.messages) || !value.messages.every((message) => {
      if (!isRecord(message)) return false;
      return ["user", "assistant", "tool", "plan", "preview", "system", "error"].includes(String(message.role))
        && isString(message.content) && isNullableString(message.tool)
        && typeof message.running === "boolean"
        && (message.succeeded === null || typeof message.succeeded === "boolean")
        && typeof message.expanded === "boolean"
        && (message.elapsed_ms === null || isNumber(message.elapsed_ms));
    })) return false;
  const confirmation = value.confirmation;
  const validConfirmation = confirmation === null || (isRecord(confirmation)
    && isString(confirmation.name) && isString(confirmation.input));
  const question = value.question;
  const validQuestion = question === undefined || question === null || (isRecord(question)
    && isString(question.question_id) && isString(question.prompt)
    && Array.isArray(question.choices) && question.choices.every(isString));
  if (!validConfirmation || !validQuestion || typeof value.busy !== "boolean" || typeof value.fresh !== "boolean"
    || !isString(value.status) || !isRecord(value.usage) || !isNumber(value.usage.prompt_tokens)
    || !isNumber(value.usage.completion_tokens) || !isNumber(value.usage.total_tokens)
    || !isNumber(value.usage.cost_usd_micros)
    || !(value.elapsed_ms === null || isNumber(value.elapsed_ms))) return false;
  return true;
}

function isChatSummary(value: unknown): value is ChatSummary {
  return isRecord(value) && isString(value.id) && isNumber(value.created_at)
    && isNumber(value.updated_at) && isString(value.workspace) && isString(value.title)
    && isNumber(value.messages) && isNullableString(value.summary);
}

function isChatArchive(value: unknown): value is ChatArchive {
  return isRecord(value) && isString(value.id) && isNumber(value.created_at)
    && isNumber(value.updated_at) && isRecord(value.info)
    && isString(value.info.workspace) && isString(value.info.provider)
    && isString(value.info.model) && Array.isArray(value.info.tools)
    && value.info.tools.every(isString) && Array.isArray(value.messages)
    && value.messages.every((message) => isRecord(message)
      && ["user", "assistant", "tool", "plan", "preview", "system", "error"].includes(String(message.role))
      && isString(message.content) && isNullableString(message.tool)
      && typeof message.running === "boolean"
      && (message.succeeded === null || typeof message.succeeded === "boolean")
      && typeof message.expanded === "boolean"
      && (message.elapsed_ms === null || isNumber(message.elapsed_ms)))
    && isNullableString(value.summary);
}

function isAgentRecord(value: unknown): value is AgentRecord {
  if (!isRecord(value) || !isRecord(value.configuration)) return false;
  const config = value.configuration;
  if (!isRecord(config.permissions)) return false;
  const permissions = config.permissions;
  return isString(value.id) && isString(value.name) && isNullableString(value.description)
    && ["code", "teammates"].includes(String(value.kind))
    && ["created", "idle", "active", "waiting", "paused", "recovering", "stopped", "error"].includes(String(value.status))
    && isString(config.system_prompt) && isNullableString(config.specialization)
    && isString(config.mascot) && typeof config.use_global_context === "boolean"
    && isNullableString(config.provider) && isNullableString(config.model)
    && isNullableString(config.endpoint) && isNullableString(config.workspace)
    && Array.isArray(config.skills) && config.skills.every(isString)
    && Array.isArray(config.allowed_workspaces) && config.allowed_workspaces.every(isString)
    && Array.isArray(config.enabled_tools) && config.enabled_tools.every(isString)
    && (config.network_access === undefined || config.network_access === null || typeof config.network_access === "boolean")
    && Array.isArray(permissions.allowed_tools) && permissions.allowed_tools.every(isString)
    && Array.isArray(permissions.denied_tools) && permissions.denied_tools.every(isString)
    && typeof permissions.auto_approve_read_only === "boolean"
    && typeof permissions.require_approval_for_mutations === "boolean"
    && typeof permissions.allow_network === "boolean"
    && isNumber(config.max_concurrent_tasks) && typeof config.recover_interrupted_tasks === "boolean"
    && isNumber(value.configuration_revision) && isNumber(value.created_at) && isNumber(value.updated_at);
}

function isTaskRecord(value: unknown): value is TaskRecord {
  return isRecord(value) && isString(value.id) && isString(value.conversation_id) && isString(value.agent_id)
    && isString(value.title) && isString(value.request)
    && ["queued", "running", "waiting_for_approval", "waiting_for_input", "paused", "completed", "failed", "cancelled", "interrupted"].includes(String(value.status))
    && isNullableString(value.workspace) && (value.checkpoint === null || value.checkpoint !== undefined)
    && isNullableString(value.error) && isNumber(value.attempt)
    && typeof value.recover_on_restart === "boolean" && isNullableString(value.schedule_id)
    && isNullableString(value.parent_task_id) && isNumber(value.delegation_depth)
    && (value.permission_ceiling === null || isPermissionProfile(value.permission_ceiling))
    && isNumber(value.created_at) && isNumber(value.updated_at);
}

function isTaskActionRecord(value: unknown): value is TaskActionRecord {
  return isRecord(value) && isString(value.id) && isString(value.task_id)
    && isNumber(value.sequence) && isNumber(value.attempt) && isString(value.tool_name)
    && isString(value.input) && isNullableString(value.output)
    && ["started", "finished", "failed", "uncertain", "reconciled"].includes(String(value.status))
    && isNumber(value.started_at) && isNumber(value.updated_at)
    && (value.finished_at === null || isNumber(value.finished_at))
    && isNullableString(value.reconciliation);
}

function isPermissionProfile(value: unknown): value is PermissionProfile {
  return isRecord(value) && Array.isArray(value.allowed_tools) && value.allowed_tools.every(isString)
    && Array.isArray(value.denied_tools) && value.denied_tools.every(isString)
    && typeof value.auto_approve_read_only === "boolean"
    && typeof value.require_approval_for_mutations === "boolean"
    && typeof value.allow_network === "boolean";
}

function isMemoryEntry(value: unknown): value is MemoryEntry {
  return isRecord(value) && isString(value.id)
    && ["user", "agent", "project", "conversation", "task"].includes(String(value.scope))
    && isString(value.scope_id) && isString(value.content) && isNullableString(value.source)
    && isNumber(value.created_at) && isNumber(value.updated_at);
}

function isScheduleRecord(value: unknown): value is ScheduleRecord {
  return isRecord(value) && isString(value.id) && isString(value.agent_id)
    && isString(value.title) && isString(value.prompt)
    && (value.run_at === null || isNumber(value.run_at))
    && (value.every_seconds === null || isNumber(value.every_seconds))
    && typeof value.enabled === "boolean" && isNumber(value.next_run_at)
    && (value.last_run_at === null || isNumber(value.last_run_at)) && isNumber(value.created_at);
}

function isEventTriggerRecord(value: unknown): value is EventTriggerRecord {
  return isRecord(value) && isString(value.id) && isString(value.agent_id)
    && isString(value.title) && isString(value.prompt)
    && ["task.completed", "task.failed", "approval.requested", "memory.created"].includes(String(value.event_type))
    && isNumber(value.cooldown_seconds) && typeof value.enabled === "boolean"
    && (value.last_triggered_at === null || isNumber(value.last_triggered_at))
    && isNumber(value.created_after_sequence) && isNumber(value.created_at);
}

function isRuntimeEvent(value: unknown): value is RuntimeEvent {
  return isRecord(value) && isNumber(value.sequence) && isString(value.event_id)
    && isNullableString(value.agent_id) && isNullableString(value.task_id)
    && isString(value.event_type) && "payload" in value && isNumber(value.created_at);
}

function isApprovalRecord(value: unknown): value is ApprovalRecord {
  return isRecord(value) && isString(value.id) && isString(value.agent_id)
    && isString(value.task_id) && isString(value.tool) && isString(value.arguments)
    && isString(value.status) && isNumber(value.created_at)
    && (value.resolved_at === null || isNumber(value.resolved_at));
}

/** Parse and validate the complete JSONL event payload before either client handles it. */
function isUsageTotals(value: unknown): value is UsageTotals {
  return isRecord(value)
    && ["calls", "prompt_tokens", "completion_tokens", "total_tokens", "cache_read_tokens", "cache_write_tokens", "cost_usd_micros", "unpriced_calls", "unreported_calls"]
      .every((key) => isNumber(value[key]));
}

function isUsageSummary(value: unknown): value is UsageSummary {
  return isRecord(value) && isUsageTotals(value.today) && isUsageTotals(value.all_time)
    && Array.isArray(value.tasks)
    && value.tasks.every((task) => isRecord(task) && isString(task.task_id) && isUsageTotals(task.totals));
}

export function parseServerEvent(line: string): ServerEvent {
  const value: unknown = JSON.parse(line);
  if (!isRecord(value) || !isString(value.type) || !isRecord(value.data)) {
    throw new Error("Core sent a message without a valid protocol envelope.");
  }
  const data = value.data;
  let valid = false;
  switch (value.type) {
    case "ready": valid = isNumber(data.version) && Number.isInteger(data.version)
      && (data.features === undefined || (Array.isArray(data.features) && data.features.every(isString))); break;
    case "agent": valid = isAgentEvent(data.event); break;
    case "session": valid = isSessionView(data.session); break;
    case "commands": valid = isString(data.request_id) && Array.isArray(data.commands)
      && data.commands.every((item) => isRecord(item) && isString(item.id) && isString(item.command)
        && isString(item.description) && isString(item.category) && isNullableString(item.shortcut)); break;
    case "command_output": valid = isString(data.request_id) && isString(data.id) && isString(data.content); break;
    case "error": valid = isNullableString(data.request_id) && isString(data.message)
      && ["transient", "fatal", "initialization_failed"].includes(String(data.category)); break;
    case "setup_config": valid = isString(data.request_id) && isAppConfig(data.config); break;
    case "setup_saved":
    case "provider_tested": valid = isString(data.request_id); break;
    case "providers": valid = isString(data.request_id) && Array.isArray(data.providers)
      && data.providers.every(isSupportedProvider); break;
    case "models": valid = isString(data.request_id) && Array.isArray(data.models)
      && data.models.every(isModel); break;
    case "model_changed": valid = isString(data.request_id) && isString(data.provider)
      && isString(data.model); break;
    case "history_list": valid = isString(data.request_id) && Array.isArray(data.chats)
      && data.chats.every(isChatSummary); break;
    case "history_chat": valid = isString(data.request_id) && isChatArchive(data.chat); break;
    case "history_deleted": valid = isString(data.request_id) && isString(data.id) && typeof data.deleted === "boolean"; break;
    case "history_pruned": valid = isString(data.request_id) && isNumber(data.removed) && Number.isInteger(data.removed) && data.removed >= 0; break;
    case "summary_saved": valid = isString(data.request_id) && isString(data.id); break;
    case "dashboard_started": valid = isString(data.request_id) && isString(data.address); break;
    case "agents": valid = isString(data.request_id) && Array.isArray(data.agents) && data.agents.every(isAgentRecord); break;
    case "agent_saved": valid = isString(data.request_id) && isAgentRecord(data.agent); break;
    case "agent_deleted": valid = isString(data.request_id) && isString(data.id) && typeof data.deleted === "boolean"; break;
    case "tasks": valid = isString(data.request_id) && Array.isArray(data.tasks) && data.tasks.every(isTaskRecord); break;
    case "task_saved": valid = isString(data.request_id) && isTaskRecord(data.task); break;
    case "task_actions": valid = isString(data.request_id) && isString(data.id)
      && Array.isArray(data.actions) && data.actions.every(isTaskActionRecord); break;
    case "task_actions_reconciled": valid = isString(data.request_id) && isString(data.id)
      && isNumber(data.reconciled) && Number.isInteger(data.reconciled) && data.reconciled >= 0; break;
    case "task_deleted": valid = isString(data.request_id) && isString(data.id) && typeof data.deleted === "boolean"; break;
    case "plugins": valid = isString(data.request_id) && Array.isArray(data.plugins); break;
    case "plugin_saved": valid = isString(data.request_id) && isRecord(data.plugin); break;
    case "plugin_deleted": valid = isString(data.request_id) && isString(data.id) && typeof data.deleted === "boolean"; break;
    case "mcp_servers": valid = isString(data.request_id) && Array.isArray(data.servers); break;
    case "mcp_catalog_result": valid = isString(data.request_id) && Array.isArray(data.entries) && isString(data.source) && (data.warning === null || isString(data.warning)); break;
    case "mcp_saved": valid = isString(data.request_id) && isRecord(data.server); break;
    case "mcp_deleted": valid = isString(data.request_id) && isString(data.id) && typeof data.deleted === "boolean"; break;
    case "approvals": valid = isString(data.request_id) && Array.isArray(data.approvals) && data.approvals.every(isApprovalRecord); break;
    case "approval_resolved": valid = isString(data.request_id) && isApprovalRecord(data.approval); break;
    case "memory": valid = isString(data.request_id) && Array.isArray(data.entries) && data.entries.every(isMemoryEntry); break;
    case "memory_saved": valid = isString(data.request_id) && isMemoryEntry(data.entry); break;
    case "memory_deleted": valid = isString(data.request_id) && typeof data.deleted === "boolean"; break;
    case "schedules": valid = isString(data.request_id) && Array.isArray(data.schedules) && data.schedules.every(isScheduleRecord); break;
    case "schedule_saved": valid = isString(data.request_id) && isScheduleRecord(data.schedule); break;
    case "schedule_deleted": valid = isString(data.request_id) && typeof data.deleted === "boolean"; break;
    case "event_triggers": valid = isString(data.request_id) && Array.isArray(data.triggers) && data.triggers.every(isEventTriggerRecord); break;
    case "event_trigger_saved": valid = isString(data.request_id) && isEventTriggerRecord(data.trigger); break;
    case "event_trigger_deleted": valid = isString(data.request_id) && typeof data.deleted === "boolean"; break;
    case "agent_presence": valid = isString(data.request_id) && Array.isArray(data.presence) && data.presence.every(isAgentPresence); break;
    case "browser_view": valid = isString(data.request_id) && isBrowserView(data.view); break;
    case "groups": valid = isString(data.request_id) && Array.isArray(data.groups) && data.groups.every(isGroupRecord); break;
    case "group_transcript": valid = isString(data.request_id) && Array.isArray(data.messages) && data.messages.every(isGroupMessage); break;
    case "runtime_subscribed": valid = isString(data.request_id); break;
    case "runtime_update": valid = Array.isArray(data.events) && data.events.every(isRuntimeEvent); break;
    case "runtime_events": valid = isString(data.request_id) && Array.isArray(data.events) && data.events.every(isRuntimeEvent); break;
    case "usage_summary": valid = isString(data.request_id) && isString(data.agent_id) && isUsageSummary(data.summary); break;
    case "runtime_capabilities": valid = isString(data.request_id) && Array.isArray(data.features) && data.features.every(isString) && isNumber(data.storage_schema); break;
    case "runtime_notice": valid = isRuntimeEvent(data.event); break;
    default: throw new Error(`Core sent an unsupported protocol event: ${value.type}.`);
  }
  if (!valid) throw new Error(`Core sent an invalid ${value.type} event payload.`);
  return value as unknown as ServerEvent;
}

export function assertProtocolVersion(version: number): void {
  if (version !== PROTOCOL_VERSION) {
    throw new Error(
      `Core protocol mismatch: client supports v${PROTOCOL_VERSION}, core uses v${version}. Update Luma's core and clients together.`,
    );
  }
}

/** "$0.42", "at least $0.42", or why there is no figure. */
export function formatUsageCost(totals: UsageTotals): string {
  if (totals.calls === 0) return "$0.00";
  const amount = totals.cost_usd_micros / 1_000_000;
  const text = `$${amount.toFixed(amount > 0 && amount < 1 ? 4 : 2)}`;
  if (totals.unpriced_calls === 0) return text;
  return amount > 0 ? `at least ${text}` : "cost unknown";
}
