import { expect, test } from "bun:test";

import type { AgentRecord } from "../../protocol";
import { taskNotice, taskStatusAfter, teammateChoices } from "./model";

const agent = (id: string, name: string, status: string) => ({ id, name, status }) as AgentRecord;

test("the list ends with a row for a new Teammate", () => {
  expect(teammateChoices([])).toEqual([{ id: "__new", label: "+ New teammate" }]);
  expect(teammateChoices([agent("a", "Ada", "active"), agent("b", "Linus", "paused")])).toEqual([
    { id: "a", label: "Ada", right: "active" },
    { id: "b", label: "Linus", right: "paused" },
    { id: "__new", label: "+ New teammate" },
  ]);
});

test("a task waiting for approval says where to resolve it", () => {
  expect(taskNotice("waiting_for_approval")).toContain("/approvals");
  expect(taskNotice("waiting_for_approval")).toContain("in luma");
  expect(taskNotice("running")).toBeNull();
  expect(taskNotice(null)).toBeNull();
});

test("a live task's status follows its events", () => {
  expect(taskStatusAfter("running", { type: "ConfirmationRequired" })).toBe("waiting_for_approval");
  expect(taskStatusAfter("waiting_for_approval", { type: "ToolStarted" })).toBe("running");
  expect(taskStatusAfter("waiting_for_approval", { type: "Status", data: { state: "waiting" } })).toBe("waiting_for_approval");
  expect(taskStatusAfter("waiting_for_approval", { type: "Usage" })).toBe("waiting_for_approval");
});
