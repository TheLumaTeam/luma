import { expect, test } from "bun:test";
import { friendlyToolLabel, parseToolInput } from "./friendlyTool";

test("input prefixed with the tool name still parses", () => {
  expect(parseToolInput("web_search", 'web_search {"query":"switch 2 games"}')).toEqual({ query: "switch 2 games" });
});

test("web searches say what was looked for, without quotes or JSON", () => {
  expect(friendlyToolLabel("web_search", '{"query":"latest Nintendo Switch 2 game"}')).toBe("Searched the web for latest Nintendo Switch 2 game");
  expect(friendlyToolLabel("web_search", 'web_search {"query":"switch 2"}')).toBe("Searched the web for switch 2");
});

test("files are named, never shown as paths", () => {
  expect(friendlyToolLabel("read_file", '{"path":"desktop/src/App.tsx"}')).toBe("Read App.tsx");
  expect(friendlyToolLabel("patch_file", '{"path":"src/main.rs"}')).toBe("Edited main.rs");
  expect(friendlyToolLabel("write_file", '{"path":"notes/plan.md","content":"x"}')).toBe("Wrote plan.md");
  expect(friendlyToolLabel("list_directory", '{"path":"src/components/"}')).toBe("Looked in components");
  expect(friendlyToolLabel("list_directory", '{"path":"."}')).toBe("Looked in the project folder");
});

test("commands never show the command itself", () => {
  expect(friendlyToolLabel("run_command", '{"command":"rm -rf build && cargo test"}')).toBe("Ran a command");
});

test("pages are named by their site", () => {
  expect(friendlyToolLabel("fetch_url", '{"url":"https://en.wikipedia.org/wiki/Nintendo_Switch_2"}')).toBe("Opened en.wikipedia.org");
  expect(friendlyToolLabel("fetch_url", "not a url")).toBe("Opened a page");
});

test("a code search shows plain words but hides patterns", () => {
  expect(friendlyToolLabel("search_files", '{"pattern":"release notes"}')).toBe("Searched the files for “release notes”");
  expect(friendlyToolLabel("search_files", '{"pattern":"fn\\\\s+main\\\\("}')).toBe("Searched the files");
});

test("connector tools name the connector", () => {
  expect(friendlyToolLabel("mcp__notion__search_pages", '{"query":"x"}')).toBe("Used Notion: search pages");
  expect(friendlyToolLabel("mcp__google_drive__list_files", "{}")).toBe("Used Google drive: list files");
});

test("known housekeeping tools read naturally", () => {
  expect(friendlyToolLabel("save_memory", '{"content":"x"}')).toBe("Saved a note");
  expect(friendlyToolLabel("set_my_role", '{"role":"x"}')).toBe("Updated its role");
  expect(friendlyToolLabel("load_skill", '{"name":"pdf"}')).toBe("Used the pdf skill");
});

test("an unknown tool falls back to its name in words", () => {
  expect(friendlyToolLabel("make_thumbnail", "")).toBe("Make thumbnail");
});

test("Pages are named in plain words, never as cache paths", () => {
  expect(friendlyToolLabel("save_page", '{"name":"event-landing","html":"<h1>x</h1>"}')).toBe("Saved the event landing Page");
  expect(friendlyToolLabel("read_page", '{"name":"pages/drafts/spring_sale.html"}')).toBe("Read the spring sale Page");
  expect(friendlyToolLabel("delete_page", "{}")).toBe("Deleted a Page");
  expect(friendlyToolLabel("list_pages", "{}")).toBe("Looked through the Pages");
});
