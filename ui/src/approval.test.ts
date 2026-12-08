import { describe, expect, test } from "bun:test";

import {
  approvalChoices,
  approvalKey,
  approvalTitle,
  changeNotShown,
  initialApprovalIndex,
  sendApproveAndAuto,
  sendDenyAndStop,
  stillPending,
} from "./approval";
import type { ClientMessage } from "./protocol";
import type { Message } from "./state";

const edit = { name: "patch_file", input: '{"path":"src/runtime.rs","old":"a","new":"b"}' };
const command = { name: "run_command", input: "run_command → cargo test" };
const plan = { name: "approve_plan", input: "Plan:\n1. look" };
const wide = { autoMode: false, narrow: false };
const ids = (choices: { id: string }[]) => choices.map((choice) => choice.id);

describe("approvalTitle", () => {
  test("names what is being approved", () => {
    expect(approvalTitle(edit)).toBe("Apply this edit to src/runtime.rs?");
    expect(approvalTitle({ ...edit, name: "write_file" })).toBe("Apply this edit to src/runtime.rs?");
    expect(approvalTitle(command)).toBe("Run this command?");
    expect(approvalTitle(plan)).toBe("Approve this plan?");
    expect(approvalTitle({ name: "http_request", input: "x" })).toBe("Allow http_request?");
  });
  test("falls back when an edit's input cannot be read", () => {
    expect(approvalTitle({ name: "patch_file", input: "not json" })).toBe("Allow patch_file?");
    expect(approvalTitle({ name: "patch_file", input: "{}" })).toBe("Allow patch_file?");
  });
});

describe("approvalChoices", () => {
  test("offers auto mode only for a shell command while it is off", () => {
    expect(ids(approvalChoices(command, wide))).toEqual(["yes", "yes_auto", "no"]);
    expect(ids(approvalChoices(command, { ...wide, autoMode: true }))).toEqual(["yes", "no"]);
    expect(ids(approvalChoices(edit, wide))).toEqual(["yes", "no"]);
    expect(ids(approvalChoices(plan, wide))).toEqual(["yes", "no"]);
    expect(ids(approvalChoices({ name: "http_request", input: "x" }, wide))).toEqual(["yes", "no"]);
  });
  test("uses shorter words when narrow", () => {
    expect(approvalChoices(command, wide).map((c) => c.label)).toEqual(["Yes", "Yes, and turn on auto mode", "No, tell Luma what to do differently"]);
    expect(approvalChoices(command, { ...wide, narrow: true }).map((c) => c.label)).toEqual(["Yes", "Yes, turn on auto mode", "No, change it"]);
  });
});

test("a change that is not fully shown starts on No", () => {
  const choices = approvalChoices(edit, wide);
  expect(initialApprovalIndex(choices, false)).toBe(0);
  expect(choices[initialApprovalIndex(choices, true)]!.id).toBe("no");
});

describe("changeNotShown", () => {
  const preview = (diff: string, path = "src/runtime.rs"): Message => ({ id: diff, role: "preview", content: `${path}\n${diff}`, timestamp: 0 });
  test("reads the truncation note of the latest preview for that file", () => {
    expect(changeNotShown(edit, [preview("-a\n+b\n")])).toBe(false);
    expect(changeNotShown(edit, [preview("-a\n+b\n"), preview("-a\n… diff truncated\n")])).toBe(true);
    // The latest preview is for another file, so this request's own is missing.
    expect(changeNotShown(edit, [preview("-a\n+b\n"), preview("-c\n", "other.rs")])).toBe(true);
  });
  test("an edit with no preview on screen is not shown at all", () => {
    expect(changeNotShown(edit, [])).toBe(true);
  });
  const after = (role: Message["role"], content: string): Message => ({ id: content, role, content, timestamp: 0 });
  test("an older preview of the same file does not stand in for this request's", () => {
    const old = preview("-a\n+b\n");
    for (const ended of [
      after("tool", "patch_file: patch_file → src/runtime.rs"),
      after("user", "try again"),
      after("assistant", "Here is another go."),
      after("system", "Skipped patch_file."),
    ])
      expect([ended.content, changeNotShown(edit, [old, ended])]).toEqual([ended.content, true]);
  });
  test("notes added while the request waits do not hide its preview", () => {
    expect(changeNotShown(edit, [preview("-a\n+b\n"), after("system", "Auto mode is on.")])).toBe(false);
  });
  test("an edit whose file cannot be read matches no preview", () => {
    expect(changeNotShown({ name: "patch_file", input: "not json" }, [preview("-a\n+b\n")])).toBe(true);
  });
  test("other approvals have no diff to lose", () => {
    expect(changeNotShown(command, [])).toBe(false);
  });
});

describe("approvalKey", () => {
  const choices = approvalChoices(command, wide);
  const press = (input: string, at = 1_300, key = {}) => approvalKey(input, { escape: false, ...key }, choices, 1_000, at);
  test("ignores keys for 300 ms", () => {
    expect(press("a", 1_200)).toBeNull();
    expect(press("", 1_299, { escape: true })).toBeNull();
    expect(press("a", 1_300)).toBe("yes");
  });
  test("approves and denies by letter, and denies on Escape", () => {
    expect(press("y")).toBe("yes");
    expect(press("A")).toBe("yes");
    expect(press("d")).toBe("no");
    expect(press("n")).toBe("no");
    expect(press("", 1_300, { escape: true })).toBe("no");
  });
  test("number keys choose by position", () => {
    expect([press("1"), press("2"), press("3"), press("4"), press("0")]).toEqual(["yes", "yes_auto", "no", null, null]);
    expect(approvalKey("2", { escape: false }, approvalChoices(edit, wide), 0, 999)).toBe("no");
  });
  test("pasted text and shortcuts answer nothing", () => {
    expect(press("yes please")).toBeNull();
    expect(press("a", 1_300, { ctrl: true })).toBeNull();
    expect(press("d", 1_300, { meta: true })).toBeNull();
  });
});

describe("what is sent", () => {
  const record = () => {
    const sent: ClientMessage[] = [];
    return { sent, send: (message: ClientMessage) => void sent.push(message) };
  };
  test("No sends the rejection and then cancels the turn", () => {
    const { sent, send } = record();
    sendDenyAndStop(send);
    expect(sent).toEqual([{ type: "confirm", data: { allowed: false } }, { type: "cancel" }]);
  });
  test("auto mode is switched on before approving", () => {
    const { sent, send } = record();
    sendApproveAndAuto(send);
    expect(sent).toEqual([{ type: "prompt", data: { text: "/auto on" } }, { type: "confirm", data: { allowed: true } }]);
  });
  test("a snapshot taken before the answer arrived does not ask again", () => {
    expect(stillPending(command, command)).toEqual({ confirmation: null, answered: command });
    expect(stillPending(null, command)).toEqual({ confirmation: null, answered: null });
    expect(stillPending(edit, command)).toEqual({ confirmation: edit, answered: null });
    expect(stillPending(edit, null)).toEqual({ confirmation: edit, answered: null });
  });
});
