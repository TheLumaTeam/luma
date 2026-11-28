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
