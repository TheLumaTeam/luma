// The window.luma methods backed by Rust commands rather than Core messages.
import type { ChatAttachment } from "../../../shared/attachments";

export type NativeDeps = {
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  subscribe: <T>(event: string, callback: (value: T) => void) => () => void;
};

export function createNativeMethods({ call, subscribe }: NativeDeps): Partial<Window["luma"]> {
  const methods = {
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
  };
  return methods as Partial<Window["luma"]>;
}
