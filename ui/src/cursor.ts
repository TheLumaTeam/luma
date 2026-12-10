/**
 * Cursor steps over whole characters. A string index counts UTF-16 code units,
 * so stepping by one would cut an emoji, or a letter with its accent, in two.
 */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The index of the start of the character before `index`. */
export function previousBoundary(value: string, index: number): number {
  let previous = 0;
  for (const { index: start } of segmenter.segment(value.slice(0, index)))
    previous = start;
  return previous;
}

/** The index just after the character that starts at `index`. */
export function nextBoundary(value: string, index: number): number {
  if (index >= value.length) return value.length;
  for (const { index: start, segment } of segmenter.segment(value))
    if (index < start + segment.length) return start + segment.length;
  return value.length;
}
