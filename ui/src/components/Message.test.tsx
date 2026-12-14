import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import type { Message as MessageType, Role } from "../state";
import { plain, tick } from "../testing/keys";
import { Message } from "./Message";

afterEach(cleanup);

async function show(role: Role, content: string) {
  const message: MessageType = { id: "1", role, content, timestamp: 0 };
  const view = render(<Message message={message} />);
  await tick();
  return plain(view.lastFrame());
}

describe("Message", () => {
  test("your messages use horizontal separators without side borders or a speaker label", async () => {
    const shown = await show("user", "Fix the paused tasks.");
    expect(shown).toContain("─");
    expect(shown).not.toMatch(/[│╭╮╰╯]/);
    expect(shown).toContain("Fix the paused tasks.");
    expect(shown).not.toContain("USER");
  });
  test("replies carry no speaker label", async () => {
    const shown = await show("assistant", "I will trace it.");
    expect(shown.trim()).toBe("I will trace it.");
    expect(shown).not.toContain("LUMA");
  });
  test("an error says what failed, with the details indented", async () => {
    const lines = (await show("error", "Failed to run tool\nread_file: no such file")).split("\n").filter(Boolean);
    expect(lines).toEqual(["Failed to run tool", "  read_file: no such file"]);
  });
  test("a one-line error stands alone", async () => {
    expect((await show("error", "The agent stopped.")).trim()).toBe("The agent stopped.");
  });
  test("system messages are plain lines", async () => {
    expect((await show("system", "Skipped patch_file.")).trim()).toBe("Skipped patch_file.");
  });
  test("a preview names the file and counts its changes", async () => {
    const shown = await show("preview", "src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1,1 +1,2 @@\n-a\n+b\n+c\n");
    expect(shown).toContain("Edit src/a.rs   +2 -1");
    expect(shown).toContain("2 + c");
    expect(shown).not.toContain("Proposed change");
  });
  test("a truncated preview gives no counts", async () => {
    const shown = await show("preview", "big\n--- a/big\n+++ b/big\n-a\n+b\n… large diff truncated\n");
    expect(shown).toContain("Edit big");
    expect(shown).not.toContain("+1 -1");
  });
  test("code blocks have no box around them", async () => {
    const shown = await show("assistant", "```sh\ncargo test\n```");
    expect(shown).toContain("cargo test");
    expect(shown).not.toMatch(/[┌┐└┘│─]/);
  });
  test("escape sequences in messages are removed", async () => {
    expect(await show("error", "bad \u001B[2Jthing")).toContain("bad thing");
    expect(await show("system", "a\u001B]0;title\u0007b")).toContain("ab");
  });
});
