import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import { tick } from "../testing/keys";
import { TerminalPanel } from "./TerminalPanel";

afterEach(cleanup);

describe("TerminalPanel", () => {
  test("starts a persistent shell and sends entered commands to its stdin", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const request = async (action: Record<string, unknown>) => {
      calls.push(action);
      if (action.action === "start_process") return { process_id: "process-1" };
      return { ok: true };
    };
    const view = render(<TerminalPanel visible request={request} onClose={() => {}} />);
    await tick();
    expect(calls.some((action) => action.action === "start_process" && action.command === "/bin/sh")).toBe(true);
    view.stdin.write("pwd");
    await tick();
    view.stdin.write("\r");
    await tick();
    expect(calls.some((action) => action.action === "process_stdin" && action.input === "pwd\n")).toBe(true);
    expect(view.lastFrame()).toContain("$ pwd");
  });
});
