import { describe, expect, test } from "bun:test";

import type { SessionMessage } from "./protocol";
import type { Message, ToolInfo } from "./state";
import {
  finishTool,
  keepIfSame,
  mergeSnapshot,
  runSummary,
  snapshotUpdate,
  startedTool,
  toolLine,
} from "./transcript";

const info = (name: string, extra: Partial<ToolInfo> = {}): ToolInfo => ({
  name,
  input: null,
  running: false,
  failed: false,
  durationMs: null,
  startedAt: null,
  diff: null,
  ...extra,
});

const toolMessage = (id: string, tool: ToolInfo): Message => ({
  id,
  role: "tool",
  content: `${tool.name}: ${tool.input ?? ""}`,
  timestamp: 1,
  tool,
});

const snapshot = (
  role: SessionMessage["role"],
  content: string,
  extra: Partial<SessionMessage> = {},
): SessionMessage => ({
  role,
  content,
  tool: null,
  running: false,
  succeeded: null,
  expanded: false,
  elapsed_ms: null,
  ...extra,
});

const finished = (name: string, ms: number, succeeded = true) =>
  snapshot("tool", `${name} — ${ms} ms`, { tool: name, succeeded });

let next = 0;
const newId = () => `new-${++next}`;

describe("mergeSnapshot", () => {
  test("a finished tool line keeps its input and identity", () => {
    const previous = [toolMessage("keep", info("read_file", { input: "src/a.rs", running: true }))];
    const [merged] = mergeSnapshot(previous, [finished("read_file", 12)], true, newId);
    expect(merged).toMatchObject({
      id: "keep",
      content: "read_file — 12 ms",
      tool: { input: "src/a.rs", durationMs: 12, running: false, failed: false },
    });
  });

  test("repeated tools match in order from the end", () => {
    const previous = [
      toolMessage("one", info("read_file", { input: "one.rs" })),
      toolMessage("two", info("read_file", { input: "two.rs" })),
    ];
    const merged = mergeSnapshot(previous, [finished("read_file", 1), finished("read_file", 2)], true, newId);
    expect(merged.map((m) => [m.id, m.tool?.input])).toEqual([["one", "one.rs"], ["two", "two.rs"]]);
  });

  test("extra earlier messages on either side do not shift matches", () => {
    const previous = [
      { id: "connected", role: "system", content: "Connected", timestamp: 1 } as Message,
      toolMessage("old", info("read_file", { input: "old.rs", durationMs: 9 })),
      toolMessage("two", info("read_file", { input: "two.rs", durationMs: 2 })),
    ];
    const shorter = mergeSnapshot(previous, [finished("read_file", 2)], true, newId);
    expect(shorter[0]).toMatchObject({ id: "two", tool: { input: "two.rs" } });
    const longer = mergeSnapshot(previous.slice(2), [finished("read_file", 7), finished("read_file", 2)], true, newId);
    expect(longer.map((m) => m.tool?.input)).toEqual([null, "two.rs"]);
  });

  test("a different duration is a different call", () => {
    const previous = [toolMessage("a", info("read_file", { input: "a.rs", durationMs: 5 }))];
    const merged = mergeSnapshot(previous, [finished("read_file", 5), finished("read_file", 900)], true, newId);
    expect(merged.map((m) => m.tool?.input)).toEqual(["a.rs", null]);
  });

  test("another chat's tool details are never borrowed", () => {
    const previous = [toolMessage("keep", info("read_file", { input: "secret.rs" }))];
    const [merged] = mergeSnapshot(previous, [finished("read_file", 12)], false, newId);
    expect(merged!.tool?.input).toBeNull();
    expect(merged!.id).not.toBe("keep");
    expect(toolLine(merged!.tool!)).toBe("read_file  12 ms");
  });

  test("a running tool line carries its input and start time", () => {
    const before = Date.now();
    const [merged] = mergeSnapshot(
      [],
      [snapshot("tool", "run_command → ls", { tool: "run_command", running: true, elapsed_ms: 3_000 })],
      true,
      newId,
    );
    expect(merged!.tool).toMatchObject({ input: "ls", running: true, durationMs: null });
    expect(merged!.tool!.startedAt).toBeLessThanOrEqual(before - 2_900);
  });

  test("a failure is kept", () => {
    const [merged] = mergeSnapshot([], [finished("run_command", 4, false)], true, newId);
    expect(merged!.tool?.failed).toBe(true);
  });

  test("other messages keep their identity too", () => {
    const previous = [{ id: "u", role: "user", content: "Hi", timestamp: 5 } as Message];
    expect(mergeSnapshot(previous, [snapshot("user", "Hi")], true, newId)[0]).toMatchObject({ id: "u", timestamp: 5 });
  });
});

describe("live events", () => {
  test("the input is what follows the arrow or the tool name", () => {
    expect(startedTool("read_file", "read_file → src/a.rs", 10)).toMatchObject({ input: "src/a.rs", running: true, startedAt: 10 });
    expect(startedTool("search_files", 'search_files {"pattern":"x"}', 0).input).toBe('{"pattern":"x"}');
    expect(startedTool("git_status", "git_status ", 0).input).toBeNull();
    expect(startedTool("run_command", "run_command → echo a → b", 0).input).toBe("echo a → b");
  });

  test("finishing updates the running call of the same name", () => {
    const messages = [
      toolMessage("a", info("read_file", { input: "a", running: true })),
      toolMessage("b", info("run_command", { input: "ls", running: true })),
    ];
    const done = finishTool(messages, { name: "read_file", duration_ms: 7, failed: true, diff: null });
    expect(done[0]!.tool).toMatchObject({ running: false, failed: true, durationMs: 7 });
    expect(done[0]!.content).toContain("read_file — 7 ms (failed)");
    expect(done[1]!.tool!.running).toBe(true);
  });
});

describe("toolLine", () => {
  const line = (name: string, input: string | null, extra: Partial<ToolInfo> = {}) =>
    toolLine(info(name, { input, durationMs: 12, ...extra }));

  test("says what happened in plain words", () => {
    expect(line("read_file", "src/runtime.rs")).toBe("Read src/runtime.rs");
    expect(line("read_file", "src/gateway.rs", { running: true })).toBe("Reading src/gateway.rs");
    expect(line("run_command", "cargo test")).toBe("Ran cargo test");
    expect(line("run_command", "cargo test", { running: true })).toBe("Running cargo test");
    expect(line("search_files", '{"pattern":"budget_paused"}')).toBe('Searched for "budget_paused"');
    expect(line("search_files", "budget_paused", { running: true })).toBe('Searching for "budget_paused"');
    expect(line("web_search", '{"query":"ink"}')).toBe('Searched for "ink"');
    expect(line("find_files", '{"query":"agent"}')).toBe('Searched for "agent"');
    expect(line("write_file", "a.md")).toBe("Wrote a.md");
    expect(line("patch_file", "a.rs", { running: true })).toBe("Editing a.rs");
    expect(line("patch_file", "a.rs")).toBe("Edited a.rs");
    expect(line("list_directory", '{"path":"src"}')).toBe("Listed src");
    expect(line("fetch_url", "https://example.com")).toBe("Fetched https://example.com");
  });
  test("keeps unknown tools recognisable", () => {
    expect(line("save_memory", '{"key":"a"}')).toBe('save_memory {"key":"a"}');
    expect(line("save_memory", null)).toBe("save_memory  12 ms");
    expect(line("save_memory", null, { running: true, durationMs: null })).toBe("save_memory");
  });
  test("is one line and marks failures", () => {
    expect(line("run_command", "echo a\necho b", { failed: true })).toBe("Ran echo a echo b (failed)");
  });
});

test("runSummary counts by kind", () => {
  const read = info("read_file");
  expect(runSummary([read, read, info("search_files")])).toBe("Read 2 files, ran 1 search");
  expect(runSummary([read])).toBe("Read 1 file");
  expect(runSummary([info("run_command"), info("run_command"), info("save_memory")])).toBe("Ran 2 commands, used 1 other tool");
  expect(runSummary([info("save_memory"), info("git_status")])).toBe("Used 2 tools");
  expect(runSummary([read, info("run_command", { failed: true })])).toBe("Read 1 file, ran 1 command, 1 failed");
});

describe("snapshotUpdate", () => {
  const current = {
    messages: [] as Message[],
    activeChatId: "chat-1",
    lastPromptTokens: 4_000,
    cancelPending: false,
  };
  const view = (chat_id: string, busy: boolean) => ({ chat_id, busy, messages: [] });

  test("the context count survives a snapshot of the same chat only", () => {
    expect(snapshotUpdate(current, view("chat-1", false)).lastPromptTokens).toBe(4_000);
    expect(snapshotUpdate(current, view("chat-2", false)).lastPromptTokens).toBeNull();
  });
  test("a busy snapshot does not end a cancel that is still pending", () => {
    const pending = { ...current, cancelPending: true };
    expect(snapshotUpdate(pending, view("chat-1", true))).toMatchObject({ status: "cancelling", cancelPending: true });
    expect(snapshotUpdate(pending, view("chat-1", false))).toMatchObject({ status: "idle", cancelPending: false });
  });
  test("otherwise busy decides the status", () => {
    expect(snapshotUpdate(current, view("chat-1", true)).status).toBe("thinking");
    expect(snapshotUpdate(current, view("chat-1", false)).status).toBe("idle");
  });
});

test("an unchanged background result keeps the same object, so nothing redraws", () => {
  const before = { branch: "main", files: [{ path: "a", kind: "modified" }] };
  expect(keepIfSame(before, { branch: "main", files: [{ path: "a", kind: "modified" }] })).toBe(before);
  expect(keepIfSame(before, { branch: "main", files: [] })).not.toBe(before);
  expect(keepIfSame(null, null)).toBeNull();
});
