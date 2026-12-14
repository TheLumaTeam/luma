import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import type { Message as MessageType } from "../state";
import { KEY, hover, locate, plain, tick, wheel } from "../testing/keys";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { Message } from "./Message";
import { fillsScreen } from "./Viewport";

afterEach(cleanup);

describe("full screen", () => {
  const idle = { fullScreen: true, confirmation: null, question: null, overlayOpen: false };
  test("fills the screen only when nothing could be squeezed out of sight", () => {
    expect(fillsScreen(idle)).toBe(true);
    // A tall panel, such as an approval's arguments, would lose rows.
    expect(fillsScreen({ ...idle, overlayOpen: true } as typeof idle)).toBe(true);
    expect(fillsScreen({ ...idle, confirmation: { name: "patch_file", input: "{}" } })).toBe(false);
    expect(fillsScreen({ ...idle, question: { question_id: "q", prompt: "?", choices: [] } })).toBe(false);
    expect(fillsScreen({ ...idle, fullScreen: false })).toBe(false);
  });
});

const preview = (lines: number): MessageType => ({
  id: "p",
  role: "preview",
  content: `big.txt\n@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, i) => `+row ${i + 1}.`).join("\n")}\n`,
  timestamp: 0,
});

describe("reviewing a change taller than the screen", () => {
  const open = async (lines: number) => {
    const view = render(<Message message={preview(lines)} reviewing />);
    await tick();
    const send = async (data: string) => {
      view.stdin.write(data);
      await tick();
    };
    return { ...view, send, text: () => plain(view.lastFrame()) };
  };
  test("shows a page that fits and says there is more", async () => {
    const view = await open(60);
    expect(view.text()).toContain("row 1.");
    expect(view.text()).not.toContain("row 30.");
    expect(view.text()).toMatch(/Lines 1–\d+ of 60 {3}wheel or pgup\/pgdn/);
    // The page and the approval prompt must fit a 24-row screen together.
    expect(view.text().split("\n").length).toBeLessThanOrEqual(14);
  });
  test("PageDown and the wheel reach the end, and back", async () => {
    const view = await open(60);
    for (let i = 0; i < 12; i++) await view.send("\u001B[6~");
    expect(view.text()).toContain("row 60.");
    for (let i = 0; i < 30; i++) await view.send(wheel(1, 1, "up"));
    expect(view.text()).toContain("row 1.");
    await view.send(wheel(1, 1, "down"));
    expect(view.text()).not.toContain("row 1.\n");
  });
  test("a change that fits is shown whole, with no paging", async () => {
    const view = await open(5);
    expect(view.text()).toContain("row 5.");
    expect(view.text()).not.toContain("pgup");
  });
});

test("the mouse cannot move a truncated change off No", async () => {
  const done: string[] = [];
  const view = render(
    <ApprovalPrompt confirmation={{ name: "patch_file", input: '{"path":"a"}' }} truncated autoMode={false} active
      onApprove={() => done.push("approve")} onApproveAndAuto={() => {}} onDeny={() => done.push("deny")} onCancel={() => {}} />,
  );
  await tick(330);
  const yes = locate(view.lastFrame(), "1. Yes");
  view.stdin.write(hover(yes.x, yes.y));
  await tick();
  view.stdin.write(KEY.enter);
  await tick();
  expect(done).toEqual(["deny"]);
});
