import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import type { ReactElement } from "react";

import type { AgentRecord } from "../../protocol";
import { KEY, click, hover, locate, plain, tick } from "../../testing/keys";
import { DeletePrompt, TeammateList } from "./TeammateList";
import { TeammateSettings } from "./TeammateSettings";
import { TeammateChat } from "./TeammateChat";

afterEach(cleanup);

const agent = (id: string, name: string, status = "idle", extra: Partial<AgentRecord> = {}): AgentRecord =>
  ({
    id, name, status, kind: "teammates", description: `${name} works on the core`,
    configuration: { system_prompt: "Careful, explains trade-offs", workspace: "/work/luma", skills: ["rust-review", "testing"], mascot: "auto", use_global_context: true, network_access: false },
    ...extra,
  }) as AgentRecord;

async function mount(element: ReactElement) {
  const view = render(element);
  await tick();
  return {
    ...view,
    text: () => plain(view.lastFrame()),
    send: async (...keys: string[]) => {
      for (const key of keys) {
        view.stdin.write(key);
        await tick();
      }
    },
    clickOn: async (label: string) => {
      const at = locate(view.lastFrame(), label);
      view.stdin.write(click(at.x, at.y));
      await tick();
    },
  };
}

describe("TeammateList", () => {
  const open = async (agents = [agent("a", "Ada", "active"), agent("g", "Grace", "paused")], index = 0) => {
    const done: string[] = [];
    const view = await mount(
      <TeammateList agents={agents} index={index} active onIndexChange={(i) => done.push(`select ${i}`)} onNew={() => done.push("new")} onAction={(a) => done.push(a)} />,
    );
    return { view, done };
  };

  test("is one column, with the selected Teammate's details below", async () => {
    const { view } = await open();
    expect(view.text()).toContain("❯ Ada");
    expect(view.text()).toContain("+ New teammate");
    for (const detail of ["Ada works on the core", "Skills: rust-review, testing", "Workspace: /work/luma"])
      expect(locate(view.lastFrame(), detail).y).toBeGreaterThan(locate(view.lastFrame(), "+ New teammate").y);
    expect(view.text()).not.toMatch(/[│╭╮╰╯]|\[ /);
    expect(view.text()).toContain("chat c   settings e   pause p   delete d");
  });

  test("action words work by click, and a paused Teammate can resume", async () => {
    const { view, done } = await open(undefined, 1);
    expect(view.text()).toContain("resume p");
    await view.clickOn("chat c");
    await view.clickOn("delete d");
    expect(done).toEqual(["chat", "delete"]);
  });

  test("rows select by click; only the new row starts something", async () => {
    const { view, done } = await open();
    await view.clickOn("Grace");
    await view.clickOn("+ New teammate");
    expect(done).toEqual(["select 1", "select 2", "new"]);
  });

  test("moving the mouse to an action keeps the same Teammate chosen", async () => {
    const { view, done } = await open();
    const at = locate(view.lastFrame(), "Grace");
    await view.send(hover(at.x, at.y));
    expect(done).toEqual([]);
  });

  test("the global Teammate cannot be deleted", async () => {
    const { view } = await open([agent("agent_global", "Global")]);
    expect(view.text()).toContain("chat c");
    expect(view.text()).not.toContain("delete");
  });

  test("with none, it says how to create one", async () => {
    const { view, done } = await open([]);
    expect(view.text()).toContain("No teammates yet.");
    expect(view.text()).toContain("luma teammates create");
    await view.send(KEY.enter);
    expect(done).toEqual(["new"]);
  });
});

describe("DeletePrompt", () => {
  const open = async () => {
    const done: string[] = [];
    const view = await mount(<DeletePrompt name="Linus" active onDelete={() => done.push("delete")} onKeep={() => done.push("keep")} />);
    return { view, done };
  };
  test("starts on keeping, so Enter keeps", async () => {
    const { view, done } = await open();
    expect(view.text()).toContain("❯ 1. No, keep Linus");
    expect(view.text()).toContain("2. Yes, delete");
    expect(view.text()).toContain("can't be undone");
    await view.send(KEY.enter);
    expect(done).toEqual(["keep"]);
  });
  test("a and d are not shortcuts here", async () => {
    const { view, done } = await open();
    await view.send("a", "d", "A", "D");
    expect(done).toEqual([]);
  });
  test("y, 2, a click or choosing the second row deletes", async () => {
    for (const keys of [["y"], ["2"], [KEY.down, KEY.enter]]) {
      const { view, done } = await open();
      await view.send(...keys);
      expect([keys, done]).toEqual([keys, ["delete"]]);
      cleanup();
    }
    const { view, done } = await open();
    await view.clickOn("2. Yes, delete");
    await view.send("n", "1", KEY.escape);
    expect(done).toEqual(["delete", "keep", "keep", "keep"]);
  });
});

describe("TeammateSettings", () => {
  const props = { agent: agent("a", "Ada"), index: 0, active: true, editValue: "", editing: null, onIndexChange: () => {}, onSave: () => {}, onCancel: () => {} };
  test("lists every setting with its value and key, and clicking chooses one", async () => {
    const chosen: string[] = [];
    const view = await mount(<TeammateSettings {...props} onChoose={(id) => chosen.push(id)} />);
    expect(view.text()).toMatch(/1\s+Personality\s+Careful, explains trade-offs/);
    expect(view.text()).toMatch(/2\s+Workspace\s+\/work\/luma/);
    expect(view.text()).toMatch(/3\s+Skills\s+rust-review, testing/);
    expect(view.text()).toMatch(/4\s+Mascot\s+auto/);
    expect(view.text()).toMatch(/5\s+Internet access and web search\s+off/);
    expect(view.text()).toMatch(/g\s+Global skills, memory and connectors\s+on/);
    await view.clickOn("Internet access");
    await view.clickOn("Global skills");
    expect(chosen).toEqual(["network", "global"]);
  });
  test("editing shows the value with clickable save and cancel", async () => {
    const done: string[] = [];
    const view = await mount(<TeammateSettings {...props} editing="skills" editValue="a, b" onChoose={() => {}} onSave={() => done.push("save")} onCancel={() => done.push("cancel")} />);
    expect(view.text()).toContain("a, b█");
    await view.clickOn("save enter");
    await view.clickOn("cancel esc");
    expect(done).toEqual(["save", "cancel"]);
  });
});

describe("TeammateChat", () => {
  const props = {
    name: "Ada", lines: [], loading: false, older: false, taskId: null, taskStatus: null, input: "", cursor: 0,
    question: null, active: true, questionIndex: 0, onHighlight: () => {}, onChoose: () => {}, onCancelTask: () => {}, onApproveTask: () => {}, expanded: {}, onToggle: () => {},
  };
  test("looks like the main chat: no names, markers or buttons", async () => {
    const view = await mount(
      <TeammateChat {...props} lines={[
        { id: "1", role: "user", content: "How far along is it?" },
        { id: "2", role: "assistant", content: "The change is written." },
        { id: "3", role: "tool", content: "", tool: { name: "read_file", input: "src/runtime.rs", running: false, failed: false, durationMs: 3, startedAt: null, diff: null } },
      ]} />,
    );
    expect(view.text()).toContain("How far along is it?");
    expect(view.text()).toContain("Read src/runtime.rs");
    expect(view.text()).toContain("█ Message Ada");
    expect(view.text()).not.toMatch(/[›↳▌▏]|\[ |Send/);
    // No line names the speaker.
    expect(view.text().split("\n").map((line) => line.trim())).not.toContain("Ada");
  });
  test("a task waiting for approval can be approved in its own chat", async () => {
    let approved = 0;
    const view = await mount(<TeammateChat {...props} taskId="abcdef123456" taskStatus="waiting_for_approval" onApproveTask={() => approved++} />);
    expect(view.text()).toContain("approve task a");
    await view.clickOn("approve task");
    expect(approved).toBe(1);
    expect(view.text()).not.toContain("/approvals");
  });
  test("a running task can be cancelled by click, and says its id", async () => {
    let cancelled = 0;
    const view = await mount(<TeammateChat {...props} taskId="abcdef123456" taskStatus="running" onCancelTask={() => cancelled++} />);
    expect(view.text()).toContain("abcdef12");
    expect(view.text()).toContain("Ada is working");
    await view.clickOn("cancel task");
    expect(cancelled).toBe(1);
  });
});
