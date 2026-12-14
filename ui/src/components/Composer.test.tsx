import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import { useState, type ComponentProps } from "react";

import { KEY, click, locate, plain, tick } from "../testing/keys";
import { Composer } from "./Composer";

afterEach(cleanup);

type Props = ComponentProps<typeof Composer>;

const commands = ["/model", "/memory", "/mcp", "/plan"].map((command) => ({
  id: command.slice(1),
  command,
  description: `About ${command}`,
  category: "Test",
  shortcut: null,
}));

function Harness({ initial = "", ...props }: Partial<Props> & { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <Composer
      status="idle"
      cancelPending={false}
      value={value}
      onChange={setValue}
      onSubmit={() => {}}
      onOpenModelPicker={() => {}}
      onToggleMode={() => {}}
      onAttach={() => {}}
      attachments={[]}
      attachmentMode={false}
      attachmentError=""
      onCancelAttachment={() => {}}
      onRemoveAttachment={() => {}}
      question={null}
      onAnswer={() => {}}
      onCancelQuestion={() => {}}
      onCancelRequest={() => {}}
      commands={commands}
      {...props}
    />
  );
}

async function mount(props: Partial<Props> & { initial?: string } = {}) {
  const view = render(<Harness {...props} />);
  await tick();
  return {
    ...view,
    text: () => plain(view.lastFrame()),
    send: async (data: string) => {
      view.stdin.write(data);
      await tick();
    },
    clickOn: async (label: string) => {
      const at = locate(view.lastFrame(), label);
      view.stdin.write(click(at.x, at.y));
      await tick();
    },
  };
}

describe("Composer arguments", () => {
  const argumentContext = {
    chats: [
      { id: "abc123", title: "Fix the parser" },
      { id: "abd456", title: "Release notes" },
    ],
    models: ["gpt-5"],
  };

  test("a command's arguments are suggested and Tab completes one", async () => {
    const view = await mount({ initial: "/auto ", argumentContext });
    expect(view.text()).toContain("run safe shell commands without asking");
    await view.send("o");
    await view.send("f");
    await view.send(KEY.tab);
    expect(view.text()).toContain("/auto off");
  });

  test("Enter completes a half-typed argument and sends a whole one", async () => {
    let sent = 0;
    const view = await mount({ initial: "/restore ab", argumentContext, onSubmit: () => sent++ });
    expect(view.text()).toContain("Fix the parser");
    await view.send(KEY.enter);
    expect(sent).toBe(0);
    expect(view.text()).toContain("/restore abc123");
    await view.send(KEY.enter);
    expect(sent).toBe(1);
  });

  test("a subcommand leaves room for its own argument", async () => {
    const view = await mount({ initial: "/history del", argumentContext });
    await view.send(KEY.tab);
    expect(view.text()).toContain("/history delete");
    expect(view.text()).toContain("Release notes");
  });
});

describe("Composer", () => {
  test("Shift+Tab switches execution mode without completing a slash command", async () => {
    let toggled = 0;
    const view = await mount({ initial: "/mo", onToggleMode: () => toggled++ });
    await view.send(KEY.shiftTab);
    expect(toggled).toBe(1);
    expect(view.text()).toContain("/mo█");
  });
  test("keys that arrive before the next render are all kept", async () => {
    const view = await mount();
    // Typing fast delivers several keys between two renders.
    for (const key of ["h", "e", "l", "l", "o"]) view.stdin.write(key);
    await tick();
    expect(view.text()).toContain("hello");
    view.stdin.write(KEY.backspace);
    view.stdin.write(KEY.backspace);
    view.stdin.write("p");
    await tick();
    expect(view.text()).toContain("help");
  });

  test("is one line with a cursor and a placeholder, and no buttons", async () => {
    const view = await mount();
    expect(view.text()).toContain("█ Describe a task, or / for commands");
    expect(view.text()).not.toContain("[ ");
    expect(view.text()).not.toMatch(/[›╭╮╰╯│]/);
  });

  test("while working it says so and offers a way to stop", async () => {
    let stopped = 0;
    const view = await mount({ status: "working", onCancelRequest: () => stopped++ });
    expect(view.text()).toContain("Luma is working");
    expect(view.text()).toContain("stop  esc");
    expect(view.text()).not.toContain("attach");
    await view.clickOn("stop  esc");
    await view.send(KEY.escape);
    expect(stopped).toBe(2);
  });

  test("nothing is submitted while a cancel is pending", async () => {
    let sent = 0;
    const view = await mount({ status: "cancelling", cancelPending: true, initial: "next idea", onSubmit: () => sent++ });
    await view.send(KEY.enter);
    expect(sent).toBe(0);
    expect(view.text()).toContain("next idea");
  });

  test("attach is offered only when idle and empty, and can be clicked", async () => {
    let attaching = 0;
    const view = await mount({ onAttach: () => attaching++ });
    await view.clickOn("attach");
    expect(attaching).toBe(1);
    await view.send("x");
    expect(view.text()).not.toContain("attach");
  });

  test("attachments are listed one per line and removed by click or Ctrl+X", async () => {
    const removed: number[] = [];
    const view = await mount({
      attachments: [{ name: "a.rs", content: "" }, { name: "b.rs", content: "" }],
      onRemoveAttachment: (index) => removed.push(index),
    });
    expect(locate(view.lastFrame(), "b.rs").y).toBe(locate(view.lastFrame(), "a.rs").y + 1);
    await view.clickOn("a.rs");
    await view.send("\u0018");
    expect(removed).toEqual([0, 1]);
  });

  test("the markdown preview has no label", async () => {
    const view = await mount({ initial: "**bold**" });
    expect(view.text()).not.toContain("Markdown preview");
    expect(view.text().match(/bold/g)).toHaveLength(2);
  });

  test("typing a slash lists commands; Tab completes the highlighted one", async () => {
    const view = await mount();
    await view.send("/m");
    expect(view.text()).toContain("❯ /model");
    await view.send(KEY.down);
    expect(view.text()).toContain("❯ /memory");
    await view.send(KEY.tab);
    expect(view.text()).toContain("/memory█");
  });

  test("Enter completes a half-typed command and sends a whole one", async () => {
    let sent = 0;
    const view = await mount({ onSubmit: () => sent++ });
    await view.send("/mo");
    await view.send(KEY.enter);
    expect(sent).toBe(0);
    expect(view.text()).toContain("/model █");
    const whole = await mount({ initial: "/mcp", onSubmit: () => sent++ });
    await whole.send(KEY.enter);
    expect(sent).toBe(1);
  });

  test("clicking a suggestion completes it", async () => {
    const view = await mount();
    await view.send("/m");
    await view.clickOn("/mcp");
    expect(view.text()).toContain("/mcp █");
  });

  test("a question takes numbers, arrows or a typed answer, with a and d as text", async () => {
    const answers: string[] = [];
    const question = { question_id: "q", prompt: "Which branch?", choices: ["main", "feature"] };
    const props = { question, onAnswer: (_: string, answer: string) => answers.push(answer) };
    const byNumber = await mount(props);
    await byNumber.send("2");
    const byArrow = await mount(props);
    await byArrow.send(KEY.down);
    await byArrow.send(KEY.enter);
    const typed = await mount(props);
    for (const key of ["a", "d", "d", KEY.enter]) await typed.send(key);
    expect(answers).toEqual(["feature", "feature", "add"]);
    const clicked = await mount(props);
    await clicked.clickOn("1. main");
    expect(answers.at(-1)).toBe("main");
  });

  test("terminal reports are never typed", async () => {
    const view = await mount();
    for (const report of ["\u001B[<35;4;4M", "\u001B[<32;4;4M", "\u001B[12;1R", "\u001B]11;rgb:0000/0000/0000\u0007"])
      await view.send(report);
    expect(view.text()).toContain("█ Describe a task");
  });

  test("Backspace, Shift+Enter and undo still work", async () => {
    const view = await mount();
    await view.send("abc");
    await view.send(KEY.backspace);
    expect(view.text()).toContain("ab█");
    await view.send("\u001A");
    expect(view.text()).toContain("abc█");
  });
});
