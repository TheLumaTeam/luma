import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
// Ink's own tokenizer, with the repo's patch applied.
import { createInputParser } from "../node_modules/ink/build/input-parser.js";

import {
  detectMode,
  isOscReply,
  modeFromColorFgBg,
  parseOsc11,
  queryBackground,
} from "./terminalBackground";
import { setMode, theme } from "./theme";

describe("parseOsc11", () => {
  test("reads light and dark replies with either terminator", () => {
    expect(parseOsc11("\x1b]11;rgb:ffff/ffff/ffff\x07")).toBe("light");
    expect(parseOsc11("\x1b]11;rgb:1414/1515/1818\x1b\\")).toBe("dark");
  });
  test("reads two-digit channels", () => {
    expect(parseOsc11("\x1b]11;rgb:fa/fa/fa\x07")).toBe("light");
    expect(parseOsc11("\x1b]11;rgb:10/10/12\x07")).toBe("dark");
  });
  test("rejects anything else", () => {
    expect(parseOsc11("hello")).toBeNull();
    expect(parseOsc11("\x1b]11;?\x07")).toBeNull();
  });
});

test("COLORFGBG takes the background from the last field", () => {
  expect(modeFromColorFgBg("15;0")).toBe("dark");
  expect(modeFromColorFgBg("0;15")).toBe("light");
  expect(modeFromColorFgBg("0;default;7")).toBe("light");
  expect(modeFromColorFgBg("15;8")).toBe("dark");
  expect(modeFromColorFgBg("15;default")).toBeNull();
  expect(modeFromColorFgBg("0;12")).toBeNull();
  expect(modeFromColorFgBg(undefined)).toBeNull();
});

describe("detectMode", () => {
  test("LUMA_THEME wins without querying the terminal", async () => {
    let asked = false;
    const mode = await detectMode({ LUMA_THEME: "light" }, async () => {
      asked = true;
      return null;
    });
    expect(mode).toBe("light");
    expect(asked).toBe(false);
  });
  test("then the query, then COLORFGBG, then dark", async () => {
    const white = async () => "\x1b]11;rgb:ffff/ffff/ffff\x07";
    expect(await detectMode({ COLORFGBG: "15;0" }, white)).toBe("light");
    expect(await detectMode({ COLORFGBG: "0;15" }, async () => null)).toBe("light");
    expect(await detectMode({}, async () => null)).toBe("dark");
  });
});

function fakeTerminal(reply?: string) {
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    rawModes: [] as boolean[],
    queued: [] as string[],
    unshifted: [] as string[],
    setRawMode(value: boolean) {
      this.isRaw = value;
      this.rawModes.push(value);
    },
    setEncoding() {},
    pause() {},
    ref() {},
    unref() {},
    read() {
      return this.queued.shift() ?? null;
    },
    unshift(chunk: string) {
      this.unshifted.push(chunk);
    },
  });
  const written: string[] = [];
  const stdout = {
    isTTY: true,
    write(text: string) {
      written.push(text);
      if (reply !== undefined)
        queueMicrotask(() => {
          stdin.queued.push(reply);
          stdin.emit("readable");
        });
      return true;
    },
  };
  return { stdin, stdout, written };
}

describe("queryBackground", () => {
  test("a query that is never answered resolves null and restores raw mode", async () => {
    const { stdin, stdout, written } = fakeTerminal();
    const started = Date.now();
    expect(await queryBackground(stdin as never, stdout as never, 30)).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
    expect(written).toEqual(["\x1b]11;?\x07"]);
    expect(stdin.rawModes).toEqual([true, false]);
    expect(stdin.listenerCount("readable")).toBe(0);
  });
  test("returns the reply and hands back keys typed around it", async () => {
    const reply = "\x1b]11;rgb:0000/0000/0000\x07";
    const { stdin, stdout } = fakeTerminal(`ab${reply}c`);
    expect(await queryBackground(stdin as never, stdout as never, 200)).toBe(reply);
    expect(stdin.unshifted).toEqual(["abc"]);
  });
  test("hands back the start of a reply that is still arriving, for Ink to finish", async () => {
    const { stdin, stdout } = fakeTerminal("a\x1b]11;rgb:1414/15");
    expect(await queryBackground(stdin as never, stdout as never, 30)).toBeNull();
    expect(stdin.unshifted).toEqual(["a\x1b]11;rgb:1414/15"]);
  });
  test("does nothing without a TTY", async () => {
    const { stdin, stdout, written } = fakeTerminal();
    stdin.isTTY = false;
    expect(await queryBackground(stdin as never, stdout as never, 30)).toBeNull();
    expect(written).toEqual([]);
  });
});

describe("a reply that arrives late", () => {
  test("is recognised with and without the leading escape", () => {
    for (const text of ["\x1b]11;rgb:1414/1515/1818\x07", "]11;rgb:1414/1515/1818\x07"])
      expect(isOscReply(text)).toBe(true);
    expect(isOscReply("]")).toBe(false);
    expect(isOscReply("hello")).toBe(false);
  });
  test("reaches Ink's input handlers as one recognisable event", () => {
    for (const end of ["\x07", "\x1b\\"]) {
      const events: string[] = createInputParser().push(
        `\x1b]11;rgb:1414/1515/1818${end}`,
      );
      expect(events).toHaveLength(1);
      expect(isOscReply(events[0]!)).toBe(true);
    }
  });
  test("waits for the rest of a split reply", () => {
    const parser = createInputParser();
    expect(parser.push("\x1b]11;rgb:1414/15")).toEqual([]);
    expect(parser.push("15/1818\x07x")).toEqual(["\x1b]11;rgb:1414/1515/1818\x07", "x"]);
  });
});

test("NO_COLOR leaves every colour unset", () => {
  setMode("light");
  expect(theme.hi).toBe("#0d0e11");
  setMode("dark", true);
  expect(Object.values(theme).every((value) => value === undefined)).toBe(true);
  setMode("dark");
  expect(theme.addbg).toBe("#17321f");
});
