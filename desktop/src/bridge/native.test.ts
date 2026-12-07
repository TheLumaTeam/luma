import { describe, expect, test } from "bun:test";
import { createNativeMethods } from "./native";

function fake(replies: Record<string, unknown> = {}) {
  const calls: { command: string; args?: Record<string, unknown> }[] = [];
  const handlers = new Map<string, (value: unknown) => void>();
  const luma = createNativeMethods({
    call: async <T,>(command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      return replies[command] as T;
    },
    subscribe: <T,>(event: string, callback: (value: T) => void) => {
      handlers.set(event, callback as (value: unknown) => void);
      return () => handlers.delete(event);
    },
  }) as any;
  return { luma, calls, emit: (event: string, value: unknown) => handlers.get(event)?.(value) };
}

describe("native bridge: workspace", () => {
  test("workspace methods call the Rust commands with their arguments", async () => {
    const f = fake({ get_workspace: { path: "/w" }, read_workspace_file: "text" });
    expect(await f.luma.getWorkspace()).toEqual({ path: "/w" });
    expect(await f.luma.readWorkspaceFile("src/a.ts")).toBe("text");
    await f.luma.writeWorkspaceFile("src/a.ts", "new");
    await f.luma.setWorkspace("/other");
    await f.luma.getDefaultWorkspace();
    await f.luma.chooseProjectWorkspace();
    await f.luma.chooseWorkspace();
    await f.luma.listWorkspaceFiles();
    await f.luma.chooseChatAttachments();
    expect(f.calls).toEqual([
      { command: "get_workspace", args: undefined },
      { command: "read_workspace_file", args: { path: "src/a.ts" } },
      { command: "write_workspace_file", args: { path: "src/a.ts", content: "new" } },
      { command: "set_workspace", args: { path: "/other" } },
      { command: "get_default_workspace", args: undefined },
      { command: "choose_project_workspace", args: undefined },
      { command: "choose_workspace", args: undefined },
      { command: "list_workspace_files", args: undefined },
      { command: "choose_chat_attachments", args: undefined },
    ]);
  });

  test("non-string paths are refused without calling Rust", async () => {
    const f = fake();
    await expect(f.luma.readWorkspaceFile(3)).rejects.toThrow("Invalid workspace path.");
    await expect(f.luma.writeWorkspaceFile("a", 3)).rejects.toThrow("File content must be text.");
    await expect(f.luma.setWorkspace(null)).rejects.toThrow("A workspace folder is required.");
    expect(f.calls).toEqual([]);
  });

  test("onWorkspaceChanged passes the new path", () => {
    const f = fake();
    const seen: string[] = [];
    const stop = f.luma.onWorkspaceChanged((path: string) => seen.push(path));
    f.emit("luma:workspace-changed", { path: "/new" });
    stop();
    f.emit("luma:workspace-changed", { path: "/ignored" });
    expect(seen).toEqual(["/new"]);
  });
});

describe("native bridge: terminals", () => {
  test("terminal methods call the Rust commands with their arguments", async () => {
    const f = fake({ start_terminal: { id: "t1" } });
    expect(await f.luma.startTerminal(80, 24)).toEqual({ id: "t1" });
    await f.luma.writeTerminal("t1", "ls\r");
    await f.luma.resizeTerminal("t1", 100, 30);
    await f.luma.closeTerminal("t1");
    await f.luma.openWorkspaceTerminal();
    expect(f.calls).toEqual([
      { command: "start_terminal", args: { cols: 80, rows: 24 } },
      { command: "write_terminal", args: { id: "t1", data: "ls\r" } },
      { command: "resize_terminal", args: { id: "t1", cols: 100, rows: 30 } },
      { command: "close_terminal", args: { id: "t1" } },
      { command: "open_workspace_terminal", args: undefined },
    ]);
  });

  test("terminal input over 16384 characters is refused without calling Rust", async () => {
    const f = fake();
    await expect(f.luma.writeTerminal("t1", "x".repeat(16_385))).rejects.toThrow("Terminal input is too large.");
    expect(f.calls).toEqual([]);
  });

  test("terminal data and exit events reach their callbacks", () => {
    const f = fake();
    const seen: unknown[] = [];
    f.luma.onTerminalData((event: unknown) => seen.push(event));
    f.luma.onTerminalExit((event: unknown) => seen.push(event));
    f.emit("luma:terminal-data", { id: "t1", data: "hi" });
    f.emit("luma:terminal-exit", { id: "t1", code: 0, signal: null });
    expect(seen).toEqual([{ id: "t1", data: "hi" }, { id: "t1", code: 0, signal: null }]);
  });
});
