import { expect, test } from "bun:test";

import { GIT_VIEWS, panelKind, recordActions, rowActivation } from "./keys";

test("each panel has a layout", () => {
  for (const id of ["tasks", "approvals", "schedules", "memory", "history"] as const) expect(panelKind(id)).toBe("records");
  for (const id of ["git", "files", "find_files", "search"] as const) expect(panelKind(id)).toBe("preview");
  for (const id of ["status", "context", "doctor", "monitor", "workspace", "version", "tools", "skills", "history_show", "history_delete", "history_prune", "teammates"] as const)
    expect(panelKind(id)).toBe("info");
  expect(panelKind("mcp")).toBe("records");
  expect(panelKind("plugins")).toBe("records");
});

test("approvals require deliberate selection while task rows open details", () => {
  expect(rowActivation("approvals")).toBe("select");
  expect(rowActivation("tasks")).toBe("open");
  expect(rowActivation("files")).toBe("open");
  expect(rowActivation("find_files")).toBe("open");
});

const ids = (actions: { id: string; keyName: string }[]) => actions.map((action) => `${action.id}:${action.keyName}`);

test("a task offers what its state allows", () => {
  for (const status of ["queued", "running", "waiting_for_input"])
    expect(ids(recordActions("tasks", { id: "t", status }))).toEqual(["cancel:c"]);
  expect(ids(recordActions("tasks", { id: "t", status: "waiting_for_approval" }))).toEqual(["approve_task:a"]);
  for (const status of ["failed", "interrupted"])
    expect(ids(recordActions("tasks", { id: "t", status }))).toEqual(["retry:r"]);
  expect(recordActions("tasks", { id: "t", status: "completed" })).toEqual([]);
  expect(recordActions("tasks", { status: "running" })).toEqual([]);
});

test("approvals offer approve and deny", () => {
  expect(ids(recordActions("approvals", { id: "a" }))).toEqual(["approve:a", "deny:d"]);
});

test("management panels expose state-aware actions", () => {
  expect(ids(recordActions("plugins", { id: "p", enabled: true }))).toEqual(["plugin_toggle:e", "plugin_remove:x"]);
  expect(ids(recordActions("schedules", { id: "s", enabled: false }))).toEqual(["schedule_toggle:e", "schedule_remove:x"]);
  expect(ids(recordActions("memory", { id: "m" }))).toEqual(["memory_remove:x"]);
  expect(ids(recordActions("history", { id: "h" }))).toEqual(["history_restore:r"]);
});

test("files can be read and attached, directories browsed", () => {
  expect(ids(recordActions("files", { path: "a.rs" }))).toEqual(["read:enter", "attach:a"]);
  expect(ids(recordActions("find_files", { path: "src/", directory: true }))).toEqual(["browse:enter"]);
  expect(ids(recordActions("git", { path: "a.rs" }))).toEqual(["diff:d"]);
  expect(ids(recordActions("history", { id: "h" }))).toEqual(["history_restore:r"]);
});

test("every Git view keeps its number key", () => {
  expect(GIT_VIEWS.map((view) => `${view.keyName} ${view.id}`)).toEqual([
    "1 status", "2 diff", "3 log", "4 branches", "5 stage", "6 unstage", "7 diff_staged", "8 status_json", "d diff_selected",
  ]);
});
