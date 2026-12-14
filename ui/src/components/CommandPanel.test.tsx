import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import type { ComponentProps } from "react";

import { KEY, click, hover, locate, plain, tick } from "../testing/keys";
import { CommandPanel } from "./CommandPanel";

afterEach(cleanup);

type Props = ComponentProps<typeof CommandPanel>;

const approval = (id: string, tool: string, args: object | string) => ({
  id, agent_id: "agent-1", task_id: "task-1", tool, arguments: typeof args === "string" ? args : JSON.stringify(args), status: "pending", created_at: 1,
});
const approvals = (...ids: string[]) => JSON.stringify(ids.map((id) => approval(id, `tool_${id}`, { path: `${id}.rs` })));

async function mount(props: Partial<Props> & { id: Props["id"] }) {
  const calls: unknown[][] = [];
  const all: Props = {
    output: null,
    loading: false,
    error: null,
    onRun: (...args) => calls.push(["run", ...args]),
    onAttach: (path) => calls.push(["attach", path]),
    onAction: (...args) => calls.push(["action", ...args]),
    onOpenTask: (taskId) => calls.push(["openTask", taskId]),
    onDismissNotice: () => calls.push(["dismiss"]),
    onClose: () => calls.push(["close"]),
    ...props,
  };
  const view = render(<CommandPanel {...all} />);
  await tick();
  const send = async (...keys: string[]) => {
    for (const key of keys) {
      view.stdin.write(key);
      await tick();
    }
  };
  return {
    ...view,
    calls,
    actions: () => calls.filter((call) => call[0] === "action"),
    text: () => plain(view.lastFrame()),
    send,
    update: async (next: Partial<Props>) => {
      Object.assign(all, next);
      view.rerender(<CommandPanel {...all} />);
      await tick();
    },
    clickOn: async (label: string) => {
      const at = locate(view.lastFrame(), label);
      await send(click(at.x, at.y));
    },
    hoverOn: async (label: string) => {
      const at = locate(view.lastFrame(), label);
      await send(hover(at.x, at.y));
    },
  };
}

describe("approvals", () => {
  const open = () => mount({ id: "approvals", output: approvals("one", "two", "three") });

  test("shows no title and no bracket buttons", async () => {
    const view = await open();
    expect(view.text()).not.toContain("Approval Inbox");
    expect(view.text()).not.toContain("[ ");
  });
  test("shows the selected request's tool and readable arguments", async () => {
    const view = await mount({ id: "approvals", output: JSON.stringify([approval("w", "write_file", { path: "a.rs", content: "line 1\nline 2" })]) });
    expect(view.text()).toContain("write_file");
    expect(view.text()).toContain("path: a.rs");
    expect(view.text()).toMatch(/content:\s*\n\s+line 1\s*\n\s+line 2/);
    expect(view.text()).toContain("approve a   deny d");
  });
  test("Enter and clicking a row never act", async () => {
    const view = await open();
    await view.send(KEY.enter);
    await view.clickOn("tool_two");
    await view.send(KEY.enter);
    expect(view.actions()).toEqual([]);
  });
  test("the action keys and words act on the chosen request", async () => {
    const view = await open();
    await view.send("a");
    await view.send(KEY.down, "d");
    await view.clickOn("approve a");
    expect(view.actions()).toEqual([
      ["action", "approval_resolve", "one", true],
      ["action", "approval_resolve", "two", false],
      ["action", "approval_resolve", "two", true],
    ]);
  });
  test("moving the mouse down to an action does not change the choice", async () => {
    const view = await open();
    await view.hoverOn("tool_two");
    await view.hoverOn("tool_three");
    await view.clickOn("approve a");
    expect(view.actions()).toEqual([["action", "approval_resolve", "one", true]]);
  });
  test("with no requests, action keys do nothing", async () => {
    const view = await mount({ id: "approvals", output: "[]" });
    await view.send("a", "d", KEY.enter, KEY.down, "a");
    expect(view.actions()).toEqual([]);
    expect(view.text()).toContain("No pending approvals.");
  });
  test("a refresh keeps the same request chosen", async () => {
    const view = await open();
    await view.send(KEY.down, KEY.down);
    // A refresh first empties the output, then brings rows in a new order.
    await view.update({ output: null, loading: true });
    expect(view.text()).toContain("tool_three");
    await view.update({ output: approvals("zero", "three", "one", "two"), loading: false });
    await view.send("a");
    expect(view.actions()).toEqual([["action", "approval_resolve", "three", true]]);
  });
  test("when the chosen request vanishes, a key already on its way hits nothing", async () => {
    const view = await open();
    await view.send(KEY.down);
    await view.update({ output: approvals("one", "three") });
    await view.send("a");
    expect(view.actions()).toEqual([]);
    await tick(320);
    await view.send("a");
    expect(view.actions()).toEqual([["action", "approval_resolve", "three", true]]);
  });
});

describe("tasks", () => {
  const output = JSON.stringify([
    { id: "r", title: "Audit gateway", status: "running", checkpoint: { plan: "Look around", completed_actions: ["read_file: x"] } },
    { id: "f", title: "Fix budgets", status: "failed" },
  ]);
  test("shows progress, opens task details, and offers what the state allows", async () => {
    const view = await mount({ id: "tasks", output });
    expect(view.text()).toContain("Look around");
    expect(view.text()).toContain("cancel c");
    await view.send(KEY.enter);
    await view.clickOn("Fix budgets");
    expect(view.actions()).toEqual([]);
    expect(view.calls.filter((call) => call[0] === "openTask")).toEqual([
      ["openTask", "r"],
      ["openTask", "f"],
    ]);
    expect(view.text()).toContain("retry r");
    await view.send("c");
    await view.send("r");
    expect(view.actions()).toEqual([["action", "task_retry", "f"]]);
  });
  test("a task waiting for approval can be approved directly from the task list", async () => {
    const view = await mount({ id: "tasks", output: JSON.stringify([{ id: "task-approval", title: "Deploy app", status: "waiting_for_approval" }]) });
    expect(view.text()).toContain("approve a");
    await view.send("a");
    expect(view.actions()).toEqual([["action", "task_approve", "task-approval"]]);
  });
  test("Ctrl+F filters the tasks, and the line can be clicked", async () => {
    const view = await mount({ id: "tasks", output });
    expect(view.text()).toContain("ctrl+f to filter tasks");
    await view.send("\u0006", "b", "u", "d");
    expect(view.text()).not.toContain("Audit gateway");
    expect(view.text()).toContain("Fix budgets");
    await view.send(KEY.enter, "r");
    expect(view.actions()).toEqual([["action", "task_retry", "f"]]);
  });
});

test("approvals, tasks and monitor keep refreshing", async () => {
  const view = await mount({ id: "tasks", output: "[]" });
  await tick(3_100);
  expect(view.calls).toContainEqual(["run", "tasks", null]);
}, 8_000);

describe("files", () => {
  const output = "src/\nREADME.md";
  test("click attaches a file or opens a folder, and Enter reads, as before", async () => {
    const view = await mount({ id: "files", output });
    await view.clickOn("README.md");
    await view.clickOn("src/");
    expect(view.calls).toEqual([["attach", "README.md"], ["run", "files", "src/"]]);
    await view.send(KEY.down, KEY.enter);
    expect(view.calls.at(-1)).toEqual(["run", "read_file", "README.md"]);
  });
  test("a file's contents appear below the list, which stays", async () => {
    const view = await mount({ id: "files", output });
    await view.send(KEY.down, KEY.enter);
    await view.update({ output: null, loading: true });
    await view.update({ output: "1: # Luma", loading: false });
    expect(view.text()).toContain("❯ README.md");
    expect(view.text()).toContain("1: # Luma");
    await view.clickOn("attach a");
    expect(view.calls.at(-1)).toEqual(["attach", "README.md"]);
  });
});

describe("git", () => {
  test("the views are one clickable row with number keys", async () => {
    const view = await mount({ id: "git", output: "## main\n M other.txt" });
    for (const name of ["1 status", "2 diff", "3 log", "4 branches", "5 stage", "6 unstage", "7 staged", "8 changed files", "d diff selected"])
      expect(view.text().replace(/\s+/g, " ")).toContain(name);
    await view.send("3");
    await view.clickOn("2 diff");
    expect(view.calls).toEqual([["run", "git", "log"], ["run", "git", "diff"]]);
  });
  test("diffs are drawn as diffs and n jumps between changes", async () => {
    const diff = ["diff --git a/a b/a", "--- a/a", "+++ b/a", "@@ -1,40 +1,40 @@", ...Array.from({ length: 30 }, (_, i) => ` same ${i}`), "-old", "+new", ...Array.from({ length: 8 }, () => " tail")].join("\n");
    const view = await mount({ id: "git", output: "## main" });
    await view.send("2");
    await view.update({ output: diff });
    expect(view.text()).not.toContain("@@");
    expect(view.text()).not.toContain("old");
    await view.send("n");
    expect(view.text()).toContain("- old");
  });
  test("changed files show path and kind only, and d shows that diff", async () => {
    const view = await mount({ id: "git", output: "## main" });
    await view.send("8");
    await view.update({ output: JSON.stringify({ branch: "main", files: [{ path: "other.txt", kind: "modified", additions: 4, deletions: 2 }] }) });
    expect(view.text()).toMatch(/other\.txt\s+modified/);
    expect(view.text()).not.toContain("+4");
    await view.send("d");
    expect(view.calls.at(-1)).toEqual(["run", "git", "diff:other.txt"]);
  });
  test("staging takes a typed path, by Enter or click", async () => {
    const view = await mount({ id: "git", output: "## main" });
    await view.send("5", "o", "t", "h", "e", "r");
    await view.send(KEY.enter);
    await view.clickOn("stage enter");
    expect(view.calls).toEqual([["run", "git", "stage:other"], ["run", "git", "stage:other"]]);
  });
});

describe("input panels", () => {
  test("history prune still needs the typed confirmation", async () => {
    const view = await mount({ id: "history_prune" });
    expect(view.text()).toContain("Type confirm to permanently delete all saved conversations");
    await view.send(KEY.enter);
    expect(view.calls).toEqual([]);
    await view.send(..."confirm", KEY.enter);
    expect(view.calls).toEqual([["run", "history_prune", "confirm"]]);
  });
  test("search shows file matches below the matching conversations", async () => {
    const output = JSON.stringify({ workspace_files: "notes.txt:3: tx.commit()", conversations: [{ id: "c", title: "Fix budgets", snippet: "commit it" }] });
    const view = await mount({ id: "search", output });
    expect(view.text()).toContain("Fix budgets");
    expect(view.text()).toContain("notes.txt:3: tx.commit()");
  });
  test("search runs on Enter", async () => {
    const view = await mount({ id: "search" });
    await view.send(..."budget", KEY.enter);
    expect(view.calls).toEqual([["run", "search", "budget"]]);
  });
});

describe("read-only panels", () => {
  test("status lines up in two columns", async () => {
    const view = await mount({ id: "status", output: "Luma Core v1\nProvider: openai\nSession cost: $0.10" });
    expect(view.text()).toContain("Luma Core v1");
    expect(locate(view.lastFrame(), "openai").x).toBe(locate(view.lastFrame(), "$0.10").x);
    expect(view.text()).not.toContain("Runtime Status");
  });
  test("an empty list says what happened", async () => {
    expect((await mount({ id: "mcp", output: "[]" })).text()).toContain("No MCP servers are configured.");
    cleanup();
    expect((await mount({ id: "plugins", output: "[]" })).text()).toContain("No plugins are installed.");
  });
  test("loading and failure are one line each", async () => {
    expect((await mount({ id: "doctor", loading: true })).text()).toContain("Loading…");
    cleanup();
    expect((await mount({ id: "doctor", error: "No such file" })).text()).toContain("No such file");
  });
  test("long output pages", async () => {
    const view = await mount({ id: "tools", output: Array.from({ length: 40 }, (_, i) => `tool_${i}`).join("\n") });
    expect(view.text()).toContain("Lines 1–14 of 40");
    await view.send("\u001B[6~");
    expect(view.text()).toContain("Lines 11–24 of 40");
  });
  test("every panel closes by Escape or click, and Ctrl+D dismisses a notice", async () => {
    const view = await mount({ id: "version", output: "Luma Core v1" });
    await view.clickOn("esc close");
    await view.send(KEY.escape, "\u0004");
    expect(view.calls).toEqual([["close"], ["close"], ["dismiss"]]);
  });
});

test("MCP panel offers enable/disable and removal for the selected server", async () => {
  const view = await mount({ id: "mcp", output: JSON.stringify([{ id: "local-tools", name: "Local tools", transport: "stdio", enabled: false, command: "uvx", args: ["server"] }]) });
  expect(view.text()).toContain("enable e");
  await view.send("e");
  expect(view.actions()).toEqual([["action", "mcp_set_enabled", "local-tools", true]]);
  await view.send("x");
  expect(view.actions().at(-1)).toEqual(["action", "mcp_remove", "local-tools"]);
});

test("plugins can be enabled/disabled or uninstalled", async () => {
  const plugin = [{ id: "formatter", enabled: false, installed_at: 1 }, { id: "formatter", name: "Formatter", version: "1.0", description: "Format source", command: "uvx", args: [], tools: [] }];
  const view = await mount({ id: "plugins", output: JSON.stringify([plugin]) });
  expect(view.text()).toContain("Formatter");
  expect(view.text()).toContain("enable e");
  await view.send("e");
  expect(view.actions()).toEqual([["action", "plugin_set_enabled", "formatter", true]]);
  await view.send("x");
  expect(view.actions().at(-1)).toEqual(["action", "plugin_uninstall", "formatter"]);
});

test("schedules can be paused/resumed or deleted", async () => {
  const view = await mount({ id: "schedules", output: JSON.stringify([{ id: "daily", title: "Daily report", enabled: true, prompt: "Summarize" }]) });
  expect(view.text()).toContain("pause e");
  await view.send("e");
  expect(view.actions()).toEqual([["action", "schedule_set_enabled", "daily", false]]);
  await view.send("x");
  expect(view.actions().at(-1)).toEqual(["action", "schedule_delete", "daily"]);
});

test("saved memories can be deleted and history entries restored", async () => {
  const memories = await mount({ id: "memory", output: JSON.stringify({ user: [{ id: "memory-1", content: "Use Rust" }], project: [] }) });
  expect(memories.text()).toContain("Use Rust");
  await memories.send("x");
  expect(memories.actions()).toEqual([["action", "memory_delete", "memory-1"]]);

  const history = await mount({ id: "history", output: JSON.stringify([{ id: "chat-1", title: "Fix parser", updated_at: 1 }]) });
  expect(history.text()).toContain("restore r");
  await history.send("r");
  expect(history.actions()).toEqual([["action", "history_restore", "chat-1"]]);
});
