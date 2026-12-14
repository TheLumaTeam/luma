import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import { useState } from "react";

import { KEY, click, locate, plain, tick } from "../testing/keys";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { ExitPrompt } from "./ExitPrompt";
import { QuestionPrompt } from "./QuestionPrompt";

afterEach(cleanup);

const command = { name: "run_command", input: "run_command → cargo test" };
const edit = { name: "patch_file", input: '{"path":"a.rs"}' };

async function mount(confirmation = command, options: { truncated?: boolean; autoMode?: boolean } = {}) {
  const done: string[] = [];
  const view = render(
    <ApprovalPrompt
      confirmation={confirmation}
      truncated={options.truncated ?? false}
      autoMode={options.autoMode ?? false}
      active
      onApprove={() => done.push("approve")}
      onApproveAndAuto={() => done.push("auto")}
      onDeny={() => done.push("deny")}
      onCancel={() => done.push("cancel")}
    />,
  );
  await tick();
  const send = async (data: string) => {
    view.stdin.write(data);
    await tick();
  };
  return { ...view, done, send, text: () => plain(view.lastFrame()), ready: () => tick(320) };
}

describe("ApprovalPrompt", () => {
  test("shows the command and the choices, starting on Yes", async () => {
    const view = await mount();
    expect(view.text()).toContain("cargo test");
    expect(view.text()).not.toContain("run_command →");
    expect(view.text()).toContain("Run this command?");
    expect(view.text()).toContain("❯ 1. Yes");
    expect(view.text()).toContain("2. Yes, and turn on auto mode");
    expect(view.text()).toContain("Auto mode runs commands it judges safe and still asks about the rest.");
  });

  test("never suggests auto mode for a file edit", async () => {
    const view = await mount(edit);
    expect(view.text()).toContain("Apply this edit to a.rs?");
    expect(view.text().toLowerCase()).not.toContain("auto");
  });

  test("keys and clicks in the first 300 ms do nothing", async () => {
    const view = await mount();
    for (const key of [KEY.enter, "a", "d", "1", KEY.down, KEY.escape]) await view.send(key);
    const yes = locate(view.lastFrame(), "1. Yes");
    await view.send(click(yes.x, yes.y));
    expect(view.done).toEqual([]);
    await view.ready();
    expect(view.text()).toContain("❯ 1. Yes");
    await view.send(KEY.enter);
    expect(view.done).toEqual(["approve"]);
  });

  test("each way of choosing works afterwards", async () => {
    for (const [keys, expected] of [
      [["a"], "approve"], [["d"], "deny"], [["n"], "deny"], [[KEY.escape], "deny"],
      [["2"], "auto"], [["3"], "deny"], [[KEY.down, KEY.enter], "auto"], [["\u0003"], "cancel"],
    ] as const) {
      const view = await mount();
      await view.ready();
      for (const key of keys) await view.send(key);
      expect([keys, view.done]).toEqual([keys, [expected]]);
      cleanup();
    }
  });

  test("a choice can be clicked", async () => {
    const view = await mount();
    await view.ready();
    const no = locate(view.lastFrame(), "3. No");
    await view.send(click(no.x, no.y));
    expect(view.done).toEqual(["deny"]);
  });

  test("a truncated change warns, and Enter denies it", async () => {
    const view = await mount(edit, { truncated: true });
    expect(view.text()).toContain("Part of this change is not shown.");
    expect(view.text()).toContain("❯ 2. No");
    await view.ready();
    await view.send(KEY.enter);
    expect(view.done).toEqual(["deny"]);
  });

  test("control characters cannot hide part of a command", async () => {
    const view = await mount({ name: "run_command", input: "run_command → rm -rf x\recho safe\u001B[8m‮" });
    expect(view.text()).toContain("rm -rf x");
    expect(view.text()).toContain("echo safe");
    expect(view.text()).toContain("[8m");
  });

  test("a long command is shown whole", async () => {
    const view = await mount({ name: "run_command", input: `run_command → ${"word ".repeat(80)}END` });
    expect(view.text()).toContain("END");
  });
});

test("a half-typed message survives an approval that takes keys and is answered", async () => {
  const { Composer } = await import("./Composer");
  let show!: (pending: boolean) => void;
  function Screen() {
    const [draft, setDraft] = useState("half typed");
    const [pending, setPending] = useState(false);
    show = setPending;
    return pending ? (
      <ApprovalPrompt confirmation={edit} truncated={false} autoMode={false} active
        onApprove={() => setPending(false)} onApproveAndAuto={() => {}} onDeny={() => setPending(false)} onCancel={() => {}} />
    ) : (
      <Composer status="idle" cancelPending={false} value={draft} onChange={setDraft} onSubmit={() => {}} onOpenModelPicker={() => {}} onToggleMode={() => {}}
        onAttach={() => {}} attachments={[]} attachmentMode={false} attachmentError="" onCancelAttachment={() => {}} onRemoveAttachment={() => {}}
        question={null} onAnswer={() => {}} onCancelQuestion={() => {}} onCancelRequest={() => {}} commands={[]} />
    );
  }
  const view = render(<Screen />);
  await tick();
  show(true);
  await tick();
  for (const key of ["x", "a", KEY.backspace, "\u001A"]) {
    view.stdin.write(key);
    await tick();
  }
  expect(plain(view.lastFrame())).toContain("Apply this edit to a.rs?");
  await tick(320);
  view.stdin.write(KEY.escape);
  await tick(60);
  expect(plain(view.lastFrame())).toContain("half typed█");
});

describe("ExitPrompt", () => {
  const open = async () => {
    const done: string[] = [];
    const view = render(<ExitPrompt title="Exit Luma?" onExit={() => done.push("exit")} onStay={() => done.push("stay")} />);
    await tick();
    return { view, done };
  };
  test("starts on Yes, exit", async () => {
    const { view } = await open();
    expect(plain(view.lastFrame())).toContain("❯ Yes, exit");
    expect(plain(view.lastFrame())).toContain("  Keep working");
  });
  test("Enter, Y, N, Escape and the highlighted row all work", async () => {
    for (const [keys, expected] of [
      [[KEY.enter], "exit"], [["y"], "exit"], [["n"], "stay"], [[KEY.escape], "stay"], [[KEY.down, KEY.enter], "stay"], [["\u0003"], "stay"],
    ] as const) {
      const { view, done } = await open();
      for (const key of keys) {
        view.stdin.write(key);
        await tick();
      }
      expect([keys, done]).toEqual([keys, [expected]]);
      cleanup();
    }
  });
});

test("a question lists numbered choices and shows a long one in full", async () => {
  const long = `Use the ${"very ".repeat(30)}long branch END`;
  const chosen: number[] = [];
  const view = render(
    <QuestionPrompt prompt="Which branch?" choices={["main", long]} active={1} typing={false} onHighlight={() => {}} onChoose={(i) => chosen.push(i)} />,
  );
  await tick();
  const shown = plain(view.lastFrame());
  expect(shown).toContain("1. main");
  expect(shown.replace(/\s+/g, " ")).toContain("long branch END");
  const at = locate(view.lastFrame(), "1. main");
  view.stdin.write(click(at.x, at.y));
  await tick();
  expect(chosen).toEqual([0]);
});
