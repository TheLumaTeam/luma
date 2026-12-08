import { displayWidth, fit } from "./layout";

export type Choice = { id: string; label: string; note?: string; right?: string };

export function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(length - 1, index));
}

export function moveIndex(index: number, delta: number, length: number): number {
  return clampIndex(clampIndex(index, length) + delta, length);
}

/** The first visible row, moved from `previousStart` only to keep `index` in view. */
export function windowStart(
  index: number,
  length: number,
  size: number,
  previousStart: number,
): number {
  const lowest = Math.max(0, index - size + 1);
  const start = Math.min(index, Math.max(lowest, previousStart));
  return Math.max(0, Math.min(start, length - size));
}

/** Space kept between the columns of a row. */
const GAP = 2;
/** A note narrower than this says nothing, so it is left out. */
const MIN_NOTE = 8;

/**
 * Splits a row into columns that together are exactly `width` wide. When room
 * runs out the note goes first, and only then is the label shortened.
 */
export function composeRow(
  choice: Choice,
  width: number,
  _selected: boolean,
  labelColumn = 0,
): { label: string; note: string; right: string } {
  const rightWidth = choice.right
    ? Math.min(displayWidth(choice.right), Math.floor(width / 2))
    : 0;
  const right = rightWidth ? " ".repeat(GAP) + fit(choice.right!, rightWidth) : "";
  const room = Math.max(0, width - displayWidth(right));
  if (choice.note) {
    const own = displayWidth(choice.label) + GAP;
    // Line notes up in a shared column when there is space for that.
    const column = [Math.max(own, labelColumn), own].find(
      (candidate) => room - candidate >= MIN_NOTE,
    );
    if (column !== undefined)
      return { label: fit(choice.label, column), note: fit(choice.note, room - column), right };
  }
  return { label: fit(choice.label, room), note: "", right };
}
