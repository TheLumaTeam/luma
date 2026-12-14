import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions, type OpenDialogOptions } from "electron";
import { getNotificationPreferences, loadNotificationPreferences, notifyFromRuntimeEvents, saveNotificationPreferences } from "./notifications";

import path from "node:path";
import { pathToFileURL } from "node:url";
import { constants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as pty from "node-pty";

import readline from "node:readline";

import { randomUUID } from "node:crypto";
import {
  assertProtocolVersion,
  encodeClientMessage,
  isAppConfigInput,
  isSupportedProvider,
  parseServerEvent,
  type ClientMessage,
  type ServerEvent,
  type AgentConfiguration,
  type AgentKind,
  type AgentRecord,
  type ChatSummary,
  type ApprovalRecord,
  type MemoryEntry,
  type MemoryScope,
  type ScheduleRecord,
  type EventTriggerRecord,
  type TaskRecord,
  type TaskActionRecord,
  type RuntimeEvent, type UsageSummary,
  type ModelConfig,
  type PluginEntry,
  type McpServerConfig,
  type McpCatalog,
} from "../../shared/protocol";
import type { ChatAttachment } from "../../shared/attachments";
import { defaultWorkspace, findInstalledCore, readInstallRecord, type InstallRecord } from "./installRecord";

type PendingRequest = {
  expectedType: "setup_config" | "setup_saved" | "providers" | "models" | "provider_tested" | "model_changed"
    | "agents" | "agent_saved" | "agent_deleted" | "tasks" | "task_saved" | "task_deleted" | "task_actions" | "task_actions_reconciled" | "approvals" | "approval_resolved"
    | "memory" | "memory_saved" | "memory_deleted" | "schedules" | "schedule_saved" | "schedule_deleted" | "event_triggers" | "event_trigger_saved" | "event_trigger_deleted" | "runtime_events" | "usage_summary" | "runtime_subscribed" | "agent_presence" | "browser_view" | "groups" | "group_transcript"
    | "plugins" | "plugin_saved" | "plugin_deleted" | "mcp_servers" | "mcp_catalog_result" | "mcp_saved" | "mcp_deleted"
    | "history_list" | "commands" | "command_output" | "computer_result";
  resolve: (value: ServerEvent) => void;
  reject: (reason?: unknown) => void;
};

// Provider calls (model discovery, connection tests) can legitimately take
// longer than local runtime requests, especially for cold local models.
const SLOW_PROVIDER_TIMEOUT_MS = 60_000;

let mainWindow: BrowserWindow | null = null;
let workspaceRoot = path.resolve(process.env.LUMA_WORKSPACE || process.cwd());
let defaultWorkspaceRoot = workspaceRoot;

let lumaProcess: ChildProcessWithoutNullStreams | null = null;
let respawnAttempts = 0;
let intentionalShutdown = false;
const MAX_RESPAWN_ATTEMPTS = 3;

type CoreBinaryMode = "bundled" | "path" | "custom";
type CoreBinarySettings = { mode: CoreBinaryMode; customPath: string | null };
let coreBinarySettings: CoreBinarySettings = { mode: "bundled", customPath: null };

const pendingRequests = new Map<string, PendingRequest>();

let isLumaReady = false;
let lumaReadyResolver: (() => void) | null = null;
let lumaReadyRejecter: ((error: Error) => void) | null = null;
let lumaReadyPromise = new Promise<void>((resolve, reject) => {
  lumaReadyResolver = resolve;
  lumaReadyRejecter = reject;
});
void lumaReadyPromise.catch(() => undefined);
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let respawnTimer: ReturnType<typeof setTimeout> | null = null;
let stableTimer: ReturnType<typeof setTimeout> | null = null;
const terminalProcesses = new Map<string, pty.IPty>();
let titlebarStatusPoll: ReturnType<typeof setInterval> | null = null;
let lastTitlebarStatus = "";

// Same file the core writes to (`<config dir>/luma/titlebar-status.json`), so
// task workers and a gateway started before the app can reach it too.
const TITLEBAR_STATUS_MAX_AGE_SECONDS = 600;

function titlebarStatusPath() {
  return path.join(app.getPath("appData"), "luma", "titlebar-status.json");
}

function startTitlebarStatusBridge() {
  if (titlebarStatusPoll) clearInterval(titlebarStatusPoll);
  titlebarStatusPoll = setInterval(() => {
    void fs.readFile(titlebarStatusPath(), "utf8").catch(() => "").then((contents) => {
      // Do not consume the first update before the renderer has subscribed.
      // Polling will deliver it as soon as the window finishes loading.
      if (!mainWindow || mainWindow.webContents.isLoading() || contents === lastTitlebarStatus) return;
      lastTitlebarStatus = contents;
      let status: { text: string; color: string } | null = null;
      try {
        const parsed = JSON.parse(contents) as { text?: unknown; color?: unknown; at?: unknown };
        // A status the model forgot to clear must not outlive the work it described.
        const stale = typeof parsed.at === "number" && Date.now() / 1000 - parsed.at > TITLEBAR_STATUS_MAX_AGE_SECONDS;
        if (!stale && typeof parsed.text === "string" && parsed.text.trim()) {
          status = {
            text: parsed.text.slice(0, 48),
            color: ["blue", "green", "amber", "red", "muted"].includes(String(parsed.color)) ? String(parsed.color) : "blue",
          };
        }
      } catch { /* An empty or malformed file clears the temporary status. */ }
      mainWindow?.webContents.send("luma:titlebar-status", status);
    });
  }, 350);
}

function startEmbeddedTerminal(cols = 100, rows = 28): { id: string } {
  const id = randomUUID();
  const shellPath = process.platform === "win32" ? (process.env.PWSH || "powershell.exe") : (process.env.SHELL || "/bin/zsh");
  const args = process.platform === "win32" ? ["-NoLogo"] : ["-l"];
  const terminal = pty.spawn(shellPath, args, {
    name: "xterm-256color",
    cols: Math.max(20, Math.min(400, Math.floor(cols))),
    rows: Math.max(5, Math.min(160, Math.floor(rows))),
    cwd: workspaceRoot,
    env: { ...process.env, TERM: "xterm-256color", LUMA_WORKSPACE: workspaceRoot },
  });
  terminalProcesses.set(id, terminal);
  terminal.onData((data) => mainWindow?.webContents.send("luma:terminal-data", { id, data }));
  terminal.onExit(({ exitCode, signal }) => {
    terminalProcesses.delete(id);
    mainWindow?.webContents.send("luma:terminal-exit", { id, code: exitCode, signal: signal ? String(signal) : null });
  });
  return { id };
}

function bundledLumaBinary(): string {
  const binaryName = process.platform === "win32" ? "luma-core.exe" : "luma-core";
  if (app.isPackaged) return path.join(process.resourcesPath, binaryName);
  const localBuilds = [
    path.resolve(__dirname, "../../../target/debug", binaryName),
    path.resolve(__dirname, "../../../target/release", binaryName),
  ];
  return localBuilds.find((candidate) => existsSync(candidate)) ?? "luma-core";
}

/** Written by the installer; shared with Core, so it lives in Core's directory. */
function installRecord(): InstallRecord {
  return readInstallRecord(path.join(app.getPath("appData"), "luma"));
}

/** The installed Core. A source run keeps using its local build. */
function installedLumaBinary(): string | null {
  if (!app.isPackaged) return null;
  return findInstalledCore(installRecord(), process.platform, process.env, app.getPath("home"));
}

function getLumaBinary(): string {
  // Keep the environment override for development and diagnostics.
  if (process.env.LUMA_BINARY) return process.env.LUMA_BINARY;
  if (coreBinarySettings.mode === "custom" && coreBinarySettings.customPath) {
    return coreBinarySettings.customPath;
  }
  if (coreBinarySettings.mode === "path") {
    return process.platform === "win32" ? "luma-core.exe" : "luma-core";
  }
  return installedLumaBinary() ?? bundledLumaBinary();
}

function notificationPreferencesPath() {
  return path.join(app.getPath("userData"), "notifications.json");
}

function lumaCacheDirectory(): string {
  if (process.env.LUMA_CACHE_DIR?.trim()) return path.resolve(process.env.LUMA_CACHE_DIR);
  const home = app.getPath("home");
  const base = process.platform === "darwin"
    ? path.join(home, "Library", "Caches")
    : process.platform === "win32"
      ? (process.env.LOCALAPPDATA && path.isAbsolute(process.env.LOCALAPPDATA) ? process.env.LOCALAPPDATA : path.join(home, "AppData", "Local"))
      : (process.env.XDG_CACHE_HOME && path.isAbsolute(process.env.XDG_CACHE_HOME) ? process.env.XDG_CACHE_HOME : path.join(home, ".cache"));
  return path.join(base, "luma");
}

function resolveCachePath(relativePath: string): string {
  if (typeof relativePath !== "string" || !relativePath.trim() || path.isAbsolute(relativePath)) {
    throw new Error("Invalid Luma cache path.");
  }
  const root = path.resolve(lumaCacheDirectory());
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error("Cache paths cannot escape the Luma cache directory.");
  }
  return resolved;
}

async function assertInsideCache(filePath: string): Promise<string> {
  const root = await fs.realpath(lumaCacheDirectory());
  const realPath = await fs.realpath(filePath);
  if (realPath !== root && !realPath.startsWith(`${root}${path.sep}`)) {
    throw new Error("Cache symlinks cannot access files outside the Luma cache directory.");
  }
  return realPath;
}

/** Ask the core to push runtime events, which drive notifications. */
function subscribeToRuntimeEvents() {
  void requestLuma("runtime_subscribed", (request_id) => ({ type: "runtime_subscribe", data: { request_id } }))
    .catch((error: unknown) => console.error("[luma] could not subscribe to runtime events", error));
}

function openTeammate(agentId: string) {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send("luma:open-teammate", agentId);
}

function coreBinarySettingsPath() {
  return path.join(app.getPath("userData"), "core-binary.json");
}

async function loadCoreBinarySettings() {
  try {
    const saved = JSON.parse(await fs.readFile(coreBinarySettingsPath(), "utf8")) as Partial<CoreBinarySettings>;
    if (saved.mode === "bundled" || saved.mode === "path") {
      coreBinarySettings = { mode: saved.mode, customPath: null };
    } else if (saved.mode === "custom" && typeof saved.customPath === "string" && saved.customPath.trim()) {
      coreBinarySettings = { mode: "custom", customPath: path.resolve(saved.customPath) };
    }
  } catch {
    // First launch or invalid settings: use the bundled core.
  }
}

async function saveCoreBinarySettings(settings: CoreBinarySettings) {
  if (settings.mode === "custom") {
    if (!settings.customPath || !path.isAbsolute(settings.customPath)) {
      throw new Error("Choose an absolute path to the custom Luma core executable.");
    }
    const stat = await fs.stat(settings.customPath).catch(() => null);
    if (!stat?.isFile()) throw new Error("The selected Luma core file does not exist or is not a regular file.");
    await fs.access(settings.customPath, process.platform === "win32" ? undefined : constants.X_OK);
  }
  await fs.writeFile(coreBinarySettingsPath(), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  coreBinarySettings = settings;
}

function getCoreBinaryInfo() {
  const binary = getLumaBinary();
  return {
    ...coreBinarySettings,
    binary,
    installed: binary === installedLumaBinary(),
    environmentOverride: Boolean(process.env.LUMA_BINARY),
  };
}

async function loadLoginShellPath(): Promise<void> {
  if (process.platform !== "darwin") return;

  const shellPath = process.env.SHELL || "/bin/zsh";
  await new Promise<void>((resolve) => {
    let settled = false;
    let stdout = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shellPath, ["-ilc", "printf '%s\\n' \"$PATH\""], {
        env: process.env,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve();
      return;
    }
    const finish = (discoveredPath?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (discoveredPath) {
        const entries = [...discoveredPath.split(path.delimiter), ...(process.env.PATH ?? "").split(path.delimiter)];
        process.env.PATH = [...new Set(entries.filter(Boolean))].join(path.delimiter);
      }
      resolve();
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish();
    }, 5000);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 64 * 1024) {
        child.kill();
        finish();
      }
    });
    child.once("error", () => finish());
    child.once("close", (code) => {
      const outputLines = stdout.trim().split(/\r?\n/);
      const candidate = outputLines[outputLines.length - 1]?.trim();
      finish(code === 0 && candidate?.includes(path.delimiter) ? candidate : undefined);
    });
  });
}

function resolveWorkspacePath(relativePath: string): string {
  if (typeof relativePath !== "string" || path.isAbsolute(relativePath)) {
    throw new Error("Invalid workspace path.");
  }
  const resolved = path.resolve(workspaceRoot, relativePath);
  if (resolved !== workspaceRoot && !resolved.startsWith(`${workspaceRoot}${path.sep}`)) {
    throw new Error("Workspace paths cannot escape the selected folder.");
  }
  return resolved;
}

async function assertInsideWorkspace(filePath: string): Promise<string> {
  const realPath = await fs.realpath(filePath);
  if (realPath !== workspaceRoot && !realPath.startsWith(`${workspaceRoot}${path.sep}`)) {
    throw new Error("Workspace symlinks cannot access files outside the selected folder.");
  }
  return realPath;
}

function openWorkspaceTerminal(): Promise<void> {
  const command = process.platform === "darwin"
    ? "open"
    : process.platform === "win32"
      ? "wt.exe"
      : "x-terminal-emulator";
  const args = process.platform === "darwin"
    ? ["-a", "Terminal", workspaceRoot]
    : process.platform === "win32"
      ? ["-d", workspaceRoot]
      : ["--working-directory", workspaceRoot];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: workspaceRoot, detached: true, stdio: "ignore" });
    child.once("error", (error) => reject(new Error(`Could not open a terminal (${command}): ${error.message}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

async function readWorkspaceTree(directory: string, relative = "", depth = 0): Promise<unknown[]> {
  if (depth > 8) return [];
  const ignored = new Set([".git", "node_modules", "target", ".next", "dist", "build", ".venv"]);
  const visibleHiddenDirectories = new Set([".github", ".agents", ".vscode", ".husky", ".devcontainer"]);
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    // One unreadable folder (permissions, a race with deletion) must not
    // break the whole tree; only a failure at the root is an error.
    if (depth === 0) throw error;
    return [];
  }
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const nodes: unknown[] = [];
  for (const entry of entries.slice(0, 2000)) {
    if (entry.name === ".DS_Store" || ignored.has(entry.name)) continue;
    if (entry.isDirectory() && entry.name.startsWith(".") && !visibleHiddenDirectories.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const relativePath = relative ? path.posix.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      nodes.push({ type: "folder", name: entry.name, path: relativePath, children: await readWorkspaceTree(path.join(directory, entry.name), relativePath, depth + 1) });
    } else if (entry.isFile()) {
      nodes.push({ type: "file", name: entry.name, path: relativePath });
    }
  }
  return nodes;
}

function sendToLuma(message: ClientMessage) {
  if (!lumaProcess || lumaProcess.killed || !isLumaReady || !lumaProcess.stdin.writable) {
    throw new Error("Luma core is not ready. Wait for it to finish starting, then retry.");
  }

  lumaProcess.stdin.write(encodeClientMessage(message));
}

async function requestLuma(
  expectedType: PendingRequest["expectedType"],
  createMessage: (requestId: string) => ClientMessage,
  timeoutMs = 10_000,
): Promise<ServerEvent> {
  if (!isLumaReady) {
    await lumaReadyPromise;
  }
  if (!isLumaReady) throw new Error("Luma core stopped before the request could be sent.");

  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const TIMEOUT_MS = timeoutMs;

    const timeout = setTimeout(() => {
      if (pendingRequests.has(requestId)) {
        pendingRequests.delete(requestId);
        reject(new Error(`Luma request timed out: ${expectedType}`));
      }
    }, TIMEOUT_MS);

    pendingRequests.set(requestId, {
      expectedType,
      resolve: (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      reject: (reason) => {
        clearTimeout(timeout);
        reject(reason);
      },
    });

    try {
      sendToLuma(createMessage(requestId));
    } catch (error) {
      clearTimeout(timeout);
      pendingRequests.delete(requestId);
      reject(error);
    }
  });
}

/** The Vite dev server URL when running under `electron-forge start`, otherwise null. */
function developmentServerUrl(): string | null {
  if (typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== "undefined" && MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    return MAIN_WINDOW_VITE_DEV_SERVER_URL;
  }
  return process.env.NODE_ENV === "development" ? "http://localhost:5173" : null;
}

function isDevelopmentOrigin(target: string): boolean {
  const devUrl = developmentServerUrl();
  if (!devUrl) return false;
  try { return new URL(target).origin === new URL(devUrl).origin; }
  catch { return false; }
}

function closeAllTerminals() {
  for (const terminal of terminalProcesses.values()) terminal.kill();
  terminalProcesses.clear();
}

let startupComplete = false;

function handleIpc(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: never[]) => unknown) {
  ipcMain.handle(channel, async (event, ...args) => {
    const frameUrl = event.senderFrame?.url ?? "";
    let trustedFrame = false;
    if (developmentServerUrl()) {
      trustedFrame = isDevelopmentOrigin(frameUrl);
    } else {
      trustedFrame = frameUrl === pathToFileURL(path.join(__dirname, "../renderer/main_window/index.html")).href;
    }
    if (!mainWindow || event.sender !== mainWindow.webContents || !trustedFrame) {
      return { __lumaIpcError: true, message: "This action is only available to the Luma application window." };
    }
    try {
      return await handler(event, ...(args as never[]));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      console.warn(`[ipc:${channel}] ${message}`);
      return { __lumaIpcError: true, message };
    }
  });
}

function startLuma() {
  if (lumaProcess) {
    return;
  }

  intentionalShutdown = false;
  isLumaReady = false;
  lumaReadyPromise = new Promise<void>((resolve, reject) => {
    lumaReadyResolver = resolve;
    lumaReadyRejecter = reject;
  });
  void lumaReadyPromise.catch(() => undefined);

  const binary = getLumaBinary();

  console.log(`[luma] Starting: ${binary} desktop-server`);

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(binary, ["desktop-server"], {
      cwd: workspaceRoot,
      env: { ...process.env, LUMA_CACHE_DIR: lumaCacheDirectory(), LUMA_TITLEBAR_STATUS_FILE: titlebarStatusPath() },
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    handleLumaProcessFailure(error instanceof Error ? error : new Error(String(error)));
    return;
  }
  lumaProcess = child;

  startupTimer = setTimeout(() => {
    if (lumaProcess === child && !isLumaReady) {
      handleLumaProcessFailure(new Error("Luma core did not complete its startup handshake."));
      child.kill();
    }
  }, 15000);

  child.on("error", (error) => {
    if (lumaProcess !== child) return;
    handleLumaProcessFailure(error);
  });

  child.stdin.on("error", (error) => {
    if (lumaProcess !== child) return;
    handleLumaProcessFailure(error);
  });

  const stdout = readline.createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  });

  stdout.on("line", (line) => {
    if (lumaProcess !== child) return;
    if (!line.trim()) {
      return;
    }

    let event: ServerEvent;
    try {
      event = parseServerEvent(line);
    } catch (error) {
      handleLumaProcessFailure(
        new Error(`Invalid message from Luma core: ${error instanceof Error ? error.message : String(error)}`),
      );
      child.kill();
      return;
    }

    if (event.type === "ready") {
      try {
        assertProtocolVersion(event.data.version);
      } catch (error) {
        handleLumaProcessFailure(error instanceof Error ? error : new Error(String(error)));
        child.kill();
        return;
      }
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
      isLumaReady = true;
      // Only forgive earlier crashes once the core has stayed up; resetting
      // on every handshake would turn a crash loop into endless respawns.
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = setTimeout(() => { if (lumaProcess === child && isLumaReady) respawnAttempts = 0; }, 30_000);
      lumaReadyResolver?.();
      lumaReadyResolver = null;
      lumaReadyRejecter = null;
      mainWindow?.webContents.send("luma:event", event);
      subscribeToRuntimeEvents();
      return;
    }

    const requestId = "data" in event
      && typeof event.data === "object"
      && event.data !== null
      && "request_id" in event.data
      ? event.data.request_id
      : null;

    if (typeof requestId === "string" && pendingRequests.has(requestId)) {
      const pending = pendingRequests.get(requestId);

      pendingRequests.delete(requestId);

      if (event.type === "error") {
        pending?.reject(
          new Error(event.data?.message ?? "Luma request failed."),
        );
      } else if (event.type !== pending?.expectedType) {
        pending?.reject(new Error(`Unexpected response to request: ${event.type}.`));
      } else {
        pending?.resolve(event);
      }

      return;
    }

    if (event.type === "runtime_update") {
      notifyFromRuntimeEvents(event.data.events, { appFocused: () => mainWindow?.isFocused() ?? false, open: openTeammate });
    }
    mainWindow?.webContents.send("luma:event", event);
  });

  child.stderr.on("data", (chunk) => {
    if (lumaProcess !== child) return;
    console.error("[luma]", chunk.toString());
  });

  child.on("exit", (code, signal) => {
    if (lumaProcess !== child) return;
    if (intentionalShutdown) {
      return;
    }

    handleLumaProcessFailure(`Luma exited with code=${code}, signal=${signal}`);
  });
}

function runGatewayCommand(command: "status" | "start" | "stop" | "restart"): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(getLumaBinary(), ["gateway", command], { cwd: workspaceRoot, stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `luma-core gateway ${command} exited with code ${code ?? "unknown"}.`));
    });
    child.stdin.end();
  });
}

function gatewayDataPaths() {
  // Rust's dirs::config_dir().join("luma") is the source of truth for the
  // gateway database/socket/log locations. Electron's userData directory uses
  // the product name ("Luma") and can differ in casing from this path.
  const directory = path.join(app.getPath("appData"), "luma");
  return {
    directory,
    endpoint: process.platform === "win32" ? "127.0.0.1:39271" : path.join(directory, "gateway.sock"),
    runtimeDatabase: path.join(directory, "runtime.sqlite3"),
    logFile: path.join(directory, "luma.log"),
  };
}

function stopLuma() {
  intentionalShutdown = true;
  if (respawnTimer) clearTimeout(respawnTimer);
  respawnTimer = null;
  if (!lumaProcess) {
    return;
  }

  if (startupTimer) clearTimeout(startupTimer);
  startupTimer = null;
  if (stableTimer) clearTimeout(stableTimer);
  stableTimer = null;
  lumaReadyRejecter?.(new Error("Luma core stopped before becoming ready."));
  lumaReadyRejecter = null;

  for (const pending of pendingRequests.values()) {
    pending.reject(new Error("Luma desktop server stopped."));
  }

  pendingRequests.clear();

  const child = lumaProcess;
  lumaProcess = null;
  isLumaReady = false;
  child.kill();
}

function handleLumaProcessFailure(error: Error | string) {
  if (intentionalShutdown) {
    return;
  }

  console.error("[luma] Process failure:", error);

  if (startupTimer) clearTimeout(startupTimer);
  startupTimer = null;
  if (stableTimer) clearTimeout(stableTimer);
  stableTimer = null;
  isLumaReady = false;
  lumaReadyRejecter?.(typeof error === "string" ? new Error(error) : error);
  lumaReadyRejecter = null;

  for (const pending of pendingRequests.values()) {
    pending.reject(
      typeof error === "string" ? new Error(error) : error,
    );
  }

  pendingRequests.clear();
  const failedProcess = lumaProcess;
  lumaProcess = null;
  failedProcess?.kill();

  mainWindow?.webContents.send("luma:event", {
    type: "error",
    data: {
      message:
        typeof error === "string" ? error : `Luma error: ${error.message}`,
      request_id: null,
      category: "initialization_failed",
    },
  });

  if (respawnAttempts < MAX_RESPAWN_ATTEMPTS) {
    respawnAttempts++;
    console.log(
      `[luma] Respawning (attempt ${respawnAttempts}/${MAX_RESPAWN_ATTEMPTS})...`,
    );
    respawnTimer = setTimeout(() => {
      respawnTimer = null;
      if (!intentionalShutdown) startLuma();
    }, 1000 * respawnAttempts);
  }
}

/** Open web links in the user's browser; every other scheme stays blocked. */
function openExternalLink(target: string) {
  try {
    const url = new URL(target);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      void shell.openExternal(url.toString());
    }
  } catch {
    // Not a valid URL; ignore it.
  }
}

function createWindow() {
  const appIconPath = path.join(
    app.getAppPath(),
    "assets",
    process.platform === "win32" ? "icon.ico" : "icon.png",
  );
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,

    minWidth: 900,
    minHeight: 600,

    title: "Luma",
    ...(process.platform === "darwin" ? {} : { icon: appIconPath }),

    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : process.platform === "win32" ? "hidden" : "default",
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 18, y: 16 } } : {}),
    transparent: process.platform !== "linux",
    backgroundColor: process.platform === "linux" ? "#1A1918" : "#00000000",
    // Let the OS compositor draw the material behind transparent renderer
    // surfaces instead of trying to imitate acrylic with CSS blur alone.
    ...(process.platform === "darwin"
      ? { vibrancy: "sidebar" as const, visualEffectState: "followWindow" as const }
      : process.platform === "win32"
        ? {
            backgroundMaterial: "acrylic" as const,
            titleBarOverlay: { color: "#1A1918", symbolColor: "#ECEBE8", height: 48 },
          }
        : {}),

    webPreferences: {
      preload: path.join(__dirname, "preload.js"),

      contextIsolation: true,

      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.webContents.on("did-finish-load", () => {
    // A reload creates a new renderer subscription even when the persisted
    // status text itself has not changed.
    lastTitlebarStatus = "";
  });
  // A reload or navigation discards the renderer that owned the embedded
  // terminals, so end their shells instead of leaving them running.
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) closeAllTerminals();
  });

  // Electron Forge's Vite plugin places each named renderer under its own
  // directory (here: .vite/renderer/main_window).
  const rendererPath = path.join(__dirname, "../renderer/main_window/index.html");
  const rendererFile = pathToFileURL(rendererPath).href;
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    const isTrustedDevelopmentUrl = isDevelopmentOrigin(targetUrl);
    if (!isTrustedDevelopmentUrl && targetUrl !== rendererFile) {
      event.preventDefault();
      openExternalLink(targetUrl);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalLink(url);
    return { action: "deny" };
  });
  // A desktop app does not zoom its layout when the trackpad is pinched.
  void mainWindow.webContents.setVisualZoomLevelLimits(1, 1);
  // Chromium shows no context menu in Electron, so provide the standard native one.
  mainWindow.webContents.on("context-menu", (_event, params) => {
    const window = mainWindow;
    if (!window) return;
    const template: MenuItemConstructorOptions[] = [];
    if (params.linkURL) {
      template.push(
        { label: "Open Link in Browser", click: () => openExternalLink(params.linkURL) },
        { label: "Copy Link Address", click: () => clipboard.writeText(params.linkURL) },
        { type: "separator" },
      );
    }
    if (params.isEditable) {
      if (params.misspelledWord) {
        for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
          template.push({ label: suggestion, click: () => window.webContents.replaceMisspelling(suggestion) });
        }
        template.push(
          { label: "Add to Dictionary", click: () => window.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
          { type: "separator" },
        );
      }
      template.push(
        { role: "undo", enabled: params.editFlags.canUndo },
        { role: "redo", enabled: params.editFlags.canRedo },
        { type: "separator" },
        { role: "cut", enabled: params.editFlags.canCut },
        { role: "copy", enabled: params.editFlags.canCopy },
        { role: "paste", enabled: params.editFlags.canPaste },
        { role: "selectAll", enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText.trim()) {
      template.push({ role: "copy" }, { role: "selectAll" });
    }
    while (template[template.length - 1]?.type === "separator") template.pop();
    if (template.length > 0) Menu.buildFromTemplate(template).popup({ window });
  });

  const devUrl = developmentServerUrl();
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(rendererPath);
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function openSettings() {
  mainWindow?.webContents.send("luma:open-settings");
}

function createApplicationMenu() {
  const isMac = process.platform === "darwin";

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              {
                label: "Settings…",
                accelerator: "CommandOrControl+,",
                click: () => openSettings(),
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Chat",
          accelerator: "CommandOrControl+N",
          click: () => mainWindow?.webContents.send("luma:new-chat"),
        },
        {
          label: "Open Workspace…",
          accelerator: "CommandOrControl+Shift+O",
          click: () => mainWindow?.webContents.send("luma:open-workspace"),
        },
        { type: "separator" as const },
        ...(isMac
          ? []
          : [
              {
                label: "Settings…",
                accelerator: "CommandOrControl+,",
                click: () => openSettings(),
              },
              { type: "separator" as const },
            ]),
        isMac ? { role: "close" as const } : { role: "quit" as const },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Toggle Sidebar",
          accelerator: "CommandOrControl+B",
          click: () => mainWindow?.webContents.send("luma:toggle-sidebar"),
        },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Matches the Start menu shortcut, without which Windows drops notifications.
if (process.platform === "win32") app.setAppUserModelId("com.thelumateam.luma");

app.whenReady().then(async () => {
  await loadNotificationPreferences(notificationPreferencesPath());
  if (process.platform === "darwin") {
    app.dock?.setIcon(path.join(app.getAppPath(), "assets", "icon.png"));
  }
  const workspaceSettings = path.join(app.getPath("userData"), "workspace.json");
  let hasSavedWorkspace = false;
  try {
    const saved = JSON.parse(await fs.readFile(workspaceSettings, "utf8")) as { path?: unknown };
    // An explicit LUMA_WORKSPACE wins over the remembered workspace.
    if (typeof saved.path === "string" && !process.env.LUMA_WORKSPACE) {
      workspaceRoot = saved.path;
      hasSavedWorkspace = true;
    }
  } catch {
    // First launch or an unavailable previous workspace: use the launch directory.
  }
  // An app opened from the system launcher starts in an arbitrary directory,
  // often the filesystem root, so a packaged app never uses it as a workspace.
  const fallbackWorkspace = app.isPackaged
    ? defaultWorkspace(installRecord(), app.getPath("home"))
    : process.cwd();
  if (!process.env.LUMA_WORKSPACE && !hasSavedWorkspace && app.isPackaged) {
    workspaceRoot = fallbackWorkspace;
  } else if (!process.env.LUMA_WORKSPACE && !hasSavedWorkspace) {
    const parent = path.resolve(process.cwd(), "..");
    try {
      await fs.access(path.join(parent, "Cargo.toml"));
      if (path.basename(process.cwd()) === "desktop") workspaceRoot = parent;
    } catch {
      // The launch directory is not a Luma repository; keep it as the workspace.
    }
  }
  try {
    workspaceRoot = await fs.realpath(workspaceRoot);
  } catch {
    workspaceRoot = await fs.realpath(fallbackWorkspace);
  }
  defaultWorkspaceRoot = workspaceRoot;
  await fs.mkdir(app.getPath("userData"), { recursive: true });
  process.env.LUMA_CACHE_DIR = lumaCacheDirectory();
  await fs.mkdir(process.env.LUMA_CACHE_DIR, { recursive: true });
  await loadCoreBinarySettings();
  await loadLoginShellPath();
  startTitlebarStatusBridge();
  startLuma();
  createApplicationMenu();

  handleIpc("luma:status", () => ({
    connected: isLumaReady,
  }));
  handleIpc("luma:retry-connection", async () => {
    if (isLumaReady) return { ok: true };
    if (respawnTimer) clearTimeout(respawnTimer);
    respawnTimer = null;
    respawnAttempts = 0;
    startLuma();
    // Starting the child process is not the same as completing the protocol
    // handshake. Keep the retry request pending until `ready` (or a startup
    // failure/timeout) settles the current readiness promise.
    await lumaReadyPromise;
    return { ok: true };
  });
  handleIpc("luma:get-core-binary", () => getCoreBinaryInfo());
  handleIpc("luma:get-install-user-name", () => installRecord().userName ?? null);
  handleIpc("luma:choose-core-binary", async () => {
    if (!mainWindow) throw new Error("The Luma window is not available.");
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose Luma core executable",
      properties: ["openFile"],
      filters: process.platform === "win32"
        ? [{ name: "Executable", extensions: ["exe"] }, { name: "All files", extensions: ["*"] }]
        : [{ name: "Executable", extensions: ["*"] }],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handleIpc("luma:set-core-binary", async (_event, settings: CoreBinarySettings) => {
    if (!settings || !["bundled", "path", "custom"].includes(settings.mode)) {
      throw new Error("Invalid Luma core source selection.");
    }
    const nextSettings: CoreBinarySettings = {
      mode: settings.mode,
      customPath: settings.mode === "custom" ? settings.customPath : null,
    };
    await saveCoreBinarySettings(nextSettings);
    if (respawnTimer) clearTimeout(respawnTimer);
    respawnTimer = null;
    respawnAttempts = 0;
    stopLuma();
    startLuma();
    await lumaReadyPromise;
    return getCoreBinaryInfo();
  });

  handleIpc("luma:get-gateway-info", () => gatewayDataPaths());
  handleIpc("luma:gateway-command", async (_event, command: "status" | "start" | "stop" | "restart") => {
    if (!["status", "start", "stop", "restart"].includes(command)) throw new Error("Unsupported gateway command.");
    return runGatewayCommand(command);
  });
  handleIpc("luma:get-gateway-logs", async (_event, requestedLines?: number) => {
    const lines = Math.max(1, Math.min(500, Math.trunc(requestedLines ?? 100)));
    const log = await fs.readFile(gatewayDataPaths().logFile, "utf8").catch(() => "");
    return log.split(/\r?\n/).filter(Boolean).slice(-lines).join("\n");
  });
  handleIpc("luma:open-gateway-log", async () => {
    const error = await shell.openPath(gatewayDataPaths().logFile);
    if (error) throw new Error(error);
    return { ok: true };
  });

  handleIpc("luma:get-session", () => {
    sendToLuma({ type: "get_session" });
    return { ok: true };
  });

  handleIpc("luma:get-history", async (): Promise<ChatSummary[]> => {
    const response = await requestLuma("history_list", (request_id) => ({ type: "history_list", data: { request_id } }));
    if (response.type !== "history_list") throw new Error("Unexpected response to history_list.");
    return response.data.chats;
  });

  handleIpc("luma:get-commands", async () => {
    const response = await requestLuma("commands", (request_id) => ({
      type: "get_commands",
      data: { request_id },
    }));
    if (response.type !== "commands") throw new Error("Unexpected response to get_commands.");
    return response.data.commands;
  });

  handleIpc("luma:run-command", async (_event, id: string, query?: string | null) => {
    const response = await requestLuma("command_output", (request_id) => ({
      type: "run_command",
      data: { request_id, id, query: query ?? null },
    }));
    if (response.type !== "command_output") throw new Error("Unexpected response to run_command.");
    return response.data.content;
  });

  handleIpc("luma:restore-chat", (_event, id: string) => {
    sendToLuma({ type: "prompt", data: { text: `/restore ${id}` } });
    sendToLuma({ type: "get_session" });
    return { ok: true };
  });

  handleIpc("luma:clear-session", () => {
    sendToLuma({ type: "prompt", data: { text: "/clear" } });
    sendToLuma({ type: "get_session" });
    return { ok: true };
  });

  handleIpc("luma:quit", () => {
    app.quit();
    return { ok: true };
  });

  handleIpc("luma:get-workspace", () => ({ path: workspaceRoot }));
  handleIpc("luma:get-default-workspace", () => ({ path: defaultWorkspaceRoot }));
  handleIpc("luma:choose-project-workspace", async () => {
    const options: OpenDialogOptions = {
      title: "Choose Project folder",
      defaultPath: workspaceRoot,
      properties: ["openDirectory", "createDirectory"],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return { path: null, canceled: true };
    const selectedPath = await fs.realpath(result.filePaths[0]);
    const stat = await fs.stat(selectedPath);
    if (!stat.isDirectory()) throw new Error("A Project workspace must be a folder.");
    return { path: selectedPath, canceled: false };
  });
  handleIpc("luma:set-workspace", async (_event, requestedPath: string) => {
    if (typeof requestedPath !== "string" || !requestedPath.trim()) {
      throw new Error("A workspace folder is required.");
    }
    const selectedPath = await fs.realpath(requestedPath);
    const stat = await fs.stat(selectedPath);
    if (!stat.isDirectory()) throw new Error("The workspace must be a folder.");
    if (selectedPath === workspaceRoot) return { path: workspaceRoot };
    workspaceRoot = selectedPath;
    stopLuma();
    startLuma();
    await lumaReadyPromise;
    mainWindow?.webContents.send("luma:workspace-changed", { path: workspaceRoot });
    return { path: workspaceRoot };
  });
  handleIpc("luma:choose-workspace", async () => {
    if (!mainWindow) throw new Error("The Luma window is not available.");
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose workspace folder",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return { path: workspaceRoot, canceled: true };
    workspaceRoot = await fs.realpath(result.filePaths[0]);
    defaultWorkspaceRoot = workspaceRoot;
    await fs.mkdir(app.getPath("userData"), { recursive: true });
    await fs.writeFile(path.join(app.getPath("userData"), "workspace.json"), JSON.stringify({ path: workspaceRoot }), "utf8");
    stopLuma();
    startLuma();
    await lumaReadyPromise;
    mainWindow?.webContents.send("luma:workspace-changed", { path: workspaceRoot });
    return { path: workspaceRoot, canceled: false };
  });
  handleIpc("luma:list-workspace-files", async () => readWorkspaceTree(workspaceRoot));
  handleIpc("luma:get-cache-directory", () => lumaCacheDirectory());
  handleIpc("luma:list-cache-files", async () => {
    await fs.mkdir(lumaCacheDirectory(), { recursive: true });
    return readWorkspaceTree(lumaCacheDirectory());
  });
  handleIpc("luma:read-cache-file", async (_event, relativePath: string) => {
    const target = await assertInsideCache(resolveCachePath(relativePath));
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Only cache files up to 2 MiB can be previewed.");
    const contents = await fs.readFile(target);
    if (contents.includes(0)) throw new Error("Binary cache files cannot be previewed.");
    return contents.toString("utf8");
  });
  handleIpc("luma:open-workspace-terminal", async () => {
    await openWorkspaceTerminal();
    return { ok: true };
  });
  handleIpc("luma:terminal-start", (_event, cols?: number, rows?: number) => startEmbeddedTerminal(cols, rows));
  handleIpc("luma:terminal-write", (_event, id: string, data: string) => {
    const terminal = terminalProcesses.get(id);
    if (!terminal) throw new Error("Terminal session is no longer available.");
    if (typeof data !== "string" || data.length > 16_384) throw new Error("Terminal input is too large.");
    terminal.write(data);
    return { ok: true };
  });
  handleIpc("luma:terminal-resize", (_event, id: string, cols: number, rows: number) => {
    const terminal = terminalProcesses.get(id);
    if (!terminal) return { ok: false };
    terminal.resize(Math.max(20, Math.min(400, Math.floor(cols))), Math.max(5, Math.min(160, Math.floor(rows))));
    return { ok: true };
  });
  handleIpc("luma:terminal-close", (_event, id: string) => {
    const terminal = terminalProcesses.get(id);
    if (terminal) terminal.kill();
    terminalProcesses.delete(id);
    return { ok: true };
  });
  handleIpc("luma:read-workspace-file", async (_event, relativePath: string) => {
    const target = await assertInsideWorkspace(resolveWorkspacePath(relativePath));
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Only files up to 2 MiB can be opened in the editor.");
    const contents = await fs.readFile(target);
    if (contents.includes(0)) throw new Error("Binary files cannot be opened in the text editor.");
    return contents.toString("utf8");
  });
  handleIpc("luma:choose-chat-attachments", async (): Promise<ChatAttachment[]> => {
    const options: OpenDialogOptions = {
      title: "Attach files to chat",
      defaultPath: workspaceRoot,
      properties: ["openFile", "multiSelections"],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return [];
    if (result.filePaths.length > 8) throw new Error("Attach at most 8 files at a time.");

    let totalBytes = 0;
    const attachments: ChatAttachment[] = [];
    for (const selectedPath of result.filePaths) {
      const realPath = await fs.realpath(selectedPath);
      const stat = await fs.stat(realPath);
      if (!stat.isFile()) throw new Error("Only files can be attached.");
      if (stat.size > 1024 * 1024) throw new Error("Each attached file must be 1 MiB or smaller.");
      totalBytes += stat.size;
      if (totalBytes > 4 * 1024 * 1024) throw new Error("The total attachment size cannot exceed 4 MiB.");

      const bytes = await fs.readFile(realPath);
      if (bytes.includes(0)) throw new Error(`${path.basename(realPath)} is binary and cannot be attached as text.`);
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error(`${path.basename(realPath)} is not valid UTF-8 text.`);
      }
      const relative = path.relative(workspaceRoot, realPath);
      const name = relative && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)
        ? relative
        : path.basename(realPath);
      attachments.push({ name, content });
    }
    return attachments;
  });
  handleIpc("luma:write-workspace-file", async (_event, relativePath: string, content: string) => {
    const target = await assertInsideWorkspace(resolveWorkspacePath(relativePath));
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error("The selected path is not a file.");
    await fs.writeFile(target, content, "utf8");
    return { ok: true };
  });

  handleIpc("luma:get-agents", async (): Promise<AgentRecord[]> => {
    const response = await requestLuma("agents", (request_id) => ({ type: "agents_list", data: { request_id } }));
    if (response.type !== "agents") throw new Error("Unexpected response to agents_list.");
    return response.data.agents;
  });

  handleIpc("luma:computer-request", async (_event, action: Record<string, unknown>) => {
    if (!action || typeof action !== "object" || typeof action.action !== "string") {
      throw new Error("A valid computer action is required.");
    }
    const response = await requestLuma("computer_result", (request_id) => ({
      type: "computer_request", data: { request_id, action },
    }), 30_000);
    if (response.type !== "computer_result") throw new Error("Unexpected response to computer_request.");
    return response.data.result;
  });

  handleIpc("luma:create-agent", async (_event, input: { name: string; description?: string | null; kind: AgentKind; configuration?: AgentConfiguration; welcome?: boolean }) => {
    const configuration = input.configuration ?? {
      system_prompt: "", specialization: null, mascot: "auto", use_global_context: true, provider: null, model: null, endpoint: null, workspace: workspaceRoot,
      skills: [],
      allowed_workspaces: [workspaceRoot], enabled_tools: [],
      permissions: { allowed_tools: ["read_file", "list_directory", "search_files", "find_files", "git_status", "git_diff", "git_changes", "find_symbols", "find_references", "git_log", "git_show", "git_blame", "git_branches", "file_metadata", "find_todos", "count_lines", "inspect_project", "list_skills", "load_skill", "cache_list", "cache_read", "cache_write", "cache_delete", "cache_create_directory", "list_pages", "read_page", "save_page", "delete_page"], denied_tools: [], auto_approve_read_only: true, require_approval_for_mutations: true, allow_network: false },
      max_concurrent_tasks: 1, recover_interrupted_tasks: false,
    };
    const response = await requestLuma("agent_saved", (request_id) => ({ type: "agent_create", data: {
      request_id, name: input.name, description: input.description ?? null, kind: input.kind, configuration, welcome: input.welcome === true,
    } }));
    if (response.type !== "agent_saved") throw new Error("Unexpected response to agent_create.");
    return response.data.agent;
  });

  handleIpc("luma:delete-agent", async (_event, id: string) => {
    const response = await requestLuma("agent_deleted", (request_id) => ({ type: "agent_delete", data: { request_id, id } }));
    if (response.type !== "agent_deleted") throw new Error("Unexpected response to agent_delete.");
    return response.data.deleted;
  });

  handleIpc("luma:update-agent", async (_event, input: { id: string; name?: string | null; description?: string | null; configuration?: AgentConfiguration | null }) => {
    const response = await requestLuma("agent_saved", (request_id) => ({ type: "agent_update", data: {
      request_id, id: input.id, name: input.name ?? null, description: input.description ?? null, configuration: input.configuration ?? null,
    } }));
    if (response.type !== "agent_saved") throw new Error("Unexpected response to agent_update.");
    return response.data.agent;
  });

  handleIpc("luma:set-agent-status", async (_event, id: string, status: "idle" | "paused" | "stopped") => {
    const response = await requestLuma("agent_saved", (request_id) => ({ type: "agent_set_status", data: { request_id, id, status } }));
    if (response.type !== "agent_saved") throw new Error("Unexpected response to agent_set_status.");
    return response.data.agent;
  });

  handleIpc("luma:get-tasks", async (_event, agentId?: string): Promise<TaskRecord[]> => {
    const response = await requestLuma("tasks", (request_id) => ({ type: "tasks_list", data: { request_id, agent_id: agentId ?? null, limit: 500 } }));
    if (response.type !== "tasks") throw new Error("Unexpected response to tasks_list.");
    return response.data.tasks;
  });

  handleIpc("luma:get-task-actions", async (_event, id: string): Promise<TaskActionRecord[]> => {
    const response = await requestLuma("task_actions", (request_id) => ({ type: "task_actions_list", data: { request_id, id } }));
    if (response.type !== "task_actions") throw new Error("Unexpected response to task_actions_list.");
    return response.data.actions;
  });

  handleIpc("luma:reconcile-task-actions", async (_event, id: string, acknowledgement: string): Promise<number> => {
    const response = await requestLuma("task_actions_reconciled", (request_id) => ({ type: "task_actions_reconcile", data: { request_id, id, acknowledgement } }));
    if (response.type !== "task_actions_reconciled") throw new Error("Unexpected response to task_actions_reconcile.");
    return response.data.reconciled;
  });

  handleIpc("luma:get-runtime-events", async (_event, agentId: string, sequence?: number): Promise<RuntimeEvent[]> => {
    const after = Number.isFinite(sequence) ? Math.max(0, Math.trunc(sequence as number)) : 0;
    const response = await requestLuma("runtime_events", (request_id) => ({ type: "events_since", data: { request_id, sequence: after, limit: 1000, agent_id: agentId } }));
    if (response.type !== "runtime_events") throw new Error("Unexpected response to events_since.");
    return response.data.events;
  });

  handleIpc("luma:get-usage-summary", async (_event, agentId: string): Promise<UsageSummary> => {
    const response = await requestLuma("usage_summary", (request_id) => ({ type: "usage_summary", data: { request_id, agent_id: agentId } }));
    if (response.type !== "usage_summary") throw new Error("Unexpected response to usage_summary.");
    return response.data.summary;
  });

  handleIpc("luma:create-task", async (_event, input: { agentId: string; request: string; workspace?: string; conversationId?: string }) => {
    const response = await requestLuma("task_saved", (request_id) => ({ type: "task_create", data: {
      request_id, agent_id: input.agentId, request: input.request, title: null,
      workspace: input.workspace ?? workspaceRoot, recover_on_restart: false,
      conversation_id: input.conversationId ?? null,
    } }));
    if (response.type !== "task_saved") throw new Error("Unexpected response to task_create.");
    return response.data.task;
  });

  handleIpc("luma:cancel-task", async (_event, id: string) => {
    const response = await requestLuma("task_saved", (request_id) => ({ type: "task_cancel", data: { request_id, id } }));
    if (response.type !== "task_saved") throw new Error("Unexpected response to task_cancel.");
    return response.data.task;
  });

  handleIpc("luma:get-notification-preferences", async () => getNotificationPreferences());
  handleIpc("luma:set-notification-preferences", async (_event, preferences: unknown) => saveNotificationPreferences(notificationPreferencesPath(), preferences));

  handleIpc("luma:set-lead-check-in", async (_event, agentId: string | null) => {
    const response = await requestLuma("schedules", (request_id) => ({ type: "check_in_set", data: { request_id, agent_id: agentId } }));
    if (response.type !== "schedules") throw new Error("Unexpected response to check_in_set.");
    return response.data.schedules;
  });

  const browserRequest = (type: "browser_view" | "browser_take_control" | "browser_release" | "browser_clear", timeoutMs?: number) => async (_event: unknown, agentId: string) => {
    const response = await requestLuma("browser_view", (request_id) => ({ type, data: { request_id, agent_id: agentId } }), timeoutMs);
    if (response.type !== "browser_view") throw new Error(`Unexpected response to ${type}.`);
    return response.data.view;
  };
  handleIpc("luma:get-browser-view", browserRequest("browser_view"));
  // Opening and closing a real window takes longer than an ordinary request.
  handleIpc("luma:take-browser-control", browserRequest("browser_take_control", 60_000));
  handleIpc("luma:release-browser", browserRequest("browser_release", 30_000));
  handleIpc("luma:clear-browser", browserRequest("browser_clear", 30_000));

  handleIpc("luma:get-groups", async () => {
    const response = await requestLuma("groups", (request_id) => ({ type: "groups_list", data: { request_id } }));
    if (response.type !== "groups") throw new Error("Unexpected response to groups_list.");
    return response.data.groups;
  });
  handleIpc("luma:create-group", async (_event, name: string, memberIds: string[]) => {
    const response = await requestLuma("groups", (request_id) => ({ type: "group_create", data: { request_id, name, member_ids: memberIds } }));
    if (response.type !== "groups") throw new Error("Unexpected response to group_create.");
    return response.data.groups;
  });
  handleIpc("luma:delete-group", async (_event, id: string) => {
    const response = await requestLuma("groups", (request_id) => ({ type: "group_delete", data: { request_id, id } }));
    if (response.type !== "groups") throw new Error("Unexpected response to group_delete.");
    return response.data.groups;
  });
  handleIpc("luma:post-to-group", async (_event, id: string, message: string) => {
    const response = await requestLuma("group_transcript", (request_id) => ({ type: "group_post", data: { request_id, id, message } }));
    if (response.type !== "group_transcript") throw new Error("Unexpected response to group_post.");
    return response.data.messages;
  });
  handleIpc("luma:get-group-transcript", async (_event, id: string) => {
    const response = await requestLuma("group_transcript", (request_id) => ({ type: "group_transcript", data: { request_id, id } }));
    if (response.type !== "group_transcript") throw new Error("Unexpected response to group_transcript.");
    return response.data.messages;
  });

  handleIpc("luma:get-presence", async () => {
    const response = await requestLuma("agent_presence", (request_id) => ({ type: "agent_presence_list", data: { request_id } }));
    if (response.type !== "agent_presence") throw new Error("Unexpected response to agent_presence_list.");
    return response.data.presence;
  });

  handleIpc("luma:subscribe-runtime", async () => {
    const response = await requestLuma("runtime_subscribed", (request_id) => ({ type: "runtime_subscribe", data: { request_id } }));
    if (response.type !== "runtime_subscribed") throw new Error("Unexpected response to runtime_subscribe.");
  });

  handleIpc("luma:steer-task", async (_event, id: string, message: string) => {
    const response = await requestLuma("task_saved", (request_id) => ({ type: "task_steer", data: { request_id, id, message } }));
    if (response.type !== "task_saved") throw new Error("Unexpected response to task_steer.");
    return response.data.task;
  });

  handleIpc("luma:answer-task-question", async (_event, id: string, questionId: string, answer: string) => {
    const response = await requestLuma("task_saved", (request_id) => ({ type: "task_answer_question", data: { request_id, id, question_id: questionId, answer } }));
    if (response.type !== "task_saved") throw new Error("Unexpected response to task_answer_question.");
    return response.data.task;
  });

  handleIpc("luma:retry-task", async (_event, id: string) => {
    const response = await requestLuma("task_saved", (request_id) => ({ type: "task_retry", data: { request_id, id } }));
    if (response.type !== "task_saved") throw new Error("Unexpected response to task_retry.");
    return response.data.task;
  });

  handleIpc("luma:rename-task", async (_event, id: string, title: string) => {
    const response = await requestLuma("task_saved", (request_id) => ({ type: "task_rename", data: { request_id, id, title } }));
    if (response.type !== "task_saved") throw new Error("Unexpected response to task_rename.");
    return response.data.task;
  });

  handleIpc("luma:delete-task", async (_event, id: string) => {
    const response = await requestLuma("task_deleted", (request_id) => ({ type: "task_delete", data: { request_id, id } }));
    if (response.type !== "task_deleted") throw new Error("Unexpected response to task_delete.");
    return response.data.deleted;
  });

  handleIpc("luma:get-skills", async () => {
    const personalRoot = path.join(app.getPath("appData"), "luma", "skills");
    const bundledRoot = app.isPackaged
      ? path.join(process.resourcesPath, "skills")
      : path.resolve(__dirname, "../../../skills");
    await fs.mkdir(personalRoot, { recursive: true });
    const loadDirectory = async (root: string, source: "personal" | "built-in") => {
      let entries;
      try { entries = await fs.readdir(root, { withFileTypes: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
      return Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
        const skillPath = path.join(root, entry.name, "SKILL.md");
        try { return { name: entry.name, content: await fs.readFile(skillPath, "utf8"), source }; }
        catch { return null; }
      }));
    };
    const [personal, builtIn] = await Promise.all([
      loadDirectory(personalRoot, "personal"),
      loadDirectory(bundledRoot, "built-in"),
    ]);
    const skills = new Map<string, { name: string; content: string; source: "personal" | "built-in" }>();
    for (const skill of [...builtIn, ...personal]) if (skill) skills.set(skill.name, skill);
    return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  handleIpc("luma:create-skill", async (_event, name: string, description: string, instructions: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("Skill names must use lowercase letters, numbers, and hyphens.");
    if (!description.trim() || !instructions.trim()) throw new Error("A description and instructions are required.");
    const root = path.join(app.getPath("appData"), "luma", "skills");
    const directory = path.join(root, name);
    const content = `---\nname: ${name}\ndescription: ${JSON.stringify(description.trim().replace(/[\r\n]+/g, " "))}\n---\n\n${instructions.trim()}\n`;
    // Validate before touching the disk so a rejected skill leaves no empty folder behind.
    if (new TextEncoder().encode(content).byteLength > 256 * 1024) throw new Error("A skill must be 256 KiB or smaller.");
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(directory);
    try {
      await fs.writeFile(path.join(directory, "SKILL.md"), content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      await fs.rm(directory, { recursive: true, force: true });
      throw error;
    }
    return { name, content };
  });

  handleIpc("luma:save-skill", async (_event, name: string, content: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("Invalid skill name.");
    if (typeof content !== "string" || !content.trim()) throw new Error("Skill content cannot be empty.");
    if (new TextEncoder().encode(content).byteLength > 256 * 1024) throw new Error("A skill must be 256 KiB or smaller.");
    const directory = path.join(app.getPath("appData"), "luma", "skills", name);
    const target = path.join(directory, "SKILL.md");
    await fs.access(directory);
    await fs.writeFile(target, content.endsWith("\n") ? content : `${content}\n`, "utf8");
    return { name, content };
  });

  handleIpc("luma:delete-skill", async (_event, name: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("Invalid skill name.");
    const directory = path.join(app.getPath("appData"), "luma", "skills", name);
    await fs.rm(directory, { recursive: true, force: false });
    return { deleted: true };
  });

  handleIpc("luma:open-extension-folder", async (_event, kind: "skills" | "plugins" | "mcp") => {
    const folder = path.join(app.getPath("appData"), "luma", kind === "mcp" ? "mcp" : kind);
    await fs.mkdir(folder, { recursive: true });
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
    return { ok: true };
  });

  handleIpc("luma:choose-plugin-package", async () => {
    if (!mainWindow) throw new Error("The Luma window is not available.");
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handleIpc("luma:get-plugins", async (): Promise<PluginEntry[]> => {
    const response = await requestLuma("plugins", (request_id) => ({ type: "plugins_list", data: { request_id } }));
    if (response.type !== "plugins") throw new Error("Unexpected response to plugins_list.");
    return response.data.plugins;
  });
  handleIpc("luma:install-plugin", async (_event, pluginPath: string) => {
    const response = await requestLuma("plugin_saved", (request_id) => ({ type: "plugin_install", data: { request_id, path: pluginPath } }));
    if (response.type !== "plugin_saved") throw new Error("Unexpected response to plugin_install.");
    return response.data.plugin;
  });
  handleIpc("luma:set-plugin-enabled", async (_event, id: string, enabled: boolean) => {
    const response = await requestLuma("plugin_saved", (request_id) => ({ type: "plugin_set_enabled", data: { request_id, id, enabled } }));
    if (response.type !== "plugin_saved") throw new Error("Unexpected response to plugin_set_enabled.");
    return response.data.plugin;
  });
  handleIpc("luma:uninstall-plugin", async (_event, id: string) => {
    const response = await requestLuma("plugin_deleted", (request_id) => ({ type: "plugin_uninstall", data: { request_id, id } }));
    if (response.type !== "plugin_deleted") throw new Error("Unexpected response to plugin_uninstall.");
    return response.data.deleted;
  });
  handleIpc("luma:get-mcp-servers", async (): Promise<McpServerConfig[]> => {
    const response = await requestLuma("mcp_servers", (request_id) => ({ type: "mcp_list", data: { request_id } }));
    if (response.type !== "mcp_servers") throw new Error("Unexpected response to mcp_list.");
    return response.data.servers;
  });
  handleIpc("luma:get-mcp-catalog", async (): Promise<McpCatalog> => {
    // The core allows the download 15 seconds before using its saved copy.
    const response = await requestLuma("mcp_catalog_result", (request_id) => ({ type: "mcp_catalog", data: { request_id } }), 25_000);
    if (response.type !== "mcp_catalog_result") throw new Error("Unexpected response to mcp_catalog.");
    const { entries, source, warning } = response.data;
    return { entries, source, warning };
  });

  handleIpc("luma:install-mcp", async (_event, input: { entry_id: string; option_id: string; inputs: Record<string, string> }) => {
    const response = await requestLuma("mcp_saved", (request_id) => ({ type: "mcp_catalog_install", data: { request_id, ...input } }));
    if (response.type !== "mcp_saved") throw new Error("Unexpected response to mcp_catalog_install.");
    return response.data.server;
  });

  handleIpc("luma:add-mcp-stdio", async (_event, input: { id: string; command: string; args: string[]; env: Record<string, string> }) => {
    const response = await requestLuma("mcp_saved", (request_id) => ({ type: "mcp_add_stdio", data: { request_id, ...input } }));
    if (response.type !== "mcp_saved") throw new Error("Unexpected response to mcp_add_stdio.");
    return response.data.server;
  });
  handleIpc("luma:add-mcp-http", async (_event, input: { id: string; url: string; headers: Record<string, string> }) => {
    const response = await requestLuma("mcp_saved", (request_id) => ({ type: "mcp_add_http", data: { request_id, ...input } }));
    if (response.type !== "mcp_saved") throw new Error("Unexpected response to mcp_add_http.");
    return response.data.server;
  });
  handleIpc("luma:set-mcp-enabled", async (_event, id: string, enabled: boolean) => {
    const response = await requestLuma("mcp_saved", (request_id) => ({ type: "mcp_set_enabled", data: { request_id, id, enabled } }));
    if (response.type !== "mcp_saved") throw new Error("Unexpected response to mcp_set_enabled.");
    return response.data.server;
  });
  handleIpc("luma:update-mcp", async (_event, server: McpServerConfig) => {
    const response = await requestLuma("mcp_saved", (request_id) => ({ type: "mcp_update", data: { request_id, server } }));
    if (response.type !== "mcp_saved") throw new Error("Unexpected response to mcp_update.");
    return response.data.server;
  });
  handleIpc("luma:remove-mcp", async (_event, id: string) => {
    const response = await requestLuma("mcp_deleted", (request_id) => ({ type: "mcp_remove", data: { request_id, id } }));
    if (response.type !== "mcp_deleted") throw new Error("Unexpected response to mcp_remove.");
    return response.data.deleted;
  });

  handleIpc("luma:get-approvals", async (): Promise<ApprovalRecord[]> => {
    const response = await requestLuma("approvals", (request_id) => ({ type: "approvals_list", data: { request_id } }));
    if (response.type !== "approvals") throw new Error("Unexpected response to approvals_list.");
    return response.data.approvals;
  });

  handleIpc("luma:resolve-approval", async (_event, id: string, allowed: boolean) => {
    const response = await requestLuma("approval_resolved", (request_id) => ({ type: "approval_resolve", data: { request_id, id, allowed } }));
    if (response.type !== "approval_resolved") throw new Error("Unexpected response to approval_resolve.");
    return response.data.approval;
  });

  handleIpc("luma:get-memory", async (_event, scope: MemoryScope, scopeId: string): Promise<MemoryEntry[]> => {
    const response = await requestLuma("memory", (request_id) => ({ type: "memory_list", data: { request_id, scope, scope_id: scopeId, query: null, limit: 200 } }));
    if (response.type !== "memory") throw new Error("Unexpected response to memory_list.");
    return response.data.entries;
  });

  handleIpc("luma:add-memory", async (_event, scope: MemoryScope, scopeId: string, content: string) => {
    const response = await requestLuma("memory_saved", (request_id) => ({ type: "memory_add", data: { request_id, scope, scope_id: scopeId, content, source: "desktop" } }));
    if (response.type !== "memory_saved") throw new Error("Unexpected response to memory_add.");
    return response.data.entry;
  });

  handleIpc("luma:delete-memory", async (_event, id: string) => {
    const response = await requestLuma("memory_deleted", (request_id) => ({ type: "memory_delete", data: { request_id, id } }));
    if (response.type !== "memory_deleted") throw new Error("Unexpected response to memory_delete.");
    return response.data.deleted;
  });

  handleIpc("luma:get-schedules", async (_event, agentId?: string): Promise<ScheduleRecord[]> => {
    const response = await requestLuma("schedules", (request_id) => ({ type: "schedules_list", data: { request_id, agent_id: agentId ?? null } }));
    if (response.type !== "schedules") throw new Error("Unexpected response to schedules_list.");
    return response.data.schedules;
  });

  handleIpc("luma:create-schedule", async (_event, input: { agentId: string; title: string; prompt: string; everySeconds: number }) => {
    const response = await requestLuma("schedule_saved", (request_id) => ({ type: "schedule_create", data: {
      request_id, agent_id: input.agentId, title: input.title, prompt: input.prompt, run_at: null, every_seconds: input.everySeconds,
    } }));
    if (response.type !== "schedule_saved") throw new Error("Unexpected response to schedule_create.");
    return response.data.schedule;
  });

  handleIpc("luma:delete-schedule", async (_event, id: string) => {
    const response = await requestLuma("schedule_deleted", (request_id) => ({ type: "schedule_delete", data: { request_id, id } }));
    if (response.type !== "schedule_deleted") throw new Error("Unexpected response to schedule_delete.");
    return response.data.deleted;
  });

  handleIpc("luma:set-schedule-enabled", async (_event, id: string, enabled: boolean) => {
    const response = await requestLuma("schedule_saved", (request_id) => ({ type: "schedule_set_enabled", data: { request_id, id, enabled } }));
    if (response.type !== "schedule_saved") throw new Error("Unexpected response to schedule_set_enabled.");
    return response.data.schedule;
  });

  handleIpc("luma:get-event-triggers", async (_event, agentId?: string): Promise<EventTriggerRecord[]> => {
    const response = await requestLuma("event_triggers", (request_id) => ({ type: "event_triggers_list", data: { request_id, agent_id: agentId ?? null } }));
    if (response.type !== "event_triggers") throw new Error("Unexpected response to event_triggers_list.");
    return response.data.triggers;
  });

  handleIpc("luma:create-event-trigger", async (_event, input: { agentId: string; title: string; prompt: string; eventType: EventTriggerRecord["event_type"]; cooldownSeconds: number }) => {
    const response = await requestLuma("event_trigger_saved", (request_id) => ({ type: "event_trigger_create", data: {
      request_id, agent_id: input.agentId, title: input.title, prompt: input.prompt, event_type: input.eventType, cooldown_seconds: input.cooldownSeconds,
    } }));
    if (response.type !== "event_trigger_saved") throw new Error("Unexpected response to event_trigger_create.");
    return response.data.trigger;
  });

  handleIpc("luma:delete-event-trigger", async (_event, id: string) => {
    const response = await requestLuma("event_trigger_deleted", (request_id) => ({ type: "event_trigger_delete", data: { request_id, id } }));
    if (response.type !== "event_trigger_deleted") throw new Error("Unexpected response to event_trigger_delete.");
    return response.data.deleted;
  });

  handleIpc("luma:set-event-trigger-enabled", async (_event, id: string, enabled: boolean) => {
    const response = await requestLuma("event_trigger_saved", (request_id) => ({ type: "event_trigger_set_enabled", data: { request_id, id, enabled } }));
    if (response.type !== "event_trigger_saved") throw new Error("Unexpected response to event_trigger_set_enabled.");
    return response.data.trigger;
  });

  handleIpc("luma:get-providers", async () => {
    const response = await requestLuma("providers", (request_id) => ({
      type: "get_providers", data: { request_id },
    }));
    if (response.type !== "providers") throw new Error("Unexpected response to get_providers.");
    return response.data.providers;
  });

  handleIpc(
    "luma:get-models",
    async (
      _event,
      provider: unknown,
      options?: {
        apiKey?: string;
        endpoint?: string;
      },
    ) => {
      if (!isSupportedProvider(provider)) throw new Error("Invalid provider payload.");
      const response = await requestLuma("models", (request_id) => ({
        type: "get_models",
        data: { request_id, provider, api_key: options?.apiKey ?? null, endpoint: options?.endpoint ?? null },
      }), SLOW_PROVIDER_TIMEOUT_MS);
      if (response.type !== "models") throw new Error("Unexpected response to get_models.");
      return response.data.models;
    },
  );

  handleIpc("luma:get-setup-config", async () => {
    const response = await requestLuma("setup_config", (request_id) => ({
      type: "get_setup_config", data: { request_id },
    }));
    if (response.type !== "setup_config") throw new Error("Unexpected response to get_setup_config.");
    return response.data.config;
  });

  // Stores provider keys and endpoints without switching or testing the default
  // model, so a broken default can't block another choice.
  handleIpc("luma:save-provider-settings", async (_event, config: unknown) => {
    if (!isAppConfigInput(config)) throw new Error("Invalid setup configuration payload.");
    const response = await requestLuma("setup_saved", (request_id) => ({
      type: "save_setup_config", data: { request_id, config },
    }));
    if (response.type !== "setup_saved") throw new Error("Unexpected response to save_setup_config.");
    return { ok: true };
  });

  handleIpc("luma:save-setup-config", async (_event, config: unknown) => {
    if (!isAppConfigInput(config)) throw new Error("Invalid setup configuration payload.");
    const response = await requestLuma("setup_saved", (request_id) => ({
      type: "save_setup_config", data: { request_id, config },
    }));
    if (response.type !== "setup_saved") throw new Error("Unexpected response to save_setup_config.");

    const changed = await requestLuma("model_changed", (request_id) => ({
      type: "set_model", data: { request_id, model: config.model.name },
    }), SLOW_PROVIDER_TIMEOUT_MS);
    if (changed.type !== "model_changed") throw new Error("Unexpected response to set_model.");

    return {
      ok: true,
    };
  });

  handleIpc("luma:set-session-model", async (_event, model: unknown) => {
    if (typeof model !== "object" || model === null
      || !("provider" in model) || typeof model.provider !== "string"
      || !("endpoint" in model) || typeof model.endpoint !== "string"
      || !("name" in model) || typeof model.name !== "string"
      || !("api_key" in model) || !(model.api_key === null || typeof model.api_key === "string")) {
      throw new Error("Invalid session model configuration.");
    }
    const sessionModel: ModelConfig = {
      provider: model.provider as string,
      endpoint: model.endpoint as string,
      name: model.name as string,
      api_key: model.api_key as string | null,
    };
    const changed = await requestLuma("model_changed", (request_id) => ({
      type: "set_session_model", data: { request_id, model: sessionModel },
    }), SLOW_PROVIDER_TIMEOUT_MS);
    if (changed.type !== "model_changed") throw new Error("Unexpected response to set_session_model.");
    return { ok: true };
  });

  handleIpc(
    "luma:test-provider",
    async (
      _event,
      provider: unknown,
      options: {
        apiKey?: string;
        endpoint?: string;
        model: string;
      },
    ) => {
      if (!isSupportedProvider(provider)) throw new Error("Invalid provider payload.");
      const response = await requestLuma("provider_tested", (request_id) => ({
        type: "test_provider",
        data: { request_id, provider, api_key: options.apiKey ?? null, endpoint: options.endpoint ?? null, model: options.model },
      }), SLOW_PROVIDER_TIMEOUT_MS);
      if (response.type !== "provider_tested") throw new Error("Unexpected response to test_provider.");

      return {
        ok: true,
      };
    },
  );

  handleIpc("luma:prompt", async (_event, text: string) => {
    sendToLuma({
      type: "prompt",

      data: {
        text,
      },
    });

    return {
      ok: true,
    };
  });

  handleIpc("luma:confirm", async (_event, allowed: boolean) => {
    sendToLuma({
      type: "confirm",

      data: {
        allowed,
      },
    });

    return {
      ok: true,
    };
  });

  handleIpc("luma:answer-question", async (_event, questionId: string, answer: string) => {
    if (typeof questionId !== "string" || !questionId.trim() || typeof answer !== "string" || !answer.trim()) {
      throw new Error("A question ID and non-empty answer are required.");
    }
    sendToLuma({ type: "answer_question", data: { question_id: questionId, answer } });
    return { ok: true };
  });

  handleIpc("luma:cancel", async () => {
    sendToLuma({
      type: "cancel",
    });

    return {
      ok: true,
    };
  });

  handleIpc("luma:set-titlebar-theme", (_event, appearance: unknown) => {
    if (appearance !== "light" && appearance !== "dark") throw new Error("Invalid appearance.");
    // Only the Windows titlebar overlay is drawn by the app; keep its
    // colors in step with the active theme.
    if (process.platform === "win32" && mainWindow) {
      const light = appearance === "light";
      mainWindow.setTitleBarOverlay({ color: light ? "#EDECE9" : "#1A1918", symbolColor: light ? "#1C1B1A" : "#ECEBE8", height: 48 });
    }
    return { ok: true };
  });

  handleIpc("luma:toggle-fullscreen", async () => {
    const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!target) return false;
    target.setFullScreen(!target.isFullScreen());
    return target.isFullScreen();
  });

  createWindow();
  startupComplete = true;
});

app.on("window-all-closed", () => {
  closeAllTerminals();
  stopLuma();

  if (process.platform !== "darwin") {
    app.quit();
  }
});

// macOS keeps the application process alive after its last window closes.
// Recreate the workspace and its Core process when the user activates it
// again from the Dock, just like a normal native macOS application.
app.on("activate", () => {
  // Ignore Dock activations while the first window is still being set up.
  if (startupComplete && BrowserWindow.getAllWindows().length === 0) {
    startLuma();
    createWindow();
  }
});

app.on("before-quit", () => {
  if (titlebarStatusPoll) clearInterval(titlebarStatusPoll);
  titlebarStatusPoll = null;
  closeAllTerminals();
  stopLuma();
});
