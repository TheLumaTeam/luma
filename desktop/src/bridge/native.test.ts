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

describe("native bridge: desktop integrations", () => {
  test("computer requests use the correlated Core protocol", async () => {
    const f = fake({ core_request: { type: "computer_result", data: { result: { ok: true } } } });
    expect(await f.luma.computerRequest({ action: "computers" })).toEqual({ ok: true });
    expect(f.calls).toEqual([{
      command: "core_request",
      args: { message: { type: "computer_request", data: { request_id: expect.any(String), action: { action: "computers" } } } },
    }]);
  });

  test("cache, settings, skills, core, gateway and window methods map to native commands", async () => {
    const f = fake();
    await f.luma.getCacheDirectory();
    await f.luma.listCacheFiles();
    await f.luma.readCacheFile("pages/index.html");
    await f.luma.getNotificationPreferences();
    await f.luma.getInstallUserName();
    await f.luma.getCoreBinary();
    await f.luma.chooseCoreBinary();
    await f.luma.setCoreBinary({ mode: "custom", customPath: "/opt/luma-core" });
    await f.luma.getGatewayInfo();
    await f.luma.gatewayCommand("status");
    await f.luma.getGatewayLogs(50);
    await f.luma.openGatewayLog();
    await f.luma.getSkills();
    await f.luma.createSkill("pages", "Design pages", "Build pages");
    await f.luma.saveSkill("pages", "Updated instructions");
    await f.luma.deleteSkill("pages");
    await f.luma.openExtensionFolder("skills");
    await f.luma.choosePluginPackage();
    await f.luma.toggleFullscreen();
    await f.luma.setTitlebarTheme("dark");
    await f.luma.quit();

    expect(f.calls.map(({ command }) => command)).toEqual([
      "get_cache_directory", "list_cache_files", "read_cache_file",
      "get_notification_preferences", "get_install_user_name", "get_core_binary", "choose_core_binary",
      "set_core_binary", "get_gateway_info", "gateway_command", "get_gateway_logs", "open_gateway_log",
      "get_skills", "create_skill", "save_skill", "delete_skill", "open_extension_folder",
      "choose_plugin_package", "toggle_fullscreen", "set_titlebar_theme", "quit",
    ]);
    expect(f.calls[7]?.args).toEqual({ settings: { mode: "custom", customPath: "/opt/luma-core" } });
    expect(f.calls[2]?.args).toEqual({ path: "pages/index.html" });
    expect(f.calls[9]?.args).toEqual({ command: "status" });
    expect(f.calls[13]?.args).toEqual({ name: "pages", description: "Design pages", instructions: "Build pages" });
  });

  test("notification preferences are persisted through the native host", async () => {
    const preferences = {
      enabled: true,
      quietHoursEnabled: true,
      quietStart: "21:30",
      quietEnd: "07:00",
      mutedAgents: ["agent-1"],
    };
    const f = fake({ set_notification_preferences: preferences });
    expect(await f.luma.setNotificationPreferences(preferences)).toEqual(preferences);
    expect(f.calls).toEqual([{ command: "set_notification_preferences", args: { value: preferences } }]);
  });
});
