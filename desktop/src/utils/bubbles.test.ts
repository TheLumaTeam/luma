import { expect, test } from "bun:test";
import { splitIntoBubbles } from "./bubbles";

test("a short reply stays one bubble", () => {
  expect(splitIntoBubbles("Got it.")).toEqual(["Got it."]);
});

test("paragraphs become separate bubbles", () => {
  expect(splitIntoBubbles("Got it.\n\nI'll start with the release notes.")).toEqual([
    "Got it.",
    "I'll start with the release notes.",
  ]);
});

test("a long paragraph is split between sentences, like separate texts", () => {
  const text =
    "Got it, I'm Research, and I'll handle deep-dive research and briefings on any topic you bring me. " +
    "I read primary sources first and tell you when something is only reported secondhand. " +
    "If a claim matters, I check it against two independent sources before I repeat it to you. " +
    "Just send me a topic whenever you're ready.";
  const bubbles = splitIntoBubbles(text);
  expect(bubbles.length).toBeGreaterThan(1);
  expect(bubbles.join(" ")).toBe(text);
  for (const bubble of bubbles) expect(bubble.length).toBeLessThanOrEqual(260);
});

test("abbreviations and inline code do not split a sentence", () => {
  const text =
    "Use a release tool, e.g. Changesets, so versions stay in sync across every package in the repository. " +
    "Then run `npm run build. --watch` while you edit, and the bundle rebuilds on each save without a restart.";
  const bubbles = splitIntoBubbles(text);
  expect(bubbles.some((bubble) => bubble.includes("e.g. Changesets"))).toBe(true);
  expect(bubbles.some((bubble) => bubble.includes("`npm run build. --watch`"))).toBe(true);
});

test("a fenced code block is never split, even with blank lines inside", () => {
  const code = "```ts\nconst a = 1;\n\nconst b = 2;\n```";
  expect(splitIntoBubbles(`Here it is.\n\n${code}\n\nThat's all.`)).toEqual(["Here it is.", code, "That's all."]);
});

test("a lead-in ending with a colon stays with what follows", () => {
  expect(splitIntoBubbles("Three options:\n\n- Ship it\n- Wait\n- Drop it")).toEqual([
    "Three options:\n\n- Ship it\n- Wait\n- Drop it",
  ]);
});

test("a loose list separated by blank lines stays one bubble", () => {
  expect(splitIntoBubbles("- One\n\n- Two\n\n1. Three")).toEqual(["- One\n\n- Two\n\n1. Three"]);
});

test("a heading stays with its paragraph", () => {
  expect(splitIntoBubbles("## Summary\n\nIt shipped on time.")).toEqual(["## Summary\n\nIt shipped on time."]);
});

test("lists, tables and quotes are not split into sentences", () => {
  const list = "- First item is long enough to matter. It has two sentences in it, and then it keeps going for quite a while longer than a bubble would hold.";
  expect(splitIntoBubbles(list)).toEqual([list]);
});

test("empty and whitespace-only text gives no bubbles", () => {
  expect(splitIntoBubbles("")).toEqual([]);
  expect(splitIntoBubbles("  \n\n  ")).toEqual([]);
});
