import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import { click, locate, plain, tick } from "../testing/keys";
import { Opening } from "./Opening";
import { lastChat, openingLines, sessionUsageLines } from "./openingLines";

afterEach(cleanup);

const full = {
  path: "~/projs/luma",
  branch: "feat/usage-tracking",
  changedCount: 1,
  last: { id: "c1", title: "Set Teammate budgets in Desktop" },
};

describe("openingLines", () => {
  test("says where you are, what is uncommitted and what you did last", () => {
    expect(openingLines(full)).toEqual([
      "~/projs/luma",
      "On feat/usage-tracking with 1 uncommitted file.",
      "Last time: Set Teammate budgets in Desktop",
    ]);
  });
  test("counts files in plain words", () => {
    expect(openingLines({ ...full, changedCount: 3 })[1]).toBe("On feat/usage-tracking with 3 uncommitted files.");
    expect(openingLines({ ...full, changedCount: 0 })[1]).toBe("On feat/usage-tracking with no uncommitted files.");
    expect(openingLines({ ...full, changedCount: undefined })[1]).toBe("On feat/usage-tracking.");
  });
  test("leaves out what it does not know", () => {
    expect(openingLines({ path: "/tmp/x", last: full.last })).toEqual(["/tmp/x", "Last time: Set Teammate budgets in Desktop"]);
    expect(openingLines({ path: "/tmp/x" })).toEqual(["/tmp/x"]);
  });
});

test("last time is the newest other chat in this workspace", () => {
  const chat = (id: string, updated_at: number, extra = {}) => ({
    id, updated_at, created_at: 0, workspace: "/w", title: id, messages: 2, summary: null, ...extra,
  });
  const chats = [
    chat("active", 50),
    chat("elsewhere", 40, { workspace: "/other" }),
    chat("empty", 30, { messages: 0 }),
    chat("older", 10),
    chat("newer", 20),
  ];
  expect(lastChat(chats, "/w", "active")).toEqual({ id: "newer", title: "newer" });
  expect(lastChat([chats[0]!], "/w", "active")).toBeUndefined();
});

test("reopen can be clicked", async () => {
  const opened: string[] = [];
  const view = render(<Opening {...full} active onReopen={(id) => opened.push(id)} />);
  await tick();
  expect(plain(view.lastFrame())).toContain("Last time: Set Teammate budgets in Desktop   reopen");
  const at = locate(view.lastFrame(), "reopen");
  view.stdin.write(click(at.x, at.y));
  await tick();
  expect(opened).toEqual(["c1"]);
});

test("the status panel can report the session's tokens and cost", () => {
  const usage = { prompt_tokens: 10_000, completion_tokens: 2_345, total_tokens: 12_345, cost_usd_micros: 12_300 };
  expect(sessionUsageLines(usage)).toEqual(["Session tokens: 12,345 (10,000 prompt, 2,345 completion)", "Session cost: $0.0123"]);
  expect(sessionUsageLines({ ...usage, unpriced_calls: 2 })[1]).toBe("Session cost: at least $0.0123 (2 calls without a price)");
  expect(sessionUsageLines({ ...usage, cost_usd_micros: 0, unpriced_calls: 1 })[1]).toBe("Session cost: unknown (1 call without a price)");
});
