import { expect, test } from "bun:test";

import { completeArguments } from "../../shared/slashArguments";

const context = {
  chats: [
    { id: "abc123", title: "Fix the parser" },
    { id: "abd456", title: "Release notes" },
  ],
  models: ["gpt-5", "claude-opus"],
};

const values = (text: string) => completeArguments(text, context)?.suggestions.map((s) => s.value);

test("offers a command's words once its name is followed by a space", () => {
  expect(values("/auto ")).toEqual(["on", "off"]);
  expect(values("/auto o")).toEqual(["on", "off"]);
  expect(values("/auto of")).toEqual(["off"]);
  expect(values("/auto")).toBeUndefined();
});

test("/mode completes all four execution modes", () => {
  expect(values("/mode ")).toEqual(["normal", "auto", "plan", "yolo"]);
  expect(values("/mode p")).toEqual(["plan"]);
  expect(values("/mode YO")).toEqual(["yolo"]);
});

test("suggests nothing for commands that take free text or are unknown", () => {
  expect(values("/rename ")).toBeUndefined();
  expect(values("/nothing ")).toBeUndefined();
  expect(values("hello ")).toBeUndefined();
});

test("completes saved conversations by id or by title", () => {
  expect(values("/restore ab")).toEqual(["abc123", "abd456"]);
  expect(values("/restore parser")).toEqual(["abc123"]);
  expect(values("/restore zzz")).toBeUndefined();
});

test("follows a subcommand with its own arguments", () => {
  expect(values("/history ")).toEqual(["list", "show", "delete", "prune"]);
  expect(values("/history de")).toEqual(["delete"]);
  expect(values("/history delete ")).toEqual(["abc123", "abd456"]);
  expect(values("/history list ")).toBeUndefined();
  expect(values("/history show abc123 ")).toBeUndefined();
});

test("says where the word being typed starts", () => {
  expect(completeArguments("/history delete ab", context)?.start).toBe("/history delete ".length);
  expect(completeArguments("/model ", context)?.suggestions.map((s) => s.value)).toEqual([
    "session",
    "gpt-5",
    "claude-opus",
  ]);
});
