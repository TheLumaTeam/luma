/**
 * Splits a teammate's Markdown reply into chat bubbles, the way a person sends
 * a few short texts instead of one long message.
 *
 * Paragraphs become bubbles. A long prose paragraph is cut between sentences.
 * Structure is never cut: fenced code, lists, tables, quotes and headings stay
 * whole, a heading stays with the paragraph under it, and a lead-in that ends
 * with a colon stays with what it introduces.
 */

/** A prose paragraph longer than this is split between sentences. */
const SPLIT_ABOVE = 260;
/** Sentences are packed into bubbles of at most about this many characters. */
const BUBBLE_TARGET = 240;

const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "st", "no", "fig", "approx", "cf"]);

type Block = { text: string; kind: "prose" | "code" | "list" | "heading" | "table" | "quote" | "other" };

function blockKind(text: string): Block["kind"] {
  const first = text.trimStart();
  if (/^(```|~~~)/.test(first)) return "code";
  if (/^#{1,6}\s/.test(first)) return "heading";
  if (/^([-*+]|\d+[.)])\s/.test(first)) return "list";
  if (/^\|/.test(first)) return "table";
  if (/^>/.test(first)) return "quote";
  if (/^\s{4}|^\t/.test(text)) return "other";
  return "prose";
}

/** Blank-line separated blocks, keeping fenced code whole. */
function toBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    const text = current.join("\n").trim();
    if (text) blocks.push({ text, kind: blockKind(text) });
    current = [];
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const marker = line.trimStart().match(/^(```|~~~)/)?.[1];
    if (fence) {
      current.push(line);
      if (marker === fence) { fence = null; flush(); }
      continue;
    }
    if (marker) { flush(); fence = marker; current.push(line); continue; }
    if (line.trim() === "") { flush(); continue; }
    current.push(line);
  }
  flush();
  return blocks;
}

/** Sentence ends that are safe to cut at: not inside code, links or abbreviations. */
function sentences(paragraph: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let ticks = 0;
  let depth = 0;
  for (let index = 0; index < paragraph.length; index += 1) {
    const char = paragraph[index];
    if (char === "`") ticks += 1;
    else if (char === "(" || char === "[") depth += 1;
    else if ((char === ")" || char === "]") && depth > 0) depth -= 1;
    if (!/[.!?]/.test(char) || ticks % 2 === 1 || depth > 0) continue;
    const next = paragraph.slice(index + 1);
    const gap = next.match(/^["'”’)]*\s+(?=["'“‘(]?[A-Z0-9])/);
    if (!gap) continue;
    const word = paragraph.slice(start, index).split(/\s+/).pop()?.toLowerCase() ?? "";
    if (char === "." && (ABBREVIATIONS.has(word) || /^[a-z]$/i.test(word))) continue;
    const end = index + 1 + gap[0].length;
    parts.push(paragraph.slice(start, end).trim());
    start = end;
  }
  const rest = paragraph.slice(start).trim();
  if (rest) parts.push(rest);
  return parts;
}

function splitProse(paragraph: string): string[] {
  if (paragraph.length <= SPLIT_ABOVE || paragraph.includes("\n")) return [paragraph];
  const bubbles: string[] = [];
  let current = "";
  for (const sentence of sentences(paragraph)) {
    if (current && current.length + 1 + sentence.length > BUBBLE_TARGET) {
      bubbles.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) bubbles.push(current);
  return bubbles;
}

export function splitIntoBubbles(markdown: string): string[] {
  const blocks = toBlocks(markdown);
  // Join what belongs together before cutting anything.
  const groups: Block[][] = [];
  for (const block of blocks) {
    const previous = groups[groups.length - 1];
    const last = previous?.[previous.length - 1];
    const joins = last && (
      last.kind === "heading" ||
      (last.kind === "prose" && /:\s*$/.test(last.text)) ||
      (last.kind === "list" && block.kind === "list")
    );
    if (joins) previous.push(block);
    else groups.push([block]);
  }
  return groups.flatMap((group) => {
    if (group.length === 1 && group[0].kind === "prose") return splitProse(group[0].text);
    return [group.map((block) => block.text).join("\n\n")];
  });
}
