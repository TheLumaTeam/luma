import { expect, test } from "bun:test";
import { MODE_COLORS, parseModeNotice } from "./mode";

test("recognizes execution mode notices and keeps their explanation", () => {
  expect(parseModeNotice("AUTO mode. Safe calls run automatically.")).toEqual({
    mode: "auto",
    text: "AUTO mode. Safe calls run automatically.",
  });
  expect(parseModeNotice("YOLO mode.")).toEqual({
    mode: "yolo",
    text: "YOLO mode.",
  });
  expect(parseModeNotice("A normal system message")).toBeNull();
});

test("each mode notice has a matching foreground and tinted background", () => {
  expect(Object.keys(MODE_COLORS)).toEqual(["normal", "auto", "plan", "yolo"]);
  for (const colors of Object.values(MODE_COLORS)) {
    expect(colors.foreground).not.toBe(colors.background);
    expect(colors.background).toMatch(/^#[0-9a-f]{6}$/i);
  }
});
