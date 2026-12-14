// The window.luma methods backed by Rust commands rather than Core messages.
import type { ChatAttachment } from "../../../shared/attachments";

export type NativeDeps = {
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  subscribe: <T>(event: string, callback: (value: T) => void) => () => void;
};

export function createNativeMethods({ call, subscribe }: NativeDeps): Partial<Window["luma"]> {
  const methods = {
    computerRequest: async (action: Record<string, unknown>) => {
      const response = await call<{ type: string; data?: { result?: unknown; message?: string } }>("core_request", {
        message: { type: "computer_request", data: { request_id: crypto.randomUUID(), action } },
      });
      if (response.type === "error") throw new Error(response.data?.message ?? "Computer request failed.");
      if (response.type !== "computer_result") throw new Error("Unexpected response to computer request.");
      return response.data?.result;
    },
    getWorkspace: () => call<{ path: string }>("get_workspace"),
    getDefaultWorkspace: () => call<{ path: string }>("get_default_workspace"),
    chooseProjectWorkspace: () => call<{ path: string | null; canceled?: boolean }>("choose_project_workspace"),
    setWorkspace: async (path: unknown) => {
      if (typeof path !== "string" || !path.trim()) throw new Error("A workspace folder is required.");
      return call<{ path: string }>("set_workspace", { path });
    },
    chooseWorkspace: () => call<{ path: string; canceled?: boolean }>("choose_workspace"),
    listWorkspaceFiles: () => call<import("../App").WorkspaceNode[]>("list_workspace_files"),
    readWorkspaceFile: async (path: unknown) => {
      if (typeof path !== "string") throw new Error("Invalid workspace path.");
      return call<string>("read_workspace_file", { path });
    },
    writeWorkspaceFile: async (path: unknown, content: unknown) => {
      if (typeof path !== "string") throw new Error("Invalid workspace path.");
      if (typeof content !== "string") throw new Error("File content must be text.");
      return call<{ ok: boolean }>("write_workspace_file", { path, content });
    },
    chooseChatAttachments: () => call<ChatAttachment[]>("choose_chat_attachments"),
    onWorkspaceChanged: (callback: (path: string) => void) =>
      subscribe<{ path: string }>("luma:workspace-changed", ({ path }) => callback(path)),

    openWorkspaceTerminal: () => call<{ ok: boolean }>("open_workspace_terminal"),
    startTerminal: (cols: number, rows: number) => call<{ id: string }>("start_terminal", { cols, rows }),
    writeTerminal: async (id: string, data: unknown) => {
      if (typeof data !== "string" || data.length > 16_384) throw new Error("Terminal input is too large.");
      return call<{ ok: boolean }>("write_terminal", { id, data });
    },
    resizeTerminal: (id: string, cols: number, rows: number) => call<{ ok: boolean }>("resize_terminal", { id, cols, rows }),
    closeTerminal: (id: string) => call<{ ok: boolean }>("close_terminal", { id }),
    onTerminalData: (callback: (event: { id: string; data: string }) => void) =>
      subscribe<{ id: string; data: string }>("luma:terminal-data", callback),
    onTerminalExit: (callback: (event: { id: string; code: number | null; signal: NodeJS.Signals | null }) => void) =>
      subscribe<{ id: string; code: number | null; signal: NodeJS.Signals | null }>("luma:terminal-exit", callback),

    getNotificationPreferences: () => call<import("../notificationPreferences").NotificationPreferences>("get_notification_preferences"),
    getCacheDirectory: () => call<string>("get_cache_directory"),
    listCacheFiles: () => call<import("../App").WorkspaceNode[]>("list_cache_files"),
    readCacheFile: async (path: unknown) => {
      if (typeof path !== "string" || !path.trim()) throw new Error("Invalid Luma cache path.");
      return call<string>("read_cache_file", { path });
    },
    setNotificationPreferences: async (preferences: import("../notificationPreferences").NotificationPreferences) => {
      const saved = await call<import("../notificationPreferences").NotificationPreferences>("set_notification_preferences", { value: preferences });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("luma:notification-preferences", { detail: saved }));
      }
      return saved;
    },
    getInstallUserName: () => call<string | null>("get_install_user_name"),
    getCoreBinary: () => call<Awaited<ReturnType<Window["luma"]["getCoreBinary"]>>>("get_core_binary"),
    chooseCoreBinary: () => call<string | null>("choose_core_binary"),
    setCoreBinary: (settings: { mode: "bundled" | "path" | "custom"; customPath: string | null }) =>
      call<Awaited<ReturnType<Window["luma"]["setCoreBinary"]>>>("set_core_binary", { settings }),
    getGatewayInfo: () => call<Awaited<ReturnType<Window["luma"]["getGatewayInfo"]>>>("get_gateway_info"),
    gatewayCommand: (command: "status" | "start" | "stop" | "restart") => call<string>("gateway_command", { command }),
    getGatewayLogs: (lines?: number) => call<string>("get_gateway_logs", { lines }),
    openGatewayLog: () => call<{ ok: boolean }>("open_gateway_log"),
    getSkills: () => call<{ name: string; content: string }[]>("get_skills"),
    createSkill: (name: string, description: string, instructions: string) =>
      call<{ name: string; content: string }>("create_skill", { name, description, instructions }),
    saveSkill: (name: string, content: string) => call<{ name: string; content: string }>("save_skill", { name, content }),
    deleteSkill: (name: string) => call<{ deleted: boolean }>("delete_skill", { name }),
    openExtensionFolder: (kind: "skills" | "plugins" | "mcp") => call<{ ok: boolean }>("open_extension_folder", { kind }),
    choosePluginPackage: () => call<string | null>("choose_plugin_package"),
    toggleFullscreen: () => call<boolean>("toggle_fullscreen"),
    setTitlebarTheme: (appearance: "light" | "dark") => call<{ ok: boolean }>("set_titlebar_theme", { appearance }),
    quit: () => call<{ ok: boolean }>("quit"),

    onOpenTeammate: (callback: (agentId: string) => void) => {
      const listener = (event: Event) => {
        const agentId = (event as CustomEvent<unknown>).detail;
        if (typeof agentId === "string") callback(agentId);
      };
      window.addEventListener("luma:open-teammate", listener);
      return () => window.removeEventListener("luma:open-teammate", listener);
    },
    onOpenSettings: (callback: () => void) => subscribe("luma:open-settings", callback),
    onNewChat: (callback: () => void) => subscribe("luma:new-chat", callback),
    onOpenWorkspace: (callback: () => void) => subscribe("luma:open-workspace", callback),
    onToggleSidebar: (callback: () => void) => subscribe("luma:toggle-sidebar", callback),
    onTitlebarStatus: (callback: (status: { text: string; color: string } | null) => void) =>
      subscribe<{ text: string; color: string } | null>("luma:titlebar-status", callback),
  };
  return methods as Partial<Window["luma"]>;
}
