import stringWidth from "string-width";

/** Columns of padding on each side of every screen. */
export const PAD = 2;
/** Below this many columns, screens use their narrow layout. */
export const NARROW = 64;

export function isNarrow(columns: number): boolean {
  return columns < NARROW;
}

export function displayWidth(text: string): number {
  return stringWidth(text);
}

const graphemes = new Intl.Segmenter();

/** `text` on one line, truncated with `…` or padded to exactly `width` columns. */
export function fit(text: string, width: number): string {
  if (width <= 0) return "";
  const line = text.replace(/[\u0000-\u001F\u007F]+/g, " ");
  const full = displayWidth(line);
  if (full <= width) return line + " ".repeat(width - full);
  let kept = "";
  let used = 0;
  for (const { segment } of graphemes.segment(line)) {
    const size = displayWidth(segment);
    if (used + size > width - 1) break;
    kept += segment;
    used += size;
  }
  return `${kept}…${" ".repeat(width - used - 1)}`;
}

/** One line of `text` cut into pieces no wider than `width`. */
export function wrapText(text: string, width: number): string[] {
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

/**
 * Text the user must approve. Nothing is removed: a character that could move
 * the cursor, hide text or reorder it is shown as a mark instead.
 */
export function revealText(text: string): string {
  return text
    .replace(/\t/g, "    ")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, "\uFFFD");
}

/**
 * Model output, tool errors and pasted text are untrusted terminal text. This
 * removes escape sequences and control bytes, keeping newlines and tabs.
 */
export function safeText(text: string): string {
  return text
    .replace(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g, "")
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
}
