import type {
  SetupConfig,
  SetupModel,
  SetupProvider,
} from "./stores/setupStore";
import type { LumaAgentEvent } from "./preload";
import type { AgentConfiguration, AgentKind, AgentRecord, ApprovalRecord, ChatSummary, CommandDescriptor, MemoryEntry, MemoryScope, ScheduleRecord, EventTriggerRecord, TaskRecord, TaskActionRecord, RuntimeEvent, UsageSummary, PluginEntry, InstalledPlugin, McpServerConfig, McpCatalog } from "../../shared/protocol";
import type { ChatAttachment } from "../../shared/attachments";

declare global {
  interface Window {
    luma: {
      platform: NodeJS.Platform;
      getWorkspace(): Promise<{ path: string }>;
      getDefaultWorkspace(): Promise<{ path: string }>;
      chooseProjectWorkspace(): Promise<{ path: string | null; canceled?: boolean }>;
      setWorkspace(path: string): Promise<{ path: string }>;
      chooseWorkspace(): Promise<{ path: string; canceled?: boolean }>;
      listWorkspaceFiles(): Promise<import("./App").WorkspaceNode[]>;
      openWorkspaceTerminal(): Promise<{ ok: boolean }>;
      startTerminal(cols: number, rows: number): Promise<{ id: string }>;
      writeTerminal(id: string, data: string): Promise<{ ok: boolean }>;
      resizeTerminal(id: string, cols: number, rows: number): Promise<{ ok: boolean }>;
      closeTerminal(id: string): Promise<{ ok: boolean }>;
      readWorkspaceFile(path: string): Promise<string>;
      chooseChatAttachments(): Promise<ChatAttachment[]>;
      writeWorkspaceFile(path: string, content: string): Promise<{ ok: boolean }>;
      getAgents(): Promise<AgentRecord[]>;
      createAgent(input: { name: string; description?: string | null; kind: AgentKind; configuration?: AgentConfiguration; welcome?: boolean }): Promise<AgentRecord>;
      deleteAgent(id: string): Promise<boolean>;
      updateAgent(input: { id: string; name?: string | null; description?: string | null; configuration?: AgentConfiguration | null }): Promise<AgentRecord>;
      setAgentStatus(id: string, status: "idle" | "paused" | "stopped"): Promise<AgentRecord>;
      getTasks(agentId?: string): Promise<TaskRecord[]>;
      getTaskActions(id: string): Promise<TaskActionRecord[]>;
      reconcileTaskActions(id: string, acknowledgement: string): Promise<number>;
      getUsageSummary(agentId: string): Promise<UsageSummary>;
      getRuntimeEvents(agentId: string, sequence?: number): Promise<RuntimeEvent[]>;
      createTask(input: { agentId: string; request: string; workspace?: string; conversationId?: string }): Promise<TaskRecord>;
      cancelTask(id: string): Promise<TaskRecord>;
      getNotificationPreferences(): Promise<import("./notificationPreferences").NotificationPreferences>;
      setNotificationPreferences(preferences: import("./notificationPreferences").NotificationPreferences): Promise<import("./notificationPreferences").NotificationPreferences>;
      onOpenTeammate(callback: (agentId: string) => void): () => void;
      setLeadCheckIn(agentId: string | null): Promise<import("../../shared/protocol").ScheduleRecord[]>;
      getBrowserView(agentId: string): Promise<import("../../shared/protocol").BrowserView>;
      takeBrowserControl(agentId: string): Promise<import("../../shared/protocol").BrowserView>;
      releaseBrowser(agentId: string): Promise<import("../../shared/protocol").BrowserView>;
      clearBrowser(agentId: string): Promise<import("../../shared/protocol").BrowserView>;
      getGroups(): Promise<import("../../shared/protocol").GroupRecord[]>;
      createGroup(name: string, memberIds: string[]): Promise<import("../../shared/protocol").GroupRecord[]>;
      deleteGroup(id: string): Promise<import("../../shared/protocol").GroupRecord[]>;
      postToGroup(id: string, message: string): Promise<import("../../shared/protocol").GroupMessage[]>;
      getGroupTranscript(id: string): Promise<import("../../shared/protocol").GroupMessage[]>;
      getPresence(): Promise<import("../../shared/protocol").AgentPresence[]>;
      subscribeRuntime(): Promise<void>;
      steerTask(id: string, message: string): Promise<TaskRecord>;
      answerTaskQuestion(id: string, questionId: string, answer: string): Promise<TaskRecord>;
      retryTask(id: string): Promise<TaskRecord>;
      renameTask(id: string, title: string): Promise<TaskRecord>;
      deleteTask(id: string): Promise<boolean>;
      getSkills(): Promise<{ name: string; content: string }[]>;
      createSkill(name: string, description: string, instructions: string): Promise<{ name: string; content: string }>;
      saveSkill(name: string, content: string): Promise<{ name: string; content: string }>;
      deleteSkill(name: string): Promise<{ deleted: boolean }>;
      openExtensionFolder(kind: "skills" | "plugins" | "mcp"): Promise<{ ok: boolean }>;
      choosePluginPackage(): Promise<string | null>;
      getPlugins(): Promise<PluginEntry[]>;
      installPlugin(path: string): Promise<InstalledPlugin>;
      setPluginEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>;
      uninstallPlugin(id: string): Promise<boolean>;
      getMcpServers(): Promise<McpServerConfig[]>;
      getMcpCatalog(): Promise<McpCatalog>;
      installMcp(input: { entry_id: string; option_id: string; inputs: Record<string, string> }): Promise<McpServerConfig>;
      addMcpStdio(input: { id: string; command: string; args: string[]; env: Record<string, string> }): Promise<McpServerConfig>;
      addMcpHttp(input: { id: string; url: string; headers: Record<string, string> }): Promise<McpServerConfig>;
      setMcpEnabled(id: string, enabled: boolean): Promise<McpServerConfig>;
      updateMcp(server: McpServerConfig): Promise<McpServerConfig>;
      removeMcp(id: string): Promise<boolean>;
      /** Opens the browser to sign in; resolves once the user finishes. */
      signInMcp(id: string): Promise<McpServerConfig>;
      signOutMcp(id: string): Promise<McpServerConfig>;
      getApprovals(): Promise<ApprovalRecord[]>;
      resolveApproval(id: string, allowed: boolean): Promise<ApprovalRecord>;
      getMemory(scope: MemoryScope, scopeId: string): Promise<MemoryEntry[]>;
      addMemory(scope: MemoryScope, scopeId: string, content: string): Promise<MemoryEntry>;
      deleteMemory(id: string): Promise<boolean>;
      getSchedules(agentId?: string): Promise<ScheduleRecord[]>;
      createSchedule(input: { agentId: string; title: string; prompt: string; everySeconds: number }): Promise<ScheduleRecord>;
      deleteSchedule(id: string): Promise<boolean>;
      setScheduleEnabled(id: string, enabled: boolean): Promise<ScheduleRecord>;
      getEventTriggers(agentId?: string): Promise<EventTriggerRecord[]>;
      createEventTrigger(input: { agentId: string; title: string; prompt: string; eventType: EventTriggerRecord["event_type"]; cooldownSeconds: number }): Promise<EventTriggerRecord>;
      deleteEventTrigger(id: string): Promise<boolean>;
      setEventTriggerEnabled(id: string, enabled: boolean): Promise<EventTriggerRecord>;
      getProviders(): Promise<SetupProvider[]>;

      getModels(
        provider: SetupProvider,
        options?: {
          apiKey?: string;
          endpoint?: string;
        },
      ): Promise<SetupModel[]>;

      getSetupConfig(): Promise<SetupConfig | null>;

      saveProviderSettings(config: SetupConfig): Promise<{ ok: boolean }>;
      saveSetupConfig(config: SetupConfig): Promise<{
        ok: boolean;
      }>;
      setSessionModel(model: SetupConfig["model"]): Promise<{ ok: boolean }>;

      prompt(text: string): Promise<{
        ok: boolean;
      }>;

      confirm(allowed: boolean): Promise<{
        ok: boolean;
      }>;
      answerQuestion(questionId: string, answer: string): Promise<{ ok: boolean }>;

      cancel(): Promise<{
        ok: boolean;
      }>;
      toggleFullscreen(): Promise<boolean>;
      setTitlebarTheme(appearance: "light" | "dark"): Promise<{ ok: boolean }>;

      getStatus(): Promise<{
        connected: boolean;
      }>;
      retryConnection(): Promise<{ ok: boolean }>;
      getCoreBinary(): Promise<{ mode: "bundled" | "path" | "custom"; customPath: string | null; binary: string; installed: boolean; environmentOverride: boolean }>;
      getInstallUserName(): Promise<string | null>;
      chooseCoreBinary(): Promise<string | null>;
      setCoreBinary(settings: { mode: "bundled" | "path" | "custom"; customPath: string | null }): Promise<{ mode: "bundled" | "path" | "custom"; customPath: string | null; binary: string; installed: boolean; environmentOverride: boolean }>;
      getGatewayInfo(): Promise<{ directory: string; endpoint: string; runtimeDatabase: string; logFile: string }>;
      gatewayCommand(command: "status" | "start" | "stop" | "restart"): Promise<string>;
      getGatewayLogs(lines?: number): Promise<string>;
      openGatewayLog(): Promise<{ ok: boolean }>;

      getSession(): Promise<{ ok: boolean }>;
      getHistory(): Promise<ChatSummary[]>;
      getCommands(): Promise<CommandDescriptor[]>;
      runCommand(id: string, query?: string | null): Promise<string>;
      restoreChat(id: string): Promise<{ ok: boolean }>;
      clearSession(): Promise<{ ok: boolean }>;
      quit(): Promise<{ ok: boolean }>;

      onOpenSettings(callback: () => void): () => void;
      onNewChat(callback: () => void): () => void;
      onOpenWorkspace(callback: () => void): () => void;
      onToggleSidebar(callback: () => void): () => void;
      onWorkspaceChanged(callback: (path: string) => void): () => void;
      onTitlebarStatus(callback: (status: { text: string; color: string } | null) => void): () => void;
      onTerminalData(callback: (event: { id: string; data: string }) => void): () => void;
      onTerminalExit(callback: (event: { id: string; code: number | null; signal: NodeJS.Signals | null }) => void): () => void;

      onEvent(callback: (event: LumaAgentEvent) => void): () => void;
    };
  }
}

export {};
