import { afterEach, describe, expect, test } from "bun:test";
import { Box } from "ink";
import { cleanup, render } from "ink-testing-library";
import type { ReactElement, ReactNode } from "react";

import { ApprovalPrompt } from "./components/ApprovalPrompt";
import { CommandPalette } from "./components/CommandPalette";
import { CommandPanel } from "./components/CommandPanel";
import { Composer } from "./components/Composer";
import { ConversationSearch } from "./components/ConversationSearch";
import { ExitPrompt } from "./components/ExitPrompt";
import { Message } from "./components/Message";
import { ModelPicker } from "./components/ModelPicker";
import { Opening } from "./components/Opening";
import { ToolRun } from "./components/ToolRun";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import { TeammateChat } from "./components/teammates/TeammateChat";
import { DeletePrompt, TeammateList } from "./components/teammates/TeammateList";
import { TeammateSettings } from "./components/teammates/TeammateSettings";
import { Footer, PlaceFooter } from "./components/ui/Footer";
import { PAD, displayWidth } from "./components/ui/layout";
import type { AgentRecord } from "./protocol";
import type { Message as MessageType, Role } from "./state";
import { plain, tick } from "./testing/keys";

afterEach(cleanup);

const COLUMNS = 48;
const long = "a-very-long-unbroken-name-that-cannot-wrap-anywhere-at-all-0123456789";
const wide = "漢字のとても長い行".repeat(6);
const noop = () => {};

/**
 * Ink wraps whatever is too wide, so width alone cannot fail. What shows a
 * layout was too wide is a one-line row breaking in two, so tests check rows.
 */
const lineWith = (shown: string, text: string) => shown.split("\n").find((line) => line.includes(text)) ?? "";

/** Renders inside the app's frame in a 48-column terminal. */
async function narrow(element: ReactNode): Promise<string[]> {
  const frame = (child: ReactNode) => (
    <Box flexDirection="column" width={COLUMNS} paddingX={PAD}>
      {child}
    </Box>
  );
  const view = render(frame(null) as ReactElement);
  Object.defineProperty(view.stdout, "columns", { get: () => COLUMNS });
  view.rerender(frame(element) as ReactElement);
  await tick(60);
  return plain(view.lastFrame()).split("\n");
}

async function fits(element: ReactNode) {
  const lines = await narrow(element);
  expect(lines.filter((line) => displayWidth(line) > COLUMNS - PAD)).toEqual([]);
  return lines.join("\n");
}

const message = (role: Role, content: string, extra: Partial<MessageType> = {}): MessageType => ({ id: `${role}${content.length}`, role, content, timestamp: 0, ...extra });
const tool = (id: string, name: string, input: string, running = false) =>
  message("tool", id, { id, tool: { name, input, running, failed: false, durationMs: 4, startedAt: running ? Date.now() - 61_000 : null, diff: null } });
const diff = `--- a/${long}\n+++ b/${long}\n@@ -1200,3 +1200,4 @@\n unchanged ${long}\n-${wide}\n+${long}\n+\tshort\n`;
const preview = message("preview", `src/${long}.rs\n${diff}`);

describe("nothing overflows 48 columns", () => {
  test("chat, with a diff", async () => {
    const shown = await fits(
      <>
        <Message message={message("user", `${long} ${wide}`)} />
        <Message message={message("assistant", `Reply \`${long}\`\n\n| a | b |\n|---|---|\n| one | two |\n\n- ${long}`)} />
        <ToolRun tools={[tool("a", "run_command", long), tool("b", "read_file", long, true)]} expanded onToggle={noop} />
        <ToolRun tools={[tool("c", "read_file", "x"), tool("d", "search_files", "y")]} expanded={false} onToggle={noop} />
        <Message message={preview} />
        <Message message={message("error", `${long}\n${wide}`)} />
        <Message message={message("system", long)} />
      </>,
    );
    // Seconds survive truncation, and a narrow diff drops its numbers.
    expect(lineWith(shown, "61s")).toContain("Reading");
    // Every line of the diff keeps its sign or indent: none was wrapped twice.
    const lines = shown.split("\n");
    const start = lines.findIndex((line) => line.includes("unchanged lines"));
    const end = lines.findIndex((line, index) => index > start && line.trim() === "");
    expect(end - start).toBeGreaterThan(5);
    for (const line of lines.slice(start + 1, end)) expect(line.slice(PAD)).toMatch(/^[-+ ] /);
    expect(shown).not.toContain("1200");
  });

  test("opening, input and footer", async () => {
    const shown = await fits(
      <>
        <Opening path={`~/projects/${long}`} branch={long} changedCount={12} last={{ id: "c", title: long }} active onReopen={noop} />
        <Composer status="working" cancelPending={false} value={`/m`} onChange={noop} onSubmit={noop} onOpenModelPicker={noop} onToggleMode={noop} onAttach={noop}
          attachments={[{ name: `${long}.rs`, content: "" }]} attachmentMode={false} attachmentError="" onCancelAttachment={noop} onRemoveAttachment={noop}
          question={null} onAnswer={noop} onCancelQuestion={noop} onCancelRequest={noop}
          commands={[{ id: "m", command: "/model", description: wide, category: "x", shortcut: null }]} />
        <Footer branch={long} model={long} autoMode contextTokens={123_456} onModel={noop} onToggleMode={noop} onContext={noop} />
      </>,
    );
    expect(lineWith(shown, "reopen")).toContain("Last time:");
    expect(lineWith(shown, "AUTO")).toContain("123k");
    expect(shown).not.toContain("123k context");
    // The footer drops the project and branch.
    expect(shown.trimEnd().split("\n").at(-1)).not.toContain("a-very-long-unbroken-name-that-cannot-wrap");
  });

  test("an empty input and its hints", async () => {
    const shown = await fits(
      <Composer status="idle" cancelPending={false} value="" onChange={noop} onSubmit={noop} onOpenModelPicker={noop} onToggleMode={noop} onAttach={noop}
        attachments={[]} attachmentMode={false} attachmentError="" onCancelAttachment={noop} onRemoveAttachment={noop}
        question={{ question_id: "q", prompt: wide, choices: [long, "short"] }} onAnswer={noop} onCancelQuestion={noop} onCancelRequest={noop} commands={[]} />,
    );
    expect(shown).toContain("2. short");
    expect(shown).toContain("esc cancel");
  });

  test("approvals use short choices", async () => {
    const approval = (confirmation: { name: string; input: string }, truncated = false) => (
      <ApprovalPrompt confirmation={confirmation} truncated={truncated} autoMode={false} active onApprove={noop} onApproveAndAuto={noop} onDeny={noop} onCancel={noop} />
    );
    const command = await fits(approval({ name: "run_command", input: `run_command → ${long} ${wide}` }));
    expect(command).toContain("2. Yes, turn on auto mode");
    expect(command).toContain("3. No, change it");
    cleanup();
    const edit = await fits(approval({ name: "patch_file", input: JSON.stringify({ path: long }) }, true));
    expect(edit).toContain("2. No, change it");
    cleanup();
    await fits(<ExitPrompt title="Exit Luma?" onExit={noop} onStay={noop} />);
  });

  test("command list, search and sessions", async () => {
    const commands = [{ id: "a", command: "/history delete", description: wide, category: "x", shortcut: "Ctrl+Shift+S" }];
    expect(await fits(<CommandPalette commands={commands} onSelect={noop} onClose={noop} />)).toContain("/history delete");
    cleanup();
    await fits(<ConversationSearch messages={[message("user", wide)]} onSelect={noop} onClose={noop} />);
    const chats = [{ id: "c", title: wide, workspace: `/w/${long}`, created_at: 0, updated_at: 0, messages: 2, summary: long }];
    for (const mode of ["sessions", "workspaces"] as const) {
      cleanup();
      const shown = await fits(
        <WorkspaceSwitcher mode={mode} chats={chats} activeChatId={null} activeWorkspace={`/w/${long}`} gitBranch={long} changedFiles={3}
          dashboardOutput={JSON.stringify({ recent_tasks: [{ title: long, status: "running" }] })} onRestore={noop} onSwitchWorkspace={noop} onClose={noop} />,
      );
      expect(shown).toContain("esc close");
    }
  });

  test("model picker", async () => {
    const provider = { id: "p", name: long, description: wide, category: "Custom" as const, protocol: "OpenAiCompatible" as const, endpoint: "x", requires_api_key: false, supports_model_discovery: true, api_key_env: null };
    for (const stage of ["providers", "models"] as const) {
      const shown = await fits(
        <ModelPicker providers={[provider]} models={[{ id: long, name: wide, description: null } as never]} stage={stage} scope="session" loading={false} error={long}
          onSelectProvider={noop} onChooseModel={noop} onClose={noop} />,
      );
      expect(shown).toContain("esc back");
      cleanup();
    }
  });

  test("command panels", async () => {
    const panel = async (id: Parameters<typeof CommandPanel>[0]["id"], output: string) => {
      const shown = await fits(<CommandPanel id={id} output={output} loading={false} error={null} onRun={noop} onAttach={noop} onAction={noop} onDismissNotice={noop} onClose={noop} />);
      expect(shown).toContain("esc close");
      cleanup();
      return shown;
    };
    await panel("approvals", JSON.stringify([{ id: "a", tool: long, status: "pending", arguments: JSON.stringify({ path: long, content: wide }), task_id: long }]));
    await panel("tasks", JSON.stringify([{ id: "t", title: wide, status: "running", request: long, checkpoint: { plan: wide, completed_actions: [long] } }]));
    await panel("git", `## ${long}\n M ${long}`);
    await panel("files", `${long}.rs`);
    await panel("status", `Luma Core v1\nWorkspace: /${long}\nSession tokens: 1,000,000 (900,000 prompt, 100,000 completion)`);
    await panel("monitor", JSON.stringify({ agents: [{ agent_id: "a", name: long, status: "idle", metrics: {} }], tasks: [{ task_id: "t", title: wide, status: "running", metrics: {} }] }));
    await panel("context", JSON.stringify({ instruction_files: [{ path: long, content: wide }] }));
    await panel("mcp", JSON.stringify([{ id: "m", name: long, command: long, enabled: true }]));
  });

  test("Teammates", async () => {
    const agent = { id: "a", name: long, status: "waiting", kind: "teammates", description: wide, configuration: { system_prompt: wide, workspace: `/w/${long}`, skills: [long, "testing"], mascot: "auto", use_global_context: true, network_access: true } } as unknown as AgentRecord;
    const list = await fits(<TeammateList agents={[agent]} index={0} active onIndexChange={noop} onNew={noop} onAction={noop} />);
    expect(list).toContain("delete d");
    cleanup();
    await fits(<DeletePrompt name={long} active onDelete={noop} onKeep={noop} />);
    cleanup();
    const settings = await fits(<TeammateSettings agent={agent} index={0} active editing={null} editValue="" onIndexChange={noop} onChoose={noop} onSave={noop} onCancel={noop} />);
    // On and off are the point of these rows, so narrowness must not drop them.
    expect(lineWith(settings, "Internet access")).toMatch(/ on$/);
    expect(lineWith(settings, "Global skills")).toMatch(/ on$/);
    cleanup();
    await fits(<TeammateSettings agent={agent} index={0} active editing="personality" editValue={wide} onIndexChange={noop} onChoose={noop} onSave={noop} onCancel={noop} />);
    cleanup();
    await fits(
      <>
        <TeammateChat name={long} lines={[{ id: "u", role: "user", content: wide }, { id: "s", role: "status", content: long }]} loading={false} older taskId={`task_${long}`}
          taskStatus="waiting_for_approval" input={long} cursor={3} question={null} questionIndex={0} active expanded={{}} onHighlight={noop} onChoose={noop} onCancelTask={noop} onApproveTask={noop} onToggle={noop} />
        <PlaceFooter left={long} back={{ label: "esc back to Teammates", onBack: noop }} />
      </>,
    );
  });
});
