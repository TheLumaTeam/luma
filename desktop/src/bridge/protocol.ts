// The window.luma methods that speak the Core protocol. Argument defaults and
// error text match the Electron main process.
import {
  isAppConfigInput,
  isSupportedProvider,
  parseServerEvent,
  type AgentConfiguration,
  type ClientMessage,
  type NotificationSettings,
  type EventSourceKind,
  type VoiceConfig,
  type ServerEvent,
} from "../../../shared/protocol";

export type ProtocolDeps = {
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  subscribe: <T>(event: string, callback: (value: T) => void) => () => void;
  workspacePath: () => Promise<string>;
};

const parse = (value: unknown): ServerEvent => parseServerEvent(JSON.stringify(value));

function defaultAgentConfiguration(workspace: string): AgentConfiguration {
  return {
    system_prompt: "", specialization: null, mascot: "auto", use_global_context: true, provider: null, model: null, endpoint: null, workspace,
    skills: [],
    allowed_workspaces: [workspace], enabled_tools: [],
    permissions: { allowed_tools: ["read_file", "list_directory", "search_files", "find_files", "git_status", "git_diff", "git_changes", "find_symbols", "find_references", "git_log", "git_show", "git_blame", "git_branches", "file_metadata", "find_todos", "count_lines", "inspect_project", "list_skills", "load_skill", "cache_list", "cache_read", "cache_write", "cache_delete", "cache_create_directory", "list_pages", "read_page", "save_page", "delete_page"], denied_tools: [], auto_approve_read_only: true, require_approval_for_mutations: true, allow_network: false },
    max_concurrent_tasks: 1, recover_interrupted_tasks: false,
  };
}

export function createProtocolMethods({ call, subscribe, workspacePath }: ProtocolDeps): Partial<Window["luma"]> {
  // Rust assigns the real request ID.
  const request_id = "";

  type Reply<K extends ServerEvent["type"]> = Extract<ServerEvent, { type: K }> extends { data: infer D } ? D : never;
  async function ask<K extends ServerEvent["type"]>(expected: K, message: ClientMessage): Promise<Reply<K>> {
    const event = parse(await call<unknown>("core_request", { message }));
    if (event.type !== expected) throw new Error(`Unexpected response to request: ${event.type}.`);
    return (event as { data: unknown }).data as Reply<K>;
  }
  const send = (message: ClientMessage) => call<void>("core_send", { message });
  const sent = async (...messages: ClientMessage[]) => {
    for (const message of messages) await send(message);
    return { ok: true };
  };

  const task = async (message: ClientMessage) => (await ask("task_saved", message)).task;
  const schedules = async (message: ClientMessage) => (await ask("schedules", message)).schedules;
  const browser = async (type: "browser_view" | "browser_take_control" | "browser_release" | "browser_clear", agentId: string) =>
    (await ask("browser_view", { type, data: { request_id, agent_id: agentId } })).view;
  const groups = async (message: ClientMessage) => (await ask("groups", message)).groups;
  const transcript = async (message: ClientMessage) => (await ask("group_transcript", message)).messages;
  const mcp = async (message: ClientMessage) => (await ask("mcp_saved", message)).server;

  async function saveConfig(config: unknown) {
    if (!isAppConfigInput(config)) throw new Error("Invalid setup configuration payload.");
    await ask("setup_saved", { type: "save_setup_config", data: { request_id, config } });
    return config;
  }

  const methods = {
    getStatus: () => call<{ connected: boolean }>("core_status"),
    retryConnection: async () => { await call("core_retry"); return { ok: true }; },
    onEvent: (callback: (event: ServerEvent) => void) => subscribe<unknown>("luma:event", (value) => {
      let event: ServerEvent;
      try {
        event = parse(value);
      } catch (reason) {
        const detail = reason instanceof Error ? reason.message : String(reason);
        event = { type: "error", data: { request_id: null, message: `Invalid message from Luma core: ${detail}`, category: "transient" } };
      }
      callback(event);
    }),

    getSession: () => sent({ type: "get_session" }),
    restoreChat: (id: string) => sent({ type: "prompt", data: { text: `/restore ${id}` } }, { type: "get_session" }),
    clearSession: () => sent({ type: "prompt", data: { text: "/clear" } }, { type: "get_session" }),
    prompt: (text: string) => sent({ type: "prompt", data: { text } }),
    confirm: (allowed: boolean) => sent({ type: "confirm", data: { allowed } }),
    answerQuestion: async (questionId: string, answer: string) => {
      if (typeof questionId !== "string" || !questionId.trim() || typeof answer !== "string" || !answer.trim()) {
        throw new Error("A question ID and non-empty answer are required.");
      }
      return sent({ type: "answer_question", data: { question_id: questionId, answer } });
    },
    cancel: () => sent({ type: "cancel" }),

    getHistory: async () => (await ask("history_list", { type: "history_list", data: { request_id } })).chats,
    getCommands: async () => (await ask("commands", { type: "get_commands", data: { request_id } })).commands,
    runCommand: async (id: string, query?: string | null) => (await ask("command_output", { type: "run_command", data: { request_id, id, query: query ?? null } })).content,

    getAgents: async () => (await ask("agents", { type: "agents_list", data: { request_id } })).agents,
    createAgent: async (input: any) => {
      const configuration = input.configuration ?? defaultAgentConfiguration(await workspacePath());
      return (await ask("agent_saved", { type: "agent_create", data: { request_id, name: input.name, description: input.description ?? null, kind: input.kind, configuration, welcome: input.welcome === true } })).agent;
    },
    deleteAgent: async (id: string) => (await ask("agent_deleted", { type: "agent_delete", data: { request_id, id } })).deleted,
    updateAgent: async (input: any) => (await ask("agent_saved", { type: "agent_update", data: { request_id, id: input.id, name: input.name ?? null, description: input.description ?? null, configuration: input.configuration ?? null } })).agent,
    setAgentStatus: async (id: string, status: any) => (await ask("agent_saved", { type: "agent_set_status", data: { request_id, id, status } })).agent,

    getTasks: async (agentId?: string) => (await ask("tasks", { type: "tasks_list", data: { request_id, agent_id: agentId ?? null, limit: 500 } })).tasks,
    getTaskActions: async (id: string) => (await ask("task_actions", { type: "task_actions_list", data: { request_id, id } })).actions,
    reconcileTaskActions: async (id: string, acknowledgement: string) => (await ask("task_actions_reconciled", { type: "task_actions_reconcile", data: { request_id, id, acknowledgement } })).reconciled,
    createTask: async (input: any) => task({ type: "task_create", data: { request_id, agent_id: input.agentId, request: input.request, title: null, workspace: input.workspace ?? (await workspacePath()), recover_on_restart: false, conversation_id: input.conversationId ?? null } }),
    cancelTask: (id: string) => task({ type: "task_cancel", data: { request_id, id } }),
    steerTask: (id: string, message: string) => task({ type: "task_steer", data: { request_id, id, message } }),
    answerTaskQuestion: (id: string, questionId: string, answer: string) => task({ type: "task_answer_question", data: { request_id, id, question_id: questionId, answer } }),
    retryTask: (id: string) => task({ type: "task_retry", data: { request_id, id } }),
    renameTask: (id: string, title: string) => task({ type: "task_rename", data: { request_id, id, title } }),
    deleteTask: async (id: string) => (await ask("task_deleted", { type: "task_delete", data: { request_id, id } })).deleted,

    getRuntimeEvents: async (agentId: string, sequence?: number) => {
      const after = Number.isFinite(sequence) ? Math.max(0, Math.trunc(sequence as number)) : 0;
      return (await ask("runtime_events", { type: "events_since", data: { request_id, sequence: after, limit: 1000, agent_id: agentId } })).events;
    },
    getUsageSummary: async (agentId: string) => (await ask("usage_summary", { type: "usage_summary", data: { request_id, agent_id: agentId } })).summary,
    getNotifications: async (limit = 100, unreadOnly = false) => {
      const reply = await ask("notifications", { type: "notifications_list", data: { request_id, limit, unread_only: unreadOnly } });
      return { notifications: reply.notifications, unread: reply.unread };
    },
    markNotificationsRead: async (ids: string[] | null) => (await ask("notifications_marked", { type: "notifications_mark_read", data: { request_id, ids } })).unread,
    getNotificationSettings: async () => (await ask("notification_settings", { type: "notification_settings_get", data: { request_id } })).settings,
    saveNotificationSettings: async (settings: NotificationSettings) => (await ask("notification_settings", { type: "notification_settings_save", data: { request_id, settings } })).settings,
    getGatewayAutostart: async () => (await ask("gateway_autostart", { type: "gateway_autostart", data: { request_id, enabled: null } })).status,
    setGatewayAutostart: async (enabled: boolean) => (await ask("gateway_autostart", { type: "gateway_autostart", data: { request_id, enabled } })).status,
    subscribeRuntime: async () => { await ask("runtime_subscribed", { type: "runtime_subscribe", data: { request_id } }); },
    setLeadCheckIn: (agentId: string | null) => schedules({ type: "check_in_set", data: { request_id, agent_id: agentId } }),

    getBrowserView: (id: string) => browser("browser_view", id),
    takeBrowserControl: (id: string) => browser("browser_take_control", id),
    releaseBrowser: (id: string) => browser("browser_release", id),
    clearBrowser: (id: string) => browser("browser_clear", id),

    getGroups: () => groups({ type: "groups_list", data: { request_id } }),
    createGroup: (name: string, memberIds: string[]) => groups({ type: "group_create", data: { request_id, name, member_ids: memberIds } }),
    deleteGroup: (id: string) => groups({ type: "group_delete", data: { request_id, id } }),
    postToGroup: (id: string, message: string) => transcript({ type: "group_post", data: { request_id, id, message } }),
    getGroupTranscript: (id: string) => transcript({ type: "group_transcript", data: { request_id, id } }),
    getPresence: async () => (await ask("agent_presence", { type: "agent_presence_list", data: { request_id } })).presence,

    getPlugins: async () => (await ask("plugins", { type: "plugins_list", data: { request_id } })).plugins,
    installPlugin: async (path: string) => (await ask("plugin_saved", { type: "plugin_install", data: { request_id, path } })).plugin,
    setPluginEnabled: async (id: string, enabled: boolean) => (await ask("plugin_saved", { type: "plugin_set_enabled", data: { request_id, id, enabled } })).plugin,
    uninstallPlugin: async (id: string) => (await ask("plugin_deleted", { type: "plugin_uninstall", data: { request_id, id } })).deleted,

    getMcpServers: async () => (await ask("mcp_servers", { type: "mcp_list", data: { request_id } })).servers,
    getMcpCatalog: async () => {
      const { entries, source, warning } = await ask("mcp_catalog_result", { type: "mcp_catalog", data: { request_id } });
      return { entries, source, warning };
    },
    installMcp: (input: any) => mcp({ type: "mcp_catalog_install", data: { request_id, ...input } }),
    addMcpStdio: (input: any) => mcp({ type: "mcp_add_stdio", data: { request_id, ...input } }),
    addMcpHttp: (input: any) => mcp({ type: "mcp_add_http", data: { request_id, ...input } }),
    setMcpEnabled: (id: string, enabled: boolean) => mcp({ type: "mcp_set_enabled", data: { request_id, id, enabled } }),
    updateMcp: (server: any) => mcp({ type: "mcp_update", data: { request_id, server } }),
    removeMcp: async (id: string) => (await ask("mcp_deleted", { type: "mcp_remove", data: { request_id, id } })).deleted,

    getApprovals: async () => (await ask("approvals", { type: "approvals_list", data: { request_id } })).approvals,
    resolveApproval: async (id: string, allowed: boolean) => (await ask("approval_resolved", { type: "approval_resolve", data: { request_id, id, allowed } })).approval,

    getMemory: async (scope: any, scopeId: string) => (await ask("memory", { type: "memory_list", data: { request_id, scope, scope_id: scopeId, query: null, limit: 200 } })).entries,
    addMemory: async (scope: any, scopeId: string, content: string) => (await ask("memory_saved", { type: "memory_add", data: { request_id, scope, scope_id: scopeId, content, source: "desktop" } })).entry,
    deleteMemory: async (id: string) => (await ask("memory_deleted", { type: "memory_delete", data: { request_id, id } })).deleted,

    getSchedules: (agentId?: string) => schedules({ type: "schedules_list", data: { request_id, agent_id: agentId ?? null } }),
    createSchedule: async (input: any) => (await ask("schedule_saved", { type: "schedule_create", data: { request_id, agent_id: input.agentId, title: input.title, prompt: input.prompt, run_at: null, every_seconds: input.everySeconds } })).schedule,
    deleteSchedule: async (id: string) => (await ask("schedule_deleted", { type: "schedule_delete", data: { request_id, id } })).deleted,
    setScheduleEnabled: async (id: string, enabled: boolean) => (await ask("schedule_saved", { type: "schedule_set_enabled", data: { request_id, id, enabled } })).schedule,

    getEventTriggers: async (agentId?: string) => (await ask("event_triggers", { type: "event_triggers_list", data: { request_id, agent_id: agentId ?? null } })).triggers,
    createEventTrigger: async (input: any) => (await ask("event_trigger_saved", { type: "event_trigger_create", data: { request_id, agent_id: input.agentId, title: input.title, prompt: input.prompt, event_type: input.eventType, cooldown_seconds: input.cooldownSeconds, source_id: input.sourceId ?? null, path_filter: input.pathFilter ?? [] } })).trigger,
    getEventSources: async (agentId?: string) => (await ask("event_sources", { type: "event_sources_list", data: { request_id, agent_id: agentId ?? null } })).sources,
    createEventSource: async (input: { agentId: string; kind: EventSourceKind; title: string; workspace?: string | null }) => {
      const reply = await ask("event_source_saved", { type: "event_source_create", data: { request_id, agent_id: input.agentId, kind: input.kind, title: input.title, workspace: input.workspace ?? null } });
      return { source: reply.source, token: reply.token };
    },
    setEventSourceEnabled: async (id: string, enabled: boolean) => (await ask("event_source_saved", { type: "event_source_set_enabled", data: { request_id, id, enabled } })).source,
    getProposals: async (includeResolved = false) => (await ask("proposals", { type: "proposals_list", data: { request_id, agent_id: null, include_resolved: includeResolved } })).proposals,
    resolveProposal: async (id: string, accept: boolean) => {
      const reply = await ask("proposal_resolved", { type: "proposal_resolve", data: { request_id, id, accept } });
      return { proposal: reply.proposal, task: reply.task };
    },
    deleteEventSource: async (id: string) => (await ask("event_source_deleted", { type: "event_source_delete", data: { request_id, id } })).deleted,
    deleteEventTrigger: async (id: string) => (await ask("event_trigger_deleted", { type: "event_trigger_delete", data: { request_id, id } })).deleted,
    setEventTriggerEnabled: async (id: string, enabled: boolean) => (await ask("event_trigger_saved", { type: "event_trigger_set_enabled", data: { request_id, id, enabled } })).trigger,

    getProviders: async () => (await ask("providers", { type: "get_providers", data: { request_id } })).providers,
    getModels: async (provider: unknown, options?: { apiKey?: string; endpoint?: string }) => {
      if (!isSupportedProvider(provider)) throw new Error("Invalid provider payload.");
      return (await ask("models", { type: "get_models", data: { request_id, provider, api_key: options?.apiKey ?? null, endpoint: options?.endpoint ?? null } })).models;
    },
    getSetupConfig: async () => (await ask("setup_config", { type: "get_setup_config", data: { request_id } })).config,
    saveProviderSettings: async (config: unknown) => { await saveConfig(config); return { ok: true }; },
    saveSetupConfig: async (config: unknown) => {
      const saved = await saveConfig(config);
      await ask("model_changed", { type: "set_model", data: { request_id, model: saved.model.name } });
      return { ok: true };
    },
    setSessionModel: async (model: any) => {
      if (typeof model !== "object" || model === null || typeof model.provider !== "string" || typeof model.endpoint !== "string"
        || typeof model.name !== "string" || !(model.api_key === null || typeof model.api_key === "string")) {
        throw new Error("Invalid session model configuration.");
      }
      const { provider, endpoint, name, api_key } = model;
      await ask("model_changed", { type: "set_session_model", data: { request_id, model: { provider, endpoint, name, api_key } } });
      return { ok: true };
    },

    getVoiceConfig: async () => (await ask("voice_config", { type: "voice_config", data: { request_id } })).config,
    saveVoiceConfig: async (config: VoiceConfig) => (await ask("voice_config", { type: "voice_save_config", data: { request_id, config } })).config,
    getVoiceDevices: async (kind: "input" | "output") => (await ask("voice_devices", { type: "voice_devices", data: { request_id, kind } })).devices,
    getVoiceCatalog: async () => {
      const reply = await ask("voice_catalog", { type: "voice_catalog", data: { request_id } });
      return { sttModels: reply.stt_models, ttsVoices: reply.tts_voices };
    },
    transcribeVoice: async (audio: string, model: string | null, language: string | null) =>
      (await ask("voice_transcription", { type: "voice_transcribe", data: { request_id, audio, model, language } })).transcription,
    synthesizeVoice: async (text: string, voice: string | null, output?: string | null) =>
      (await ask("voice_synthesized", { type: "voice_synthesize", data: { request_id, text, voice, output: output ?? null } })).path,
    getVoiceDownloads: async () => (await ask("voice_downloads", { type: "voice_downloads", data: { request_id } })).items,
    startVoiceDownload: async (id: string) => { await ask("voice_download_started", { type: "voice_download_start", data: { request_id, id } }); },
    cancelVoiceDownload: (id: string) => send({ type: "voice_download_cancel", data: { request_id, id } }),
    startVoiceSession: async (config?: VoiceConfig | null, agent?: string | null) =>
      (await ask("voice_session_started", { type: "voice_session_start", data: { request_id, config: config ?? null, agent: agent ?? null } })).session,
    stopVoiceSession: async (session: string) => {
      await ask("voice_session_stopped", { type: "voice_session_stop", data: { request_id, session } });
      return { ok: true };
    },
    muteVoiceSession: (session: string, muted: boolean) => send({ type: "voice_session_mute", data: { request_id, session, muted } }),
    interruptVoiceSession: (session: string) => send({ type: "voice_session_interrupt", data: { request_id, session } }),
  };
  return methods as unknown as Partial<Window["luma"]>;
}
