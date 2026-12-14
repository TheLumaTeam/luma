import { expect, test } from "bun:test";

import { MARKDOWN_MARKUP } from "./Composer";

test("ordinary text with a tilde, underscore or lone star is not markup", () => {
  for (const text of ["~/projs/foo_bar", "snake_case_name", "2 * 3 * 4", "a ~ b", "src/__init__.py"])
    expect(MARKDOWN_MARKUP.test(text)).toBe(false);
});

test("real markup still previews", () => {
  for (const text of ["**bold**", "*it*", "_it_", "~~gone~~", "`code`", "# Title", "- item", "[a](b)", "```\nx\n```"])
    expect(MARKDOWN_MARKUP.test(text)).toBe(true);
});
