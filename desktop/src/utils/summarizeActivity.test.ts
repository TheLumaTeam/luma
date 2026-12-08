import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { friendlyToolLabel, humanizeToolName } from "./friendlyTool";
import { summarizeActivity } from "./summarizeActivity";

/** Every tool name the core registers as a fixed string: `fn name(&self) -> &str { "..." }`. */
function coreToolNames(): string[] {
  const root = join(import.meta.dir, "../../../src");
  const names = new Set<string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".rs")) continue;
    const source = readFileSync(join(entry.parentPath, entry.name), "utf8");
    for (const match of source.matchAll(/fn name\(&self\) -> &str \{\s*"([a-z_]+)"/g)) names.add(match[1]);
  }
  return [...names].sort();
}

const tools = coreToolNames();

test("the core's tool names are found", () => {
  expect(tools.length).toBeGreaterThan(50);
  expect(tools).toContain("load_skill");
});

test("no core tool is summarized as an unnamed step", () => {
  const unnamed = tools.filter((name) => {
    const done = summarizeActivity([{ name, durationMs: 1 }], false);
    const doing = summarizeActivity([{ name }], true);
    return /other step/.test(done) || doing === "Working…";
  });
  // set_titlebar_status is hidden from summaries on purpose.
  expect(unnamed.filter((name) => name !== "set_titlebar_status")).toEqual([]);
});

test("every core tool has its own sentence, not just its name", () => {
  expect(tools.filter((name) => friendlyToolLabel(name, "{}") === humanizeToolName(name))).toEqual([]);
});

test("connector and plugin tools are summarized by their server", () => {
  const calls = [
    { name: "mcp__linear__create_issue", durationMs: 1 },
    { name: "mcp__linear__list_issues", durationMs: 1 },
    { name: "plugin__weather__forecast", durationMs: 1 },
  ];
  expect(summarizeActivity(calls, false)).toBe("Used Linear 2 times · Used Weather");
  expect(summarizeActivity([{ name: "plugin__weather__forecast" }], true)).toBe("Using Weather…");
  expect(friendlyToolLabel("plugin__weather__forecast", "{}")).toBe("Used the Weather plugin: forecast");
});

test("groups read as plain sentences", () => {
  expect(summarizeActivity([
    { name: "git_status", durationMs: 1 },
    { name: "git_diff", durationMs: 1 },
    { name: "github_create_pull_request", durationMs: 1 },
    { name: "ask_question", durationMs: 1 },
  ], false)).toBe("Checked the changes 2 times · Posted to GitHub · Asked you a question");
});
