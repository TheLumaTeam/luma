import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import type { ReactElement } from "react";

import type { ChatSummary, SupportedModel, SupportedProvider } from "../protocol";
import { KEY, click, locate, plain, tick } from "../testing/keys";
import { CommandPalette } from "./CommandPalette";
import { ConversationSearch } from "./ConversationSearch";
import { ModelPicker } from "./ModelPicker";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { relativeTime } from "./relativeTime";

afterEach(cleanup);

async function mount(element: ReactElement) {
  const view = render(element);
  await tick();
  return {
    ...view,
    text: () => plain(view.lastFrame()),
    type: async (...keys: string[]) => {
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

const noChrome = (shown: string) => {
  for (const title of ["Command palette", "Choose a ", "Saved sessions", "Search conversation", "Custom provider\n", "[ × close ]"])
    expect(shown).not.toContain(title);
  expect(shown).not.toMatch(/[╭╮╰╯│]/);
};

const commands = ["/model", "/sessions", "/git"].map((command) => ({
  id: command.slice(1), command, description: `About ${command.slice(1)}`, category: "Test", shortcut: null,
}));

describe("command list", () => {
  const open = async () => {
    const chosen: string[] = [];
    let closed = 0;
    const view = await mount(<CommandPalette commands={commands} onSelect={(c) => chosen.push(c)} onClose={() => closed++} />);
    return { view, chosen, closed: () => closed };
  };
  test("has a search line, a list and hints, with no title", async () => {
    const { view } = await open();
    noChrome(view.text());
    expect(view.text()).toContain("█ Search commands");
    expect(view.text()).toContain("❯ /model");
    expect(view.text()).toContain("esc close");
  });
  test("filters as you type and Enter runs the highlighted command", async () => {
    const { view, chosen } = await open();
    await view.type("g", "i");
    expect(view.text()).not.toContain("/sessions");
    await view.type(KEY.enter);
    expect(chosen).toEqual(["/git"]);
  });
  test("says when nothing matches, and Enter does nothing", async () => {
    const { view, chosen } = await open();
    await view.type("zzz", KEY.enter);
    expect(view.text()).toContain("No command matches.");
    expect(chosen).toEqual([]);
  });
  test("closes with Escape or a click, and rows can be clicked", async () => {
    const { view, chosen, closed } = await open();
    await view.clickOn("esc close");
    await view.type(KEY.escape);
    await view.clickOn("/sessions");
    expect(closed()).toBe(2);
    expect(chosen).toEqual(["/sessions"]);
  });
});

const chat = (id: string, title: string, workspace = "/work/luma", extra: Partial<ChatSummary> = {}): ChatSummary => ({
  id, title, workspace, created_at: 0, updated_at: Math.floor(Date.now() / 1000) - 7_300, messages: 3, summary: null, ...extra,
});

describe("sessions and workspaces", () => {
  const open = async (mode: "sessions" | "workspaces", dashboard: string | null = null) => {
    const done: unknown[] = [];
    const view = await mount(
      <WorkspaceSwitcher
        mode={mode}
        chats={[chat("a", "Fix paused budgets", "/work/luma", { summary: "Requeued tasks" }), chat("b", "Price calls", "/work/other")]}
        activeChatId="a"
        activeWorkspace="/work/luma"
        gitBranch="main"
        changedFiles={2}
        dashboardOutput={dashboard}
        onRestore={(id) => done.push(["restore", id])}
        onSwitchWorkspace={(path, id) => done.push(["switch", path, id])}
        onClose={() => done.push("close")}
      />,
    );
    return { view, done };
  };
  test("lists sessions with their age and the highlighted one's details", async () => {
    const { view, done } = await open("sessions");
    noChrome(view.text());
    expect(view.text()).toContain("█ Search sessions");
    expect(view.text()).toMatch(/Fix paused budgets\s+current/);
    expect(view.text()).toMatch(/Price calls\s+2h ago/);
    expect(view.text()).toContain("Requeued tasks");
    await view.type(KEY.down, KEY.enter);
    expect(done).toEqual([["restore", "b"], "close"]);
  });
  test("a filter with no match says so and Enter does nothing", async () => {
    const { view, done } = await open("sessions");
    await view.type("zzz", KEY.enter);
    expect(view.text()).toContain("No session matches.");
    expect(done).toEqual([]);
  });
  test("workspaces keep the dashboard below the list", async () => {
    const { view, done } = await open("workspaces", JSON.stringify({ recent_tasks: [{ id: "t", title: "Audit", status: "running" }], active_teammates: [] }));
    noChrome(view.text());
    expect(view.text()).toContain("Recent tasks: 1");
    expect(view.text()).toContain("Audit");
    expect(locate(view.lastFrame(), "Recent tasks").y).toBeGreaterThan(locate(view.lastFrame(), "other").y);
    await view.type(KEY.down, KEY.enter);
    expect(done).toEqual([["switch", "/work/other", "b"], "close"]);
  });
  test("Enter on a typed path opens that path, not the highlighted row", async () => {
    const { view, done } = await open("workspaces");
    await view.type("/work", KEY.enter);
    expect(done).toEqual([["switch", "/work", undefined], "close"]);
  });
});

test("ages are short", () => {
  const now = 1_000_000;
  expect([5, 300, 7_300, 90_000, 400_000].map((ago) => relativeTime(now - ago, now))).toEqual(["now", "5m ago", "2h ago", "yesterday", "4d ago"]);
});

describe("conversation search", () => {
  const messages = [
    { id: "1", role: "user" as const, content: "Fix the budget bug", timestamp: 0 },
    { id: "2", role: "system" as const, content: "budget system note", timestamp: 0 },
    { id: "3", role: "assistant" as const, content: "Budget\nfixed", timestamp: 0 },
  ];
  test("searches messages and jumps to the highlighted one", async () => {
    const jumps: number[] = [];
    const view = await mount(<ConversationSearch messages={messages} onSelect={(i) => jumps.push(i)} onClose={() => {}} />);
    noChrome(view.text());
    expect(view.text()).toContain("█ Search this conversation");
    await view.type(KEY.enter, "budget", KEY.down, KEY.enter);
    expect(view.text()).not.toContain("system note");
    expect(jumps).toEqual([2]);
  });
  test("says when nothing matches", async () => {
    const jumps: number[] = [];
    let closed = 0;
    const view = await mount(<ConversationSearch messages={messages} onSelect={(i) => jumps.push(i)} onClose={() => closed++} />);
    await view.type("zzz", KEY.enter);
    expect(view.text()).toContain("No message matches.");
    await view.type(KEY.escape);
    expect([jumps, closed]).toEqual([[], 1]);
  });
});

const provider = (id: string, name: string, requires_api_key = false): SupportedProvider => ({
  id, name, description: `${name} models`, category: "Custom", protocol: "OpenAiCompatible",
  endpoint: "http://x", requires_api_key, supports_model_discovery: true, api_key_env: null,
});
const model = (id: string): SupportedModel => ({ id, name: id, description: null }) as SupportedModel;

describe("model picker", () => {
  const open = async (extra: Partial<Parameters<typeof ModelPicker>[0]> = {}) => {
    const done: unknown[] = [];
    const view = await mount(
      <ModelPicker
        providers={[provider("openai", "OpenAI", true), provider("local", "Local")]}
        models={[model("gpt-a"), model("gpt-b")]}
        stage="providers"
        scope="global"
        loading={false}
        error={null}
        onSelectProvider={(p, key) => done.push(["provider", p.id, key])}
        onChooseModel={(m, p, save, key) => done.push(["model", m, p?.id, save, key])}
        onClose={() => done.push("close")}
        {...extra}
      />,
    );
    return { view, done };
  };

  test("the search line says what is being chosen", async () => {
    expect((await open()).view.text()).toContain("█ Search providers");
    cleanup();
    expect((await open({ stage: "models" })).view.text()).toContain("█ Search models");
    cleanup();
    const session = (await open({ stage: "models", scope: "session" })).view.text();
    expect(session).toContain("█ Search models for this session");
    noChrome(session);
  });

  test("providers can be filtered and chosen", async () => {
    const { view, done } = await open();
    await view.type("loc", KEY.enter);
    expect(done).toEqual([["provider", "local", undefined]]);
  });

  test("a provider that needs a key asks for it and hides it", async () => {
    const { view, done } = await open();
    await view.type(KEY.enter);
    expect(view.text()).toContain("API key for OpenAI");
    await view.type("sk-1", "\u001B[<35;3;3M");
    expect(view.text()).toContain("••••█");
    expect(view.text()).not.toContain("sk-1");
    await view.type(KEY.enter);
    expect(done).toEqual([["provider", "openai", "sk-1"]]);
  });

  test("models filter; no match says so and Enter calls nothing", async () => {
    const { view, done } = await open({ stage: "models" });
    await view.type("zzz");
    expect(view.text()).toContain("No models match this search.");
    await view.type(KEY.enter);
    expect(done).toEqual([]);
    expect(view.text()).toContain("Model ID");
  });

  test("Enter chooses the highlighted model, and a click does too", async () => {
    const { view, done } = await open({ stage: "models" });
    await view.type(KEY.down, KEY.enter);
    await view.clickOn("gpt-a");
    expect(done).toEqual([["model", "gpt-b", undefined, undefined, undefined], ["model", "gpt-a", undefined, undefined, undefined]]);
  });

  test("an empty provider list of models says so", async () => {
    const { view } = await open({ stage: "models", models: [] });
    expect(view.text()).toContain("This provider returned no models.");
    expect(view.text()).toContain("Enter a model ID yourself");
  });

  test("a custom provider is discovered after its connection details are entered", async () => {
    const { view, done } = await open({ providers: [] });
    await view.type(KEY.enter);
    expect(view.text()).toContain("Provider name");
    await view.type("Mine", KEY.enter);
    expect(view.text()).toContain("API base URL");
    await view.type("http://h/v1/", KEY.enter);
    expect(view.text()).toContain("API key (optional)");
    await view.type(KEY.enter);
    expect(done).toEqual([["provider", "custom-mine", ""]]);
    view.rerender(
      <ModelPicker
        providers={[]}
        models={[model("m-1")]}
        stage="models"
        scope="global"
        loading={false}
        error={null}
        onSelectProvider={(p, key) => done.push(["provider", p.id, key])}
        onChooseModel={(m, p, save, key) => done.push(["model", m, p?.id, save, key])}
        onClose={() => done.push("close")}
      />,
    );
    await tick();
    await view.type(KEY.enter);
    expect(view.text()).toContain("Save this provider");
    await view.type(KEY.enter);
    expect(done).toEqual([
      ["provider", "custom-mine", ""],
      ["model", "m-1", "custom-mine", true, null],
    ]);
  });

  test("Escape and the hint close it", async () => {
    const { view, done } = await open();
    await view.clickOn("esc back");
    await view.type(KEY.escape);
    expect(done).toEqual(["close", "close"]);
  });
});
