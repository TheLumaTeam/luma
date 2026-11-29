import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import { plain, tick } from "../../testing/keys";
import { DiffBlock } from "./DiffBlock";
import { parseDiff, wrapDiffRow } from "./diff";
import { displayWidth } from "./layout";

afterEach(cleanup);

const simple = "--- a/x\n+++ b/x\n@@ -5,3 +5,3 @@\n a\n-b\n+c\n d\n";

describe("parseDiff", () => {
  test("numbers rows from the hunk header and counts the leading gap", () => {
    const parsed = parseDiff(simple);
    expect(parsed.rows).toEqual([
      { kind: "gap", count: 4 },
      { kind: "ctx", line: 5, text: "a" },
      { kind: "del", line: 6, text: "b" },
      { kind: "add", line: 6, text: "c" },
      { kind: "ctx", line: 7, text: "d" },
    ]);
    expect(parsed).toMatchObject({ added: 1, removed: 1, truncated: false });
  });
  test("counts the lines between two hunks", () => {
    const parsed = parseDiff("@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -10,2 +10,2 @@\n d\n-e\n+f\n");
    expect(parsed.rows.filter((row) => row.kind === "gap")).toEqual([{ kind: "gap", count: 7 }]);
  });
  test("a new file has no gap", () => {
    const parsed = parseDiff("--- a/n\n+++ b/n\n@@ -0,0 +1,2 @@\n+a\n+b\n");
    expect(parsed.rows.map((row) => row.kind)).toEqual(["add", "add"]);
  });
  test("without hunk headers there are no line numbers", () => {
    const parsed = parseDiff("--- a/x\n+++ b/x\n-a\n+b\n… large diff truncated\n");
    expect(parsed.rows.slice(0, 2)).toEqual([
      { kind: "del", line: null, text: "a" },
      { kind: "add", line: null, text: "b" },
    ]);
    expect(parsed.truncated).toBe(true);
    expect(parsed.rows.at(-1)).toEqual({ kind: "note", text: "… large diff truncated" });
  });
  test("a missing newline is a note, not truncation", () => {
    const parsed = parseDiff(`${simple}\\ No newline at end of old file\n`);
    expect(parsed.rows.at(-1)?.kind).toBe("note");
    expect(parsed.truncated).toBe(false);
  });
  test("a changed line that looks like a file header is still a change", () => {
    const parsed = parseDiff("--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n---x\n+++y\n");
    expect(parsed.rows).toEqual([
      { kind: "del", line: 1, text: "--x" },
      { kind: "add", line: 1, text: "++y" },
    ]);
  });
  test("an ellipsis inside a file is not truncation", () => {
    expect(parseDiff("@@ -1,1 +1,2 @@\n … a\n+… b\n").truncated).toBe(false);
  });
  test("each file in a multi-file diff has its own headers", () => {
    const one = "diff --git a/a b/a\nindex 1..2 100644\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-1\n+2\n";
    const parsed = parseDiff(one + one.replaceAll("a/a", "a/z").replaceAll("b/a", "b/z"));
    expect(parsed).toMatchObject({ added: 2, removed: 2 });
    expect(parsed.rows.filter((row) => row.kind === "gap")).toEqual([]);
    expect(parsed.rows.filter((row) => row.kind === "note")).toHaveLength(2);
  });
  test("control characters cannot redraw the terminal", () => {
    const parsed = parseDiff("@@ -1 +1 @@\r\n-\tx\r\n+\u001B[2Kevil\rgood\n");
    const text = parsed.rows.map((row) => ("text" in row ? row.text : "")).join("|");
    expect(text).not.toMatch(/[\u0000-\u001F]/);
    expect(parsed.rows[0]).toMatchObject({ kind: "del", text: "    x" });
  });
});

describe("wrapDiffRow", () => {
  test("every wrapped line is exactly as wide as asked, with wide characters", () => {
    const row = { kind: "add", line: 12, text: "漢".repeat(50) } as const;
    for (const width of [40, 41]) {
      const lines = wrapDiffRow(row, width, false);
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) expect(displayWidth(line)).toBe(width);
      expect(lines.join("").replace(/[^漢]/g, "")).toHaveLength(50);
    }
  });
  test("narrow rows keep the sign and drop the number", () => {
    const [line] = wrapDiffRow({ kind: "del", line: 2215, text: "gone" }, 40, true);
    expect(line!.startsWith("- gone")).toBe(true);
    expect(line).not.toContain("2215");
  });
  test("wide rows show the number and sign", () => {
    expect(wrapDiffRow({ kind: "add", line: 7, text: "new" }, 40, false)[0]!.trimEnd()).toBe("   7 + new");
  });
  test("gaps say how many lines are unchanged", () => {
    expect(wrapDiffRow({ kind: "gap", count: 120 }, 40, false)[0]!.trimEnd()).toBe("⋯ 120 unchanged lines");
    expect(wrapDiffRow({ kind: "gap", count: 1 }, 40, false)[0]!.trimEnd()).toBe("⋯ 1 unchanged line");
  });
});

describe("DiffBlock", () => {
  test("hides the file and hunk headers", async () => {
    const view = render(<DiffBlock diff={simple} columns={80} />);
    await tick();
    const shown = plain(view.lastFrame());
    expect(shown).toContain("6 - b");
    expect(shown).not.toContain("@@");
    expect(shown).not.toContain("+++");
  });
  test("shows text with no diff lines as it is", async () => {
    const view = render(<DiffBlock diff={"On branch main\n    indented\nnothing to commit"} columns={80} />);
    await tick();
    expect(plain(view.lastFrame())).toContain("nothing to commit");
    expect(plain(view.lastFrame())).toContain("On branch main");
    expect(plain(view.lastFrame()).split("\n")[1]).toBe("    indented");
  });
});
