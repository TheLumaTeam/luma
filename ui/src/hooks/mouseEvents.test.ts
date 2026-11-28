import { describe, expect, test } from "bun:test";

import { isTerminalControlInput } from "./isTerminalControlInput";
import { MOUSE_DISABLE, MOUSE_ENABLE, parseMouseInput, screenOrigin } from "./mouseEvents";

describe("parseMouseInput", () => {
  test("reads a left press with 0-based coordinates", () => {
    expect(parseMouseInput("[<0;5;3M")).toMatchObject({ action: "press", button: 0, x: 4, y: 2, shift: false });
    expect(parseMouseInput("\x1b[<0;5;3M")).toMatchObject({ action: "press" });
  });
  test("a drag is motion, never a press", () => {
    expect(parseMouseInput("[<32;5;3M")?.action).toBe("move");
  });
  test("hover is motion", () => {
    expect(parseMouseInput("[<35;5;3M")?.action).toBe("move");
  });
  test("a lower-case terminator is a release, even after motion", () => {
    expect(parseMouseInput("[<0;5;3m")?.action).toBe("release");
    expect(parseMouseInput("[<32;5;3m")?.action).toBe("release");
  });
  test("reads the wheel", () => {
    expect(parseMouseInput("[<64;5;3M")).toMatchObject({ action: "wheel", wheelDirection: "up" });
    expect(parseMouseInput("[<65;5;3M")).toMatchObject({ action: "wheel", wheelDirection: "down" });
    expect(parseMouseInput("[<0;5;3M")?.wheelDirection).toBeNull();
  });
  test("reports modifiers", () => {
    expect(parseMouseInput("[<4;5;3M")?.shift).toBe(true);
  });
  test("ignores other input", () => {
    expect(parseMouseInput("hello")).toBeNull();
    expect(parseMouseInput("[12;1R")).toBeNull();
  });
});

test("mouse reporting is switched off for everything it switched on", () => {
  expect(MOUSE_ENABLE).toContain("\x1b[?1003h");
  const modes = (text: string, end: string) =>
    [...text.matchAll(new RegExp(`\\?(\\d+)${end}`, "g"))].map((match) => match[1]).sort();
  expect(modes(MOUSE_DISABLE, "l")).toEqual(modes(MOUSE_ENABLE, "h"));
});

test("terminal reports are kept out of text fields", () => {
  for (const report of ["\x1b[<35;10;4M", "[<35;10;4M", "[<0;1;1m", "[12;1R", "]11;rgb:0000/0000/0000\x07"])
    expect(isTerminalControlInput(report)).toBe(true);
  for (const typed of ["hello", "[1]", "]", "[<", "O"])
    expect(isTerminalControlInput(typed)).toBe(false);
});

test("every handler that inserts typed text drops terminal reports first", async () => {
  const glob = new Bun.Glob("**/*.tsx");
  const root = new URL("..", import.meta.url).pathname;
  const missing: string[] = [];
  for await (const file of glob.scan(root)) {
    if (file.endsWith(".test.tsx")) continue;
    const source = await Bun.file(root + file).text();
    const handlers = source.match(/\buseInput\(/g)?.length ?? 0;
    const guards = source.match(/isTerminalControlInput\(input\)/g)?.length ?? 0;
    if (guards < handlers) missing.push(file);
  }
  expect(missing).toEqual([]);
});

describe("screenOrigin", () => {
  // `cursorRow` is 1-based, as the terminal reports it.
  test("is the row above the cursor by the height of the output", () => {
    expect(screenOrigin(20, 5, 30)).toBe(14);
    expect(screenOrigin(3, 5, 30)).toBe(0);
  });
  test("is the top when the output exactly fills the screen", () => {
    expect(screenOrigin(30, 30, 30)).toBe(0);
  });
  test("is above the screen when the output has scrolled past it", () => {
    expect(screenOrigin(30, 42, 30)).toBe(-12);
  });
});
