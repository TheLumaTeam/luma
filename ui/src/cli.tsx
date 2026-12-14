import React from "react";
import { render } from "ink";
import { Command } from "commander";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import { App } from "./App";
import { TeammatesManager } from "./TeammatesManager";
import { LumaClient } from "./client";
import { formatNotification, formatProposal } from "./notifications";
import { formatSource, webhookExample } from "./eventSources";
import { userError } from "./errors";
import { detectMode, queryBackground } from "./terminalBackground";
import { setMode } from "./theme";
import { startDesktopServer, stopDesktopServer } from "./server";
import { repair, update } from "./update";
import type { ClientMessage, ServerEvent } from "./protocol";
import type { AgentConfiguration, AgentKind, MemoryScope } from "./protocol";
import {
  EVENT_TRIGGER_TYPES,
  type EventSourceKind,
  type EventTriggerType,
} from "../../shared/protocol";
import { setup } from "./setup";

type RequestEvent = Extract<ServerEvent, { data: { request_id: string } }>;

/** Must run before Ink starts reading the terminal. */
async function applyTerminalTheme() {
  const mode = await detectMode(process.env, () =>
    queryBackground(process.stdin, process.stdout),
  );
  setMode(mode, "NO_COLOR" in process.env);
}

async function launchInteractive(initialSetup = false) {
  await applyTerminalTheme();
  const alternateScreen = process.stdout.isTTY;
  if (alternateScreen)
    process.stdout.write("\u001B[?1049h\u001B[?25l\u001B[2J\u001B[H");
  let instance: ReturnType<typeof render> | undefined;
  try {
    instance = render(
      <React.StrictMode>
        <App initialSetup={initialSetup} />
      </React.StrictMode>,
      // Ctrl+Shift chords only reach the app in terminals speaking the kitty
      // keyboard protocol; others keep working through Ctrl+K and the commands.
      { exitOnCtrlC: false, maxFps: 60, kittyKeyboard: { mode: "auto" } },
    );
    await instance.waitUntilExit();
  } finally {
    instance?.clear();
    if (alternateScreen)
      process.stdout.write("\u001B[?25h\u001B[?1049l");
  }
}

async function launchTeammates() {
  await applyTerminalTheme();
  const alternateScreen = process.stdout.isTTY;
  if (alternateScreen)
    process.stdout.write("\u001B[?1049h\u001B[?25l\u001B[2J\u001B[H");
  let instance: ReturnType<typeof render> | undefined;
  try {
    instance = render(
      <React.StrictMode>
        <TeammatesManager />
      </React.StrictMode>,
      {
        exitOnCtrlC: false,
        maxFps: 60,
        incrementalRendering: true,
        kittyKeyboard: { mode: "auto" },
      },
    );
    await instance.waitUntilExit();
  } finally {
    instance?.clear();
    if (alternateScreen)
      process.stdout.write("\u001B[?25h\u001B[?1049l");
  }
}

async function withClient<T>(
  run: (client: LumaClient) => Promise<T>,
): Promise<T> {
  const client = new LumaClient();
  try {
    startDesktopServer();
    await client.connect();
    return await run(client);
  } finally {
    client.disconnect();
    stopDesktopServer();
  }
}

function request<T extends RequestEvent["type"]>(
  client: LumaClient,
  message: ClientMessage,
  expectedType: T,
  requestId: string,
): Promise<Extract<RequestEvent, { type: T }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(
        new Error(`Timed out waiting for core response: ${expectedType}.`),
      );
    }, 30_000);
    const unsubscribe = client.subscribe((event) => {
      if (
        event.type === "error" &&
        (event.data.request_id === requestId || event.data.request_id === null)
      ) {
        clearTimeout(timer);
        unsubscribe();
        reject(new Error(event.data.message));
        return;
      }
      if (
        event.type === expectedType &&
        "request_id" in event.data &&
        event.data.request_id === requestId
      ) {
        clearTimeout(timer);
        unsubscribe();
        resolve(event as Extract<RequestEvent, { type: T }>);
      }
    });
    try {
      client.send(message);
    } catch (error) {
      clearTimeout(timer);
      unsubscribe();
      reject(error);
    }
  });
}

async function historyList() {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "history_list", data: { request_id: requestId } },
      "history_list",
      requestId,
    );
    if (event.data.chats.length === 0) {
      process.stdout.write("No saved chats yet.\n");
      return;
    }
    for (const chat of event.data.chats) {
      process.stdout.write(
        `${chat.id}  ${chat.title}  (${chat.messages} messages)\n`,
      );
      if (chat.summary) process.stdout.write(`  Summary: ${chat.summary}\n`);
    }
  });
}

async function historyShow(id: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "history_show", data: { request_id: requestId, id } },
      "history_chat",
      requestId,
    );
    const chat = event.data.chat;
    process.stdout.write(
      `Chat ${chat.id} · ${chat.info.model} · ${chat.info.workspace}\n`,
    );
    if (chat.summary) process.stdout.write(`\nSummary\n${chat.summary}\n`);
    for (const message of chat.messages) {
      process.stdout.write(`\n[${message.role}]\n${message.content}\n`);
    }
  });
}

async function historyDelete(id: string, options: { yes?: boolean }) {
  if (!options.yes) {
    if (!process.stdin.isTTY)
      throw new Error(
        "Pass --yes to delete a chat in a non-interactive terminal.",
      );
    const readline = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const answer = await readline.question(
        `Permanently delete chat ${id}? [y/N] `,
      );
      if (!/^y(es)?$/i.test(answer.trim())) {
        process.stdout.write("Cancelled.\n");
        return;
      }
    } finally {
      readline.close();
    }
  }

  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "history_delete",
        data: { request_id: requestId, id },
      },
      "history_deleted",
      requestId,
    );
    if (!event.data.deleted) throw new Error(`Saved chat not found: ${id}`);
    process.stdout.write(`Deleted chat ${id}.\n`);
  });
}

async function historyPrune(options: { yes?: boolean }) {
  if (!options.yes) {
    if (!process.stdin.isTTY)
      throw new Error(
        "Pass --yes to prune saved chats in a non-interactive terminal.",
      );
    const readline = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const answer = await readline.question(
        "Permanently delete EVERY saved Luma chat? This cannot be undone. [y/N] ",
      );
      if (!/^y(es)?$/i.test(answer.trim())) {
        process.stdout.write("Cancelled.\n");
        return;
      }
    } finally {
      readline.close();
    }
  }

  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "history_prune",
        data: { request_id: requestId },
      },
      "history_pruned",
      requestId,
    );
    process.stdout.write(
      `Pruned ${event.data.removed} saved chat${event.data.removed === 1 ? "" : "s"}.\n`,
    );
  });
}

async function historyExport(id: string, file?: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "history_show", data: { request_id: requestId, id } },
      "history_chat",
      requestId,
    );
    const output = `${JSON.stringify(event.data.chat, null, 2)}\n`;
    if (!file || file === "-") {
      process.stdout.write(output);
      return;
    }
    const target = resolve(file);
    await writeFile(target, output, { flag: "wx" });
    process.stdout.write(`Exported chat ${id} to ${target}.\n`);
  });
}

async function providersList() {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "get_providers", data: { request_id: requestId } },
      "providers",
      requestId,
    );
    for (const provider of event.data.providers) {
      process.stdout.write(
        `${provider.id}  ${provider.name}${provider.requires_api_key ? "  (API key required)" : ""}\n  ${provider.endpoint}\n`,
      );
    }
    if (event.data.providers.length === 0)
      process.stdout.write("No providers are available.\n");
  });
}

async function pluginsList() {
  runCoreCommand(["plugins", "list"]);
}

async function pluginInstall(path: string) {
  runCoreCommand(["plugins", "install", resolve(path)]);
}

async function pluginToggle(id: string, enabled: boolean) {
  runCoreCommand(["plugins", enabled ? "enable" : "disable", id]);
}

async function pluginRemove(id: string) {
  runCoreCommand(["plugins", "uninstall", id]);
}

async function mcpList() {
  runCoreCommand(["mcp", "list"]);
}

async function mcpAdd(
  id: string,
  command: string,
  args: string[],
  options: { env?: string[] },
) {
  const forwarded = ["mcp", "add", id, command, ...args];
  for (const item of options.env ?? []) forwarded.push("--env", item);
  runCoreCommand(forwarded);
}

async function mcpAddHttp(
  id: string,
  url: string,
  options: { header?: string[] },
) {
  const forwarded = ["mcp", "add-http", id, url];
  for (const item of options.header ?? []) forwarded.push("--header", item);
  runCoreCommand(forwarded);
}

async function mcpToggle(id: string, enabled: boolean) {
  runCoreCommand(["mcp", enabled ? "enable" : "disable", id]);
}

async function mcpRemove(id: string) {
  runCoreCommand(["mcp", "remove", id]);
}

async function mcpTools(id: string) {
  runCoreCommand(["mcp", "tools", id]);
}

async function mcpCatalog(query: string[], options: { category?: string }) {
  runCoreCommand([
    "mcp",
    "catalog",
    ...query,
    ...(options.category ? ["--category", options.category] : []),
  ]);
}

async function mcpInfo(id: string) {
  runCoreCommand(["mcp", "info", id]);
}

async function mcpInstall(
  id: string,
  options: { option?: string; input: string[] },
) {
  runCoreCommand([
    "mcp",
    "install",
    id,
    ...(options.option ? ["--option", options.option] : []),
    ...options.input.flatMap((value) => ["--input", value]),
  ]);
}

function runCoreCommand(args: string[]) {
  const localBuilds = [
    resolve(import.meta.dir, "../../target/debug/luma-core"),
    resolve(import.meta.dir, "../../target/release/luma-core"),
  ];
  const executable =
    process.env.LUMA_BINARY ??
    process.env.LUMA_CORE_BIN ??
    localBuilds.find(existsSync) ??
    "luma-core";
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.status !== 0) {
    const message =
      result.stderr?.trim() ||
      (result.error
        ? userError(result.error)
        : `luma-core ${args.join(" ")} exited with code ${result.status ?? "unknown"}.`);
    throw new Error(userError(message));
  }
}

async function doctor(options: { repair?: boolean }) {
  try {
    runCoreCommand(["doctor"]);
  } catch (error) {
    // A Core too broken to run is also something reinstalling fixes.
    if (!options.repair) {
      throw new Error(
        `${userError(error)}\nTo reinstall this release, run: luma doctor --repair`,
      );
    }
    process.stderr.write(`${userError(error)}\n`);
    await repair();
    return;
  }
  if (options.repair) console.log("Nothing to repair.");
}

function lumaConfigDirectory() {
  return process.platform === "darwin"
    ? resolve(homedir(), "Library", "Application Support", "luma")
    : process.platform === "win32"
      ? resolve(
          process.env.APPDATA ?? resolve(homedir(), "AppData", "Roaming"),
          "luma",
        )
      : resolve(
          process.env.XDG_CONFIG_HOME ?? resolve(homedir(), ".config"),
          "luma",
        );
}

function gatewayStatus() {
  runCoreCommand(["gateway", "status"]);
}

function gatewayStart() {
  runCoreCommand(["gateway", "start"]);
}

function gatewayStop() {
  runCoreCommand(["gateway", "stop"]);
}

function gatewayRestart() {
  runCoreCommand(["gateway", "restart"]);
}

async function gatewayLogs(options: { lines?: string }) {
  const path = resolve(lumaConfigDirectory(), "luma.log");
  const lines = Number(options.lines ?? 50);
  if (!Number.isInteger(lines) || lines < 1 || lines > 10_000)
    throw new Error("--lines must be an integer from 1 to 10000.");
  if (!existsSync(path)) {
    process.stdout.write("No Luma log file exists yet.\n");
    return;
  }
  const content = readFileSync(path, "utf8");
  process.stdout.write(content.split(/\r?\n/).slice(-lines).join("\n"));
}

function gatewayConfig() {
  const directory = lumaConfigDirectory();
  const endpoint =
    process.platform === "win32"
      ? "127.0.0.1:39271"
      : resolve(directory, "gateway.sock");
  process.stdout.write(
    `Config directory: ${directory}\nConfig: ${resolve(directory, "config.toml")}\nRuntime database: ${resolve(directory, "runtime.sqlite3")}\nGateway endpoint: ${endpoint}\nLog: ${resolve(directory, "luma.log")}\n`,
  );
}

function configPath() {
  const base =
    process.platform === "darwin"
      ? resolve(homedir(), "Library", "Application Support", "luma")
      : process.platform === "win32"
        ? resolve(
            process.env.APPDATA ?? resolve(homedir(), "AppData", "Roaming"),
            "luma",
          )
        : resolve(
            process.env.XDG_CONFIG_HOME ?? resolve(homedir(), ".config"),
            "luma",
          );
  process.stdout.write(`${resolve(base, "config.toml")}\n`);
}

async function summaryAdd(id: string, summary: string[]) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    await request(
      client,
      {
        type: "summary_add",
        data: { request_id: requestId, id, summary: summary.join(" ") },
      },
      "summary_saved",
      requestId,
    );
    process.stdout.write(`Summary saved for chat ${id}.\n`);
  });
}

const defaultAgentConfiguration = (): AgentConfiguration => ({
  system_prompt: "",
  specialization: null,
  mascot: "auto",
  use_global_context: true,
  skills: [],
  provider: null,
  model: null,
  endpoint: null,
  workspace: process.cwd(),
  allowed_workspaces: [process.cwd()],
  enabled_tools: [],
  network_access: true,
  permissions: {
    allowed_tools: [
      "read_file",
      "list_directory",
      "search_files",
      "git_status",
      "git_diff",
      "find_symbols",
      "find_references",
      "git_log",
      "git_show",
      "git_blame",
      "git_branches",
      "file_metadata",
      "find_todos",
      "count_lines",
      "inspect_project",
      "list_skills",
      "load_skill",
      "web_search",
      "fetch_url",
    ],
    denied_tools: [],
    auto_approve_read_only: true,
    require_approval_for_mutations: true,
    allow_network: true,
  },
  max_concurrent_tasks: 1,
  recover_interrupted_tasks: false,
});

async function teammatesList() {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "agents_list", data: { request_id: requestId } },
      "agents",
      requestId,
    );
    if (event.data.agents.length === 0)
      process.stdout.write(
        "No teammates yet. Create one with: luma teammates create <name>\n",
      );
    for (const agent of event.data.agents) {
      process.stdout.write(
        `${agent.id}  ${agent.name}  [${agent.status}]  ${agent.kind}\n`,
      );
    }
  });
}

async function teammatesCreate(
  name: string,
  kind: AgentKind,
  options: {
    workspace?: string;
    personality?: string;
    skill?: string[];
    memory?: string;
  },
) {
  await withClient(async (client) => {
    const configuration = defaultAgentConfiguration();
    configuration.system_prompt = options.personality ?? "";
    configuration.skills = options.skill ?? [];
    if (options.workspace) {
      configuration.workspace = resolve(options.workspace);
      configuration.allowed_workspaces = [configuration.workspace];
    }
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "agent_create",
        data: {
          request_id: requestId,
          name,
          description: null,
          kind,
          configuration,
        },
      },
      "agent_saved",
      requestId,
    );
    if (options.memory?.trim()) {
      const memoryRequestId = crypto.randomUUID();
      await request(
        client,
        {
          type: "memory_add",
          data: {
            request_id: memoryRequestId,
            scope: "agent",
            scope_id: event.data.agent.id,
            content: options.memory.trim(),
            source: "cli:create-teammate",
          },
        },
        "memory_saved",
        memoryRequestId,
      );
    }
    process.stdout.write(
      `Created ${kind} agent ${event.data.agent.name} (${event.data.agent.id}).\n`,
    );
  });
}

async function teammatesDelete(id: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "agent_delete", data: { request_id: requestId, id } },
      "agent_deleted",
      requestId,
    );
    if (!event.data.deleted) throw new Error(`Teammate not found: ${id}`);
    process.stdout.write(`Deleted teammate ${id}.\n`);
  });
}

async function tasksList(agentId?: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "tasks_list",
        data: { request_id: requestId, agent_id: agentId ?? null, limit: 200 },
      },
      "tasks",
      requestId,
    );
    if (event.data.tasks.length === 0) process.stdout.write("No tasks.\n");
    for (const task of event.data.tasks)
      process.stdout.write(
        `${task.id}  [${task.status}]  ${task.title}\n  agent: ${task.agent_id}\n`,
      );
  });
}

async function taskCreate(agentId: string, prompt: string[]) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "task_create",
        data: {
          request_id: requestId,
          agent_id: agentId,
          request: prompt.join(" "),
          title: null,
          workspace: process.cwd(),
          recover_on_restart: false,
        },
      },
      "task_saved",
      requestId,
    );
    process.stdout.write(`Queued task ${event.data.task.id}.\n`);
  });
}

async function taskAction(id: string, action: "task_cancel" | "task_retry") {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: action, data: { request_id: requestId, id } },
      "task_saved",
      requestId,
    );
    process.stdout.write(
      `Task ${event.data.task.id}: ${event.data.task.status}.\n`,
    );
  });
}

async function approvalsList() {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "approvals_list", data: { request_id: requestId } },
      "approvals",
      requestId,
    );
    if (event.data.approvals.length === 0)
      process.stdout.write("No pending approvals.\n");
    for (const approval of event.data.approvals)
      process.stdout.write(
        `${approval.id}  ${approval.tool}\n  task: ${approval.task_id}\n  ${approval.arguments}\n`,
      );
  });
}

async function approvalResolve(id: string, allowed: boolean) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "approval_resolve",
        data: { request_id: requestId, id, allowed },
      },
      "approval_resolved",
      requestId,
    );
    process.stdout.write(
      `${event.data.approval.status}: ${event.data.approval.tool}\n`,
    );
  });
}

async function memoryAdd(
  scope: MemoryScope,
  scopeId: string,
  content: string[],
) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "memory_add",
        data: {
          request_id: requestId,
          scope,
          scope_id: scopeId,
          content: content.join(" "),
          source: "cli",
        },
      },
      "memory_saved",
      requestId,
    );
    process.stdout.write(
      `Saved memory ${event.data.entry.id} in ${scope}:${scopeId}.\n`,
    );
  });
}

async function memoryList(scope: MemoryScope, scopeId: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "memory_list",
        data: {
          request_id: requestId,
          scope,
          scope_id: scopeId,
          query: null,
          limit: 200,
        },
      },
      "memory",
      requestId,
    );
    for (const entry of event.data.entries)
      process.stdout.write(`${entry.id}  ${entry.content}\n`);
    if (event.data.entries.length === 0)
      process.stdout.write("No memory entries.\n");
  });
}

async function notificationsList(options: { unread?: boolean; limit: string }) {
  const limit = Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500)
    throw new Error("--limit must be an integer from 1 to 500.");
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "notifications_list",
        data: {
          request_id: requestId,
          limit,
          unread_only: options.unread === true,
        },
      },
      "notifications",
      requestId,
    );
    for (const item of event.data.notifications)
      process.stdout.write(`${formatNotification(item)}\n`);
    if (event.data.notifications.length === 0)
      process.stdout.write("No notifications.\n");
    else process.stdout.write(`\n${event.data.unread} unread.\n`);
  });
}

async function sourcesList(agentId?: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "event_sources_list",
        data: { request_id: requestId, agent_id: agentId ?? null },
      },
      "event_sources",
      requestId,
    );
    for (const source of event.data.sources)
      process.stdout.write(`${formatSource(source)}\n`);
    if (event.data.sources.length === 0)
      process.stdout.write("No event sources.\n");
  });
}

async function sourceAdd(
  kind: EventSourceKind,
  agentId: string,
  title: string,
  folder?: string,
) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "event_source_create",
        data: {
          request_id: requestId,
          agent_id: agentId,
          kind,
          title,
          workspace: folder ? resolve(folder) : null,
        },
      },
      "event_source_saved",
      requestId,
    );
    process.stdout.write(`${formatSource(event.data.source)}\n`);
    if (event.data.token && event.data.source.url)
      process.stdout.write(
        `\nToken (shown only now):\n  ${event.data.token}\n\nTest it:\n${webhookExample(event.data.source.url, event.data.token)}\n`,
      );
  });
}

async function sourceSetEnabled(id: string, enabled: boolean) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "event_source_set_enabled",
        data: { request_id: requestId, id, enabled },
      },
      "event_source_saved",
      requestId,
    );
    process.stdout.write(`${formatSource(event.data.source)}\n`);
  });
}

async function sourceRemove(id: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "event_source_delete", data: { request_id: requestId, id } },
      "event_source_deleted",
      requestId,
    );
    process.stdout.write(
      event.data.deleted
        ? `Removed ${id} and its triggers.\n`
        : `No source ${id}.\n`,
    );
  });
}

async function triggersList(agentId?: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "event_triggers_list",
        data: { request_id: requestId, agent_id: agentId ?? null },
      },
      "event_triggers",
      requestId,
    );
    for (const trigger of event.data.triggers)
      process.stdout.write(
        `${trigger.id}  ${trigger.title}  on ${trigger.event_type}${trigger.source_id ? ` from ${trigger.source_id}` : ""}${trigger.path_filter?.length ? ` (${trigger.path_filter.join(", ")})` : ""}  cooldown ${Math.round(trigger.cooldown_seconds / 60)}m${trigger.enabled ? "" : "  paused"}\n`,
      );
    if (event.data.triggers.length === 0)
      process.stdout.write("No event triggers.\n");
  });
}

async function triggerAdd(
  agentId: string,
  eventType: string,
  promptWords: string[],
  options: {
    title?: string;
    source?: string;
    paths?: string;
    cooldown: string;
  },
) {
  if (!(EVENT_TRIGGER_TYPES as readonly string[]).includes(eventType))
    throw new Error(`Event must be one of: ${EVENT_TRIGGER_TYPES.join(", ")}.`);
  const minutes = Number(options.cooldown);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    throw new Error("--cooldown must be 1 to 1440 minutes.");
  const prompt = promptWords.join(" ").trim();
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "event_trigger_create",
        data: {
          request_id: requestId,
          agent_id: agentId,
          title: options.title ?? prompt.slice(0, 60),
          prompt,
          event_type: eventType as EventTriggerType,
          cooldown_seconds: minutes * 60,
          source_id: options.source ?? null,
          path_filter: (options.paths ?? "")
            .split(",")
            .map((glob) => glob.trim())
            .filter(Boolean),
        },
      },
      "event_trigger_saved",
      requestId,
    );
    process.stdout.write(`Created trigger ${event.data.trigger.id}.\n`);
  });
}

async function triggerRemove(id: string) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "event_trigger_delete", data: { request_id: requestId, id } },
      "event_trigger_deleted",
      requestId,
    );
    process.stdout.write(
      event.data.deleted ? `Removed ${id}.\n` : `No trigger ${id}.\n`,
    );
  });
}

async function proposalsList(options: { all?: boolean }) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "proposals_list",
        data: {
          request_id: requestId,
          agent_id: null,
          include_resolved: options.all === true,
        },
      },
      "proposals",
      requestId,
    );
    process.stdout.write(event.data.proposals.map(formatProposal).join("\n\n"));
    process.stdout.write(
      event.data.proposals.length === 0 ? "No suggestions.\n" : "\n",
    );
  });
}

async function proposalResolve(id: string, accept: boolean) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      { type: "proposal_resolve", data: { request_id: requestId, id, accept } },
      "proposal_resolved",
      requestId,
    );
    process.stdout.write(
      event.data.task
        ? `Approved. Queued task ${event.data.task.id}.\n`
        : `Dismissed ${event.data.proposal.title}.\n`,
    );
  });
}

async function notificationsRead(ids: string[]) {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "notifications_mark_read",
        data: { request_id: requestId, ids: ids.length > 0 ? ids : null },
      },
      "notifications_marked",
      requestId,
    );
    process.stdout.write(
      `Marked ${event.data.changed} read; ${event.data.unread} unread.\n`,
    );
  });
}

async function schedulesList() {
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "schedules_list",
        data: { request_id: requestId, agent_id: null },
      },
      "schedules",
      requestId,
    );
    for (const schedule of event.data.schedules)
      process.stdout.write(
        `${schedule.id}  ${schedule.title}  ${schedule.enabled ? "enabled" : "disabled"}  next ${new Date(schedule.next_run_at * 1000).toLocaleString()}\n`,
      );
    if (event.data.schedules.length === 0)
      process.stdout.write("No schedules.\n");
  });
}

async function scheduleCreate(
  agentId: string,
  interval: string,
  prompt: string[],
) {
  const everySeconds = Number(interval);
  if (
    !Number.isInteger(everySeconds) ||
    everySeconds < 60 ||
    everySeconds > 31_536_000
  )
    throw new Error(
      "Schedule interval must be between 60 seconds and one year.",
    );
  await withClient(async (client) => {
    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "schedule_create",
        data: {
          request_id: requestId,
          agent_id: agentId,
          title: "Recurring task",
          prompt: prompt.join(" "),
          run_at: null,
          every_seconds: everySeconds,
        },
      },
      "schedule_saved",
      requestId,
    );
    process.stdout.write(`Created schedule ${event.data.schedule.id}.\n`);
  });
}

async function startDashboardEnvironment(host: string, port: number) {
  const client = new LumaClient();
  let shutdown: (() => void) | null = null;

  const waitForShutdown = new Promise<void>((resolveShutdown) => {
    shutdown = resolveShutdown;
    process.once("SIGINT", resolveShutdown);
    process.once("SIGTERM", resolveShutdown);
  });

  try {
    const core = startDesktopServer();
    await client.connect();

    const requestId = crypto.randomUUID();
    const event = await request(
      client,
      {
        type: "start_dashboard",
        data: { request_id: requestId, host, port },
      },
      "dashboard_started",
      requestId,
    );

    process.stdout.write(
      `Luma dashboard\nURL: http://${event.data.address}\nPress Ctrl+C to stop the server.\n`,
    );

    await Promise.race([
      waitForShutdown,
      core.exited.then((code) => {
        throw new Error(
          `Luma core exited${code === 0 ? "" : ` with code ${code}`}.`,
        );
      }),
    ]);
  } finally {
    if (shutdown) {
      process.removeListener("SIGINT", shutdown);
      process.removeListener("SIGTERM", shutdown);
    }
    client.disconnect();
    stopDesktopServer();
  }
}

async function ask(prompt: string[]) {
  const client = new LumaClient();
  try {
    startDesktopServer();
    await client.connect();
    await new Promise<void>((resolve, reject) => {
      const unsubscribe = client.subscribe((event) => {
        if (event.type === "error" && event.data.request_id === null) {
          process.stderr.write(`${event.data.message}\n`);
          unsubscribe();
          reject(new Error(event.data.message));
          return;
        }
        if (event.type !== "agent") return;
        if (event.data.event.type === "TextDelta")
          process.stdout.write(event.data.event.data);
        if (event.data.event.type === "Finished") {
          process.stdout.write("\n");
          unsubscribe();
          resolve();
        }
        if (event.data.event.type === "Error") {
          process.stderr.write(`${event.data.event.data}\n`);
          unsubscribe();
          reject(new Error(event.data.event.data));
        }
      });
      try {
        client.send({ type: "prompt", data: { text: prompt.join(" ") } });
      } catch (error) {
        unsubscribe();
        reject(error);
      }
    });
  } finally {
    client.disconnect();
    stopDesktopServer();
  }
}

export async function runCli(argv: string[]) {
  const program = new Command()
    .name("luma")
    .description("Luma — an all-in-one AI coding agent")
    .version(process.env.LUMA_VERSION ?? "development")
    .action(() => launchInteractive());

  program
    .command("model")
    .description("Configure the model provider")
    .action(() => launchInteractive(true));

  program
    .command("update")
    .description("Update Luma to the latest release")
    .option("--check", "Only report whether a newer release exists")
    .option("--release <version>", "Install a particular release")
    .action((options: { check?: boolean; release?: string }) =>
      update({ check: options.check, version: options.release }),
    );

  program
    .command("doctor")
    .description("Check this installation for problems")
    .option("--repair", "Reinstall this release if a check fails")
    .action(doctor);

  const history = program
    .command("history")
    .description("Browse saved conversations")
    .action(historyList);
  history.command("list").description("List saved chats").action(historyList);
  history
    .command("show <id>")
    .description("Show a saved chat")
    .action(historyShow);
  history
    .command("delete <id>")
    .description("Permanently delete a saved chat")
    .option("-y, --yes", "Skip the confirmation prompt")
    .action(historyDelete);
  history
    .command("prune")
    .description("Permanently delete every saved chat")
    .option("-y, --yes", "Skip the confirmation prompt")
    .action(historyPrune);
  history
    .command("export <id> [file]")
    .description("Export a saved chat as JSON (use - for stdout)")
    .action(historyExport);

  const config = program
    .command("config")
    .description("Inspect Luma configuration locations");
  config
    .command("path")
    .description("Print the active config.toml path")
    .action(configPath);

  const gateway = program
    .command("gateway")
    .description("Manage the persistent Teammates gateway");
  gateway
    .command("status")
    .description("Show whether the gateway is running")
    .action(gatewayStatus);
  gateway
    .command("start")
    .description("Start the gateway in the background")
    .action(gatewayStart);
  gateway.command("stop").description("Stop the gateway").action(gatewayStop);
  gateway
    .command("restart")
    .description("Restart the gateway")
    .action(gatewayRestart);
  gateway
    .command("autostart <state>")
    .description("Start the gateway at login: on, off or status (macOS)")
    .action((state: string) => {
      if (!["on", "off", "status"].includes(state))
        throw new Error("Use on, off or status.");
      runCoreCommand(["gateway", "autostart", state]);
    });
  gateway
    .command("logs")
    .description("Show recent gateway log output")
    .option("-n, --lines <count>", "Number of lines to show", "50")
    .action(gatewayLogs);
  gateway
    .command("config")
    .description("Print gateway and runtime file locations")
    .action(gatewayConfig);

  program
    .command("providers")
    .description("List model providers supported by this Luma build")
    .action(providersList);

  const plugins = program
    .command("plugins")
    .description("Manage native Luma plugins")
    .action(pluginsList);
  plugins
    .command("list")
    .description("List installed Luma plugins")
    .action(pluginsList);
  plugins
    .command("install <path>")
    .description("Install a local Luma plugin package (disabled by default)")
    .action(pluginInstall);
  plugins
    .command("enable <id>")
    .description("Enable a Luma plugin")
    .action((id: string) => pluginToggle(id, true));
  plugins
    .command("disable <id>")
    .description("Disable a Luma plugin")
    .action((id: string) => pluginToggle(id, false));
  plugins
    .command("uninstall <id>")
    .description("Uninstall a Luma plugin")
    .action(pluginRemove);

  const mcp = program
    .command("mcp")
    .description("Manage Model Context Protocol servers")
    .action(mcpList);
  mcp.command("list").description("List MCP servers").action(mcpList);
  mcp
    .command("add <id> <command> [args...]")
    .description("Register a local stdio MCP server (disabled by default)")
    .allowUnknownOption(true)
    .option(
      "--env <key=value>",
      "Pass an environment variable (repeatable)",
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .action(mcpAdd);
  mcp
    .command("add-http <id> <url>")
    .description("Register a Streamable HTTP MCP server (disabled by default)")
    .option(
      "--header <key=value>",
      "HTTP request header (repeatable)",
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .action(mcpAddHttp);
  mcp
    .command("catalog [query...]")
    .alias("search")
    .description("Browse the MCP Store")
    .option("--category <name>", "Only show one category")
    .action(mcpCatalog);
  mcp
    .command("info <id>")
    .description("Show how to install a server from the MCP Store")
    .action(mcpInfo);
  mcp
    .command("install <id>")
    .description("Install a server from the MCP Store (disabled by default)")
    .option("--option <name>", "Which way to connect")
    .option(
      "--input <key[=value]>",
      "A value the server needs; KEY alone reads it from the environment (repeatable)",
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .action(mcpInstall);
  mcp
    .command("enable <id>")
    .description("Enable an MCP server")
    .action((id: string) => mcpToggle(id, true));
  mcp
    .command("disable <id>")
    .description("Disable an MCP server")
    .action((id: string) => mcpToggle(id, false));
  mcp
    .command("remove <id>")
    .description("Remove an MCP server configuration")
    .action(mcpRemove);
  mcp
    .command("tools <id>")
    .description("Discover tools exposed by an MCP server")
    .action(mcpTools);

  program
    .command("summary")
    .description("Manage saved conversation summaries")
    .command("add <id> <summary...>")
    .description("Save a summary for a chat")
    .action(summaryAdd);

  const teammates = program
    .command("teammates")
    .description("Manage persistent Teammates agents")
    .action(launchTeammates);
  teammates
    .command("list")
    .description("List persistent agents")
    .action(teammatesList);
  teammates
    .command("create <name>")
    .description("Create a persistent teammate")
    .option("--workspace <path>", "Workspace this teammate may access")
    .option(
      "--personality <instructions>",
      "Custom personality / system instructions",
    )
    .option(
      "--skill <name>",
      "Attach a skill (repeatable)",
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option("--memory <text>", "Initial agent memory")
    .action(
      (
        name: string,
        options: {
          workspace?: string;
          personality?: string;
          skill: string[];
          memory?: string;
        },
      ) => teammatesCreate(name, "teammates", options),
    );
  teammates
    .command("delete <id>")
    .description("Delete a teammate and its dependent runtime data")
    .action(teammatesDelete);
  teammates
    .command("create-code <name>")
    .description("Create a persistent Code agent")
    .option("--workspace <path>", "Workspace this agent may access")
    .option(
      "--personality <instructions>",
      "Custom personality / system instructions",
    )
    .option(
      "--skill <name>",
      "Attach a skill (repeatable)",
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option("--memory <text>", "Initial agent memory")
    .action(
      (
        name: string,
        options: {
          workspace?: string;
          personality?: string;
          skill: string[];
          memory?: string;
        },
      ) => teammatesCreate(name, "code", options),
    );

  const tasks = program.command("tasks").description("Manage persistent tasks");
  tasks.command("list [agent-id]").description("List tasks").action(tasksList);
  tasks
    .command("create <agent-id> <prompt...>")
    .description("Queue a task for an agent")
    .action(taskCreate);
  tasks
    .command("cancel <id>")
    .description("Cancel a queued or running task")
    .action((id: string) => taskAction(id, "task_cancel"));
  tasks
    .command("retry <id>")
    .description("Retry a failed or interrupted task")
    .action((id: string) => taskAction(id, "task_retry"));

  const approvals = program
    .command("approvals")
    .description("Review persistent task approvals");
  approvals
    .command("list")
    .description("List pending approvals")
    .action(approvalsList);
  approvals
    .command("approve <id>")
    .description("Approve a pending operation")
    .action((id: string) => approvalResolve(id, true));
  approvals
    .command("deny <id>")
    .description("Deny a pending operation")
    .action((id: string) => approvalResolve(id, false));

  const memory = program
    .command("memory")
    .description("Inspect and update scoped memory");
  memory
    .command("list <scope> <scope-id>")
    .description("List memory entries")
    .action((scope: MemoryScope, scopeId: string) =>
      memoryList(scope, scopeId),
    );
  memory
    .command("add <scope> <scope-id> <content...>")
    .description("Add a memory entry")
    .action(memoryAdd);

  const notifications = program
    .command("notifications")
    .description("Show notification history from your Teammates")
    .option("--unread", "Only unread notifications")
    .option("-n, --limit <count>", "Number of notifications to show", "30")
    .action(notificationsList);
  notifications
    .command("read [ids...]")
    .description("Mark notifications read (all when no IDs are given)")
    .action((ids: string[]) => notificationsRead(ids ?? []));

  const proposals = program
    .command("proposals")
    .description(
      "Actions your Teammates suggest; nothing runs until you approve",
    )
    .option("--all", "Include approved, dismissed and expired ones")
    .action(proposalsList);
  proposals
    .command("accept <id>")
    .description(
      "Approve a suggestion; it runs as a normal task for that Teammate",
    )
    .action((id: string) => proposalResolve(id, true));
  proposals
    .command("dismiss <id>")
    .description("Dismiss a suggestion")
    .action((id: string) => proposalResolve(id, false));

  const sources = program
    .command("sources")
    .description("Folders and webhooks whose events can start Teammate work");
  sources
    .command("list [agent-id]")
    .description("List event sources")
    .action((agentId?: string) => sourcesList(agentId));
  sources
    .command("add-folder <agent-id> <name> <folder>")
    .description("Watch a folder the Teammate may use for file changes")
    .action((agentId: string, name: string, folder: string) =>
      sourceAdd("workspace", agentId, name, folder),
    );
  sources
    .command("add-webhook <agent-id> <name>")
    .description("Create a local webhook; its token is shown once")
    .action((agentId: string, name: string) =>
      sourceAdd("webhook", agentId, name),
    );
  sources
    .command("pause <id>")
    .description("Stop recording events from a source")
    .action((id: string) => sourceSetEnabled(id, false));
  sources
    .command("resume <id>")
    .description("Record events again (also retries a source with an error)")
    .action((id: string) => sourceSetEnabled(id, true));
  sources
    .command("remove <id>")
    .description("Remove a source and the triggers that use it")
    .action(sourceRemove);

  const triggers = program
    .command("triggers")
    .description("Start Teammate work when events happen");
  triggers
    .command("list [agent-id]")
    .description("List event triggers")
    .action((agentId?: string) => triggersList(agentId));
  triggers
    .command("add <agent-id> <event> <prompt...>")
    .description(
      `Create a trigger; <event> is one of ${EVENT_TRIGGER_TYPES.join(", ")}`,
    )
    .option("--title <title>", "Trigger name")
    .option("--source <source-id>", "Event source, for file and webhook events")
    .option(
      "--paths <globs>",
      "Comma-separated globs; only matching file changes count",
    )
    .option("--cooldown <minutes>", "Minimum minutes between runs", "60")
    .action(triggerAdd);
  triggers
    .command("remove <id>")
    .description("Remove a trigger")
    .action(triggerRemove);

  const schedules = program
    .command("schedules")
    .description("Manage recurring work");
  schedules.command("list").description("List schedules").action(schedulesList);
  schedules
    .command("create <agent-id> <seconds> <prompt...>")
    .description("Schedule a recurring task")
    .action(scheduleCreate);

  program
    .command("dashboard")
    .description("Start the embedded Luma browser dashboard")
    .option("--host <host>", "Core API bind address", "127.0.0.1")
    .option("--port <port>", "Core API port", "3000")
    .action((options: { host: string; port: string }) => {
      const port = Number(options.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error("Port must be an integer from 0 to 65535.");
      }
      return startDashboardEnvironment(options.host, port);
    });

  program
    .command("ask <prompt...>")
    .description("Send a one-shot prompt to Luma")
    .action(ask);

  program.command("setup").description("Choose your model provider, API key, model and workspace").action(setup);

  await program.parseAsync(argv, { from: "user" });
}
