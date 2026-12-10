import { expect, test } from "bun:test";

import { formatChatPrompt, splitChatPrompt } from "../../shared/attachments";

test("a prompt without files is left alone", () => {
  expect(splitChatPrompt("hello")).toBeNull();
});

test("splits the text from the names of the attached files", () => {
  const prompt = formatChatPrompt("look at these", [
    { name: "a.ts", content: "const a = 1;\n" },
    { name: "docs/b.md", content: "```ts\ncode\n```\nFile: fake\n" },
  ]);
  expect(splitChatPrompt(prompt)).toEqual({
    text: "look at these",
    files: ["a.ts", "docs/b.md"],
  });
});
