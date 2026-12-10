import { expect, test } from "bun:test";

import { nextBoundary, previousBoundary } from "./cursor";

test("steps over an emoji as one character", () => {
  const value = "a😀b";
  expect(nextBoundary(value, 1)).toBe(3);
  expect(previousBoundary(value, 3)).toBe(1);
});

test("steps over a letter with its accent", () => {
  const value = "éx";
  expect(nextBoundary(value, 0)).toBe(2);
  expect(previousBoundary(value, 2)).toBe(0);
});

test("stays inside the text", () => {
  expect(previousBoundary("ab", 0)).toBe(0);
  expect(nextBoundary("ab", 2)).toBe(2);
});
