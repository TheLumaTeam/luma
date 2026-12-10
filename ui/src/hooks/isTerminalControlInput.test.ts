import { expect, test } from "bun:test";

import { isTerminalControlInput } from "./isTerminalControlInput";

test("short text starting with a capital O is not a control report", () => {
  for (const text of ["OK", "On", "O1", "Oh"])
    expect(isTerminalControlInput(text)).toBe(false);
});

test("terminal reports are still ignored", () => {
  expect(isTerminalControlInput("\u001BOA")).toBe(true);
  expect(isTerminalControlInput("[<0;10;5M")).toBe(true);
  expect(isTerminalControlInput("\u001B[12;1R")).toBe(true);
});
