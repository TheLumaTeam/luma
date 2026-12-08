import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import type { Message, ToolInfo } from "../state";
import { click, locate, plain, tick } from "../testing/keys";
import { ToolRun } from "./ToolRun";

afterEach(cleanup);

const tool = (id: string, name: string, input: string, extra: Partial<ToolInfo> = {}): Message => ({
  id,
  role: "tool",
  content: "",
  timestamp: 0,
  tool: { name, input, running: false, failed: false, durationMs: 5, startedAt: null, diff: null, ...extra },
});

const three = [
  tool("a", "read_file", "src/a.rs"),
  tool("b", "read_file", "src/b.rs"),
  tool("c", "search_files", '{"pattern":"budget_paused"}'),
];

describe("ToolRun", () => {
  test("a finished run of several collapses to one summary", async () => {
    const view = render(<ToolRun tools={three} expanded={false} onToggle={() => {}} />);
    await tick();
    const shown = plain(view.lastFrame());
    expect(shown).toContain("▸ Read 2 files, ran 1 search   ctrl+o");
    expect(shown).not.toContain("src/a.rs");
  });
  test("expanded, it lists each call with no blank lines between", async () => {
    const view = render(<ToolRun tools={three} expanded onToggle={() => {}} />);
    await tick();
    const lines = plain(view.lastFrame()).trim().split("\n");
    expect(lines.slice(1).map((line) => line.trim())).toEqual([
      "Read src/a.rs",
      "Read src/b.rs",
      'Searched for "budget_paused"',
    ]);
  });
  test("a run still in progress shows each line", async () => {
    const view = render(<ToolRun tools={three} live expanded={false} onToggle={() => {}} />);
    await tick();
    expect(plain(view.lastFrame())).toContain("Read src/a.rs");
    expect(plain(view.lastFrame())).not.toContain("ctrl+o");
  });
  test("the running call counts its seconds", async () => {
    const running = tool("r", "read_file", "src/gateway.rs", { running: true, durationMs: null, startedAt: Date.now() - 4_200 });
    const view = render(<ToolRun tools={[three[0]!, running]} expanded={false} onToggle={() => {}} />);
    await tick();
    expect(plain(view.lastFrame())).toContain("Reading src/gateway.rs   4s");
    expect(plain(view.lastFrame())).toContain("Read src/a.rs");
  });
  test("one finished call is shown as itself", async () => {
    const view = render(<ToolRun tools={[three[0]!]} expanded={false} onToggle={() => {}} />);
    await tick();
    expect(plain(view.lastFrame()).trim()).toBe("Read src/a.rs");
  });
  test("an expanded edit shows its diff", async () => {
    const edit = tool("e", "patch_file", "a.rs", { diff: "@@ -1,1 +1,1 @@\n-old\n+new\n" });
    const view = render(<ToolRun tools={[edit]} expanded onToggle={() => {}} />);
    await tick();
    expect(plain(view.lastFrame())).toContain("1 + new");
  });
  test("clicking the summary toggles it, unless inactive", async () => {
    let toggled = 0;
    const view = render(<ToolRun tools={three} expanded={false} onToggle={() => toggled++} />);
    await tick();
    const at = locate(view.lastFrame(), "Read 2 files");
    view.stdin.write(click(at.x, at.y));
    await tick();
    expect(toggled).toBe(1);
    view.rerender(<ToolRun tools={three} expanded={false} active={false} onToggle={() => toggled++} />);
    await tick();
    view.stdin.write(click(at.x, at.y));
    await tick();
    expect(toggled).toBe(1);
  });
});
