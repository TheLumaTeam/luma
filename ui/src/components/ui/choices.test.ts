import { expect, test } from "bun:test";

import { clampIndex, composeRow, moveIndex, windowStart } from "./choices";
import { displayWidth, fit, isNarrow } from "./layout";

test("movement clamps without wrapping", () => {
  expect(moveIndex(0, -1, 3)).toBe(0);
  expect(moveIndex(2, 1, 3)).toBe(2);
  expect(moveIndex(1, 1, 3)).toBe(2);
  expect(moveIndex(0, 1, 0)).toBe(0);
});

test("the highlight stays in range", () => {
  expect(clampIndex(5, 0)).toBe(0);
  expect(clampIndex(5, 3)).toBe(2);
  expect(clampIndex(-1, 3)).toBe(0);
});

test("the window scrolls only as far as it must", () => {
  expect(windowStart(0, 20, 5, 0)).toBe(0);
  expect(windowStart(4, 20, 5, 0)).toBe(0);
  expect(windowStart(5, 20, 5, 0)).toBe(1);
  expect(windowStart(3, 20, 5, 6)).toBe(3);
  expect(windowStart(19, 20, 5, 0)).toBe(15);
  expect(windowStart(1, 3, 5, 9)).toBe(0);
});

test("narrow is below 64 columns", () => {
  expect(isNarrow(63)).toBe(true);
  expect(isNarrow(64)).toBe(false);
});

test("fit measures display columns, not characters", () => {
  expect(displayWidth(fit("漢字漢字漢字", 7))).toBe(7);
  expect(displayWidth(fit("a👩‍💻b", 10))).toBe(10);
  expect(fit("abcdef", 4)).toBe("abc…");
  expect(fit("ab", 4)).toBe("ab  ");
  expect(fit("a\nb\tc", 6)).toBe("a b c ");
  expect(fit("abc", 0)).toBe("");
});

test("a row drops its note before shortening its label", () => {
  const choice = { id: "a", label: "/restore-checkpoint", note: "Go back to a checkpoint" };
  const row = composeRow(choice, 24, false);
  expect(row.label.trimEnd()).toBe("/restore-checkpoint");
  expect(row.note).toBe("");
  expect(displayWidth(row.label + row.note + row.right)).toBe(24);
});

test("a row fills its width exactly, with right text at the end", () => {
  for (const width of [10, 24, 44, 90])
    for (const choice of [
      { id: "a", label: "漢字漢字漢字漢字漢字漢字", note: "説明説明説明説明", right: "2h ago" },
      { id: "b", label: "short", note: "a note that goes on and on and on", right: "now" },
      { id: "c", label: "short" },
    ]) {
      const row = composeRow(choice, width, true);
      expect(displayWidth(row.label + row.note + row.right)).toBe(width);
      if (choice.right && width >= 24) expect(row.right.endsWith(choice.right)).toBe(true);
    }
});

test("notes line up when a label column is given", () => {
  const first = composeRow({ id: "a", label: "/model", note: "Change" }, 60, false, 12);
  const second = composeRow({ id: "b", label: "/sessions", note: "Reopen" }, 60, false, 12);
  expect(displayWidth(first.label)).toBe(displayWidth(second.label));
});
