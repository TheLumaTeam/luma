/** Tool lines: their details, how snapshots keep them, and how they read. */

import type { SessionMessage, SessionView } from "./protocol";
import type { Message, Status, ToolInfo, UiState } from "./state";

/** `<name> → <input>` for file tools and commands, else `<name> <input>`. */
function inputOf(name: string, display: string): string | null {
  for (const prefix of [`${name} → `, `${name} `])
    if (display.startsWith(prefix)) return display.slice(prefix.length).trim() || null;
  return null;
}

export function startedTool(name: string, display: string, now: number): ToolInfo {
  return {
    name,
    input: inputOf(name, display),
    running: true,
    failed: false,
    durationMs: null,
    startedAt: now,
    diff: null,
  };
}

/** The transcript with the matching running call marked finished. */
export function finishTool(
  messages: Message[],
  result: { name: string; duration_ms: number; failed: boolean; diff?: string | null },
): Message[] {
  let at = messages.findLastIndex(
    (message) => message.tool?.running && message.tool.name === result.name,
  );
  if (at < 0) at = messages.findLastIndex((message) => message.role === "tool");
  const message = messages[at];
  if (!message) return messages;
  const next = [...messages];
  next[at] = {
    ...message,
    content: `${message.content}\n${result.name} — ${result.duration_ms} ms${result.failed ? " (failed)" : ""}${result.diff ? `\n${result.diff}` : ""}`,
    tool: message.tool && {
      ...message.tool,
      running: false,
      failed: result.failed,
      durationMs: result.duration_ms,
      diff: result.diff ?? null,
    },
  };
  return next;
}

/** What a snapshot says about one tool line. A finished one has no input. */
function snapshotTool(message: SessionMessage, name: string, now: number): ToolInfo {
  const finished = message.running ? null : /^(\S+) — (\d+) ms$/.exec(message.content);
  return {
    name,
    input: finished ? null : inputOf(name, message.content),
    running: message.running,
    failed: message.succeeded === false,
    durationMs: finished ? Number(finished[2]) : null,
    startedAt: message.running ? now - (message.elapsed_ms ?? 0) : null,
    diff: null,
  };
}

const sameCall = (before: ToolInfo, after: ToolInfo) =>
  before.name === after.name &&
  (before.input === null || after.input === null || before.input === after.input) &&
  (before.durationMs === null || after.durationMs === null || before.durationMs === after.durationMs);

/**
 * A snapshot holds less than the live events did: a finished tool line is only
 * a name and a duration. For the same chat, carry over what is already known.
 * Messages are matched from the end, since both sides may have dropped or
 * gained earlier entries.
 */
export function mergeSnapshot(
  previous: Message[],
  incoming: SessionMessage[],
  sameChat: boolean,
  newId: () => string = () => crypto.randomUUID(),
): Message[] {
  const known = sameChat ? previous : [];
  const claimed = new Set<number>();
  let toolsBefore = known.length;
  const now = Date.now();
  const merged: Message[] = new Array(incoming.length);

  for (let index = incoming.length - 1; index >= 0; index--) {
    const source = incoming[index]!;
    const name = source.role === "tool" ? source.tool : null;
    const tool = name ? snapshotTool(source, name, now) : undefined;
    let match = -1;
    for (let at = (tool ? toolsBefore : known.length) - 1; at >= 0; at--) {
      const candidate = known[at]!;
      if (claimed.has(at)) continue;
      if (
        tool
          ? candidate.tool !== undefined && sameCall(candidate.tool, tool)
          : candidate.role === source.role && candidate.content === source.content
      ) {
        match = at;
        break;
      }
    }
    const before = known[match];
    if (match >= 0) {
      claimed.add(match);
      // Tool calls stay in order: earlier ones match earlier ones.
      if (tool) toolsBefore = match;
    }
    merged[index] = {
      id: before?.id ?? newId(),
      role: source.role,
      content: source.content,
      timestamp: before?.timestamp ?? now,
      ...(tool
        ? {
            tool: {
              ...tool,
              input: tool.input ?? before?.tool?.input ?? null,
              durationMs: tool.durationMs ?? before?.tool?.durationMs ?? null,
              startedAt: before?.tool?.startedAt ?? tool.startedAt,
              diff: before?.tool?.diff ?? null,
            },
          }
        : {}),
    };
  }
  return merged;
}

/**
 * `previous` when `next` says the same. Ink redraws a tall screen by clearing
 * it, scrollback included, so a background poll must not redraw for nothing.
 */
export function keepIfSame<T>(previous: T, next: T): T {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

/** The parts of the state a session snapshot replaces with care. */
export function snapshotUpdate(
  current: Pick<UiState, "messages" | "activeChatId" | "lastPromptTokens" | "cancelPending">,
  view: Pick<SessionView, "chat_id" | "busy" | "messages">,
): Pick<UiState, "messages" | "lastPromptTokens" | "cancelPending"> & { status: Status } {
  const sameChat = view.chat_id === current.activeChatId;
  // The core still calls a cancelling request busy. Until it stops, a new
  // prompt would be refused.
  const cancelPending = current.cancelPending && view.busy;
  return {
    messages: mergeSnapshot(current.messages, view.messages, sameChat),
    lastPromptTokens: sameChat ? current.lastPromptTokens : null,
    cancelPending,
    status: cancelPending ? "cancelling" : view.busy ? "thinking" : "idle",
  };
}

/** A value from a tool's input, which is JSON or a plain string. */
function field(input: string, ...keys: string[]): string | null {
  if (!input.startsWith("{")) return input;
  try {
    const value = JSON.parse(input) as Record<string, unknown>;
    for (const key of keys)
      if (typeof value[key] === "string" && value[key]) return value[key] as string;
  } catch {
    return null;
  }
  return null;
}

type Words = { done: string; doing: string; keys?: string[]; quote?: boolean };

const search: Words = { done: "Searched for", doing: "Searching for", keys: ["pattern", "query"], quote: true };

const words: Record<string, Words> = {
  read_file: { done: "Read", doing: "Reading" },
  write_file: { done: "Wrote", doing: "Writing" },
  patch_file: { done: "Edited", doing: "Editing" },
  run_command: { done: "Ran", doing: "Running" },
  list_directory: { done: "Listed", doing: "Listing", keys: ["path"] },
  fetch_url: { done: "Fetched", doing: "Fetching", keys: ["url"] },
  http_request: { done: "Requested", doing: "Requesting", keys: ["url"] },
  file_metadata: { done: "Inspected", doing: "Inspecting", keys: ["path"] },
  load_skill: { done: "Loaded skill", doing: "Loading skill", keys: ["name"] },
  search_files: search,
  find_files: search,
  find_symbols: search,
  find_references: search,
  web_search: search,
};

/** One line saying what a tool did or is doing. */
export function toolLine(tool: ToolInfo): string {
  const known = words[tool.name];
  const value =
    known && tool.input !== null
      ? known.keys
        ? field(tool.input, ...known.keys)
        : tool.input
      : null;
  let line: string;
  if (known && value !== null)
    line = `${tool.running ? known.doing : known.done} ${known.quote ? `"${value}"` : value}`;
  else if (tool.input !== null) line = `${tool.name} ${tool.input}`;
  else
    line = tool.durationMs === null ? tool.name : `${tool.name}  ${tool.durationMs} ms`;
  return `${line.replace(/[\u0000-\u001F\u007F]+/g, " ")}${tool.failed ? " (failed)" : ""}`;
}

const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;

/** Sums up a finished run of tool calls, for its collapsed line. */
export function runSummary(tools: ToolInfo[]): string {
  const reads = tools.filter((tool) => tool.name === "read_file").length;
  const searches = tools.filter((tool) => words[tool.name] === search).length;
  const commands = tools.filter((tool) => tool.name === "run_command").length;
  const other = tools.length - reads - searches - commands;
  const parts = [
    reads ? `read ${count(reads, "file")}` : "",
    searches ? `ran ${count(searches, "search", "searches")}` : "",
    commands ? `ran ${count(commands, "command")}` : "",
    other ? `used ${count(other, other === tools.length ? "tool" : "other tool")}` : "",
    // A collapsed line must not hide that something went wrong.
    tools.some((tool) => tool.failed) ? `${tools.filter((tool) => tool.failed).length} failed` : "",
  ].filter(Boolean);
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
