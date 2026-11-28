/** Reads the unified diffs the core and git send, and lays out their rows. */

import { displayWidth, fit } from "./layout";

export type DiffRow =
  | { kind: "add" | "del" | "ctx"; line: number | null; text: string }
  | { kind: "gap"; count: number }
  | { kind: "note"; text: string };

export type ParsedDiff = {
  rows: DiffRow[];
  added: number;
  removed: number;
  truncated: boolean;
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** File contents must not be able to move the cursor or clear the screen. */
const printable = (text: string) =>
  text.replace(/\r/g, "").replace(/\t/g, "    ").replace(/[\u0000-\u001F\u007F-\u009F]/g, "�");

export function parseDiff(diff: string): ParsedDiff {
  const rows: DiffRow[] = [];
  let added = 0;
  let removed = 0;
  let truncated = false;
  // `---` and `+++` name the file only before its first hunk or change.
  let inHeader = true;
  let numbered = false;
  let oldLine = 0;
  let newLine = 0;
  /** The first old line not covered by a hunk so far. */
  let uncovered = 1;

  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();

  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    const hunk = HUNK.exec(line);
    if (hunk) {
      const oldStart = Number(hunk[1]);
      if (oldStart > uncovered) rows.push({ kind: "gap", count: oldStart - uncovered });
      uncovered = oldStart + Number(hunk[2] ?? 1);
      oldLine = oldStart;
      newLine = Number(hunk[3]);
      numbered = true;
      inHeader = false;
    } else if (line.startsWith("diff --git ")) {
      inHeader = true;
      numbered = false;
      uncovered = 1;
      rows.push({ kind: "note", text: printable(line) });
    } else if (inHeader && /^(--- |\+\+\+ |index [0-9a-f]+\.\.)/.test(line)) {
      continue;
    } else if (line.startsWith("+")) {
      inHeader = false;
      added++;
      rows.push({ kind: "add", line: numbered ? newLine++ : null, text: printable(line.slice(1)) });
    } else if (line.startsWith("-")) {
      inHeader = false;
      removed++;
      rows.push({ kind: "del", line: numbered ? oldLine++ : null, text: printable(line.slice(1)) });
    } else if (line.startsWith(" ")) {
      if (numbered) oldLine++;
      rows.push({ kind: "ctx", line: numbered ? newLine++ : null, text: printable(line.slice(1)) });
    } else {
      if (line.startsWith("…")) truncated = true;
      rows.push({ kind: "note", text: printable(line) });
    }
  }
  return { rows, added, removed, truncated };
}

const graphemes = new Intl.Segmenter();

/** `text` cut into pieces no wider than `width`. */
function wrapText(text: string, width: number): string[] {
  const pieces: string[] = [];
  let piece = "";
  let used = 0;
  for (const { segment } of graphemes.segment(text)) {
    const size = displayWidth(segment);
    if (used + size > width && piece) {
      pieces.push(piece);
      piece = "";
      used = 0;
    }
    piece += segment;
    used += size;
  }
  if (piece || pieces.length === 0) pieces.push(piece);
  return pieces;
}

const SIGNS = { add: "+", del: "-", ctx: " " } as const;

/**
 * The screen lines for one row, each exactly `width` columns so that its
 * background runs the full width.
 */
export function wrapDiffRow(row: DiffRow, width: number, narrow: boolean): string[] {
  if (row.kind === "gap")
    return [fit(`⋯ ${row.count} unchanged ${row.count === 1 ? "line" : "lines"}`, width)];
  if (row.kind === "note") return wrapText(row.text, width).map((piece) => fit(piece, width));
  const number = narrow || row.line === null ? "" : `${String(row.line).padStart(4)} `;
  const prefix = `${number}${SIGNS[row.kind]} `;
  const room = Math.max(2, width - prefix.length);
  return wrapText(row.text, room).map((piece, index) =>
    fit((index === 0 ? prefix : " ".repeat(prefix.length)) + piece, width),
  );
}
