import { Box, Text, useInput, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useMemo, useRef, useState } from "react";

import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { useTerminalMouse } from "../hooks/useTerminalMouse";
import { theme } from "../theme";
import { DiffBlock } from "./ui/DiffBlock";
import { parseDiff, wrapDiffRow } from "./ui/diff";
import { PAD, isNarrow } from "./ui/layout";

/** Screen rows used by the approval prompt, the header and the footer. */
const AROUND = 14;

/**
 * The change being approved. One taller than the screen is paged in place,
 * because the wheel goes to Luma while the mouse is captured, so its top could
 * not otherwise be scrolled to.
 */
export function ReviewedDiff({ diff }: { diff: string }) {
  const { stdout } = useStdout();
  const columns = stdout.columns || 80;
  const budget = Math.max(5, (stdout.rows || 24) - AROUND);
  const heights = useMemo(
    () =>
      parseDiff(diff).rows.map(
        (row) => wrapDiffRow(row, Math.max(8, columns - PAD * 2), isNarrow(columns)).length,
      ),
    [diff, columns],
  );
  const [top, setTop] = useState(0);
  const root = useRef<DOMElement>(null);

  /** How many rows from `from` fit on a page; always at least one. */
  const rowsFrom = (from: number) => {
    let used = 0;
    let count = 0;
    while (from + count < heights.length && (count === 0 || used + heights[from + count]! <= budget))
      used += heights[from + count++]!;
    return count;
  };
  let last = heights.length - 1;
  while (last > 0 && last - 1 + rowsFrom(last - 1) >= heights.length) last--;
  const paged = rowsFrom(0) < heights.length;
  const from = paged ? Math.min(top, last) : 0;
  const count = rowsFrom(from);
  const move = (delta: number) => setTop(Math.max(0, Math.min(last, from + delta)));

  useInput((input, key) => {
    if (isTerminalControlInput(input) || !paged) return;
    if (key.pageDown) move(Math.max(1, count - 1));
    else if (key.pageUp) move(-Math.max(1, count - 1));
  });
  useTerminalMouse(root, (event) => {
    if (paged && event.action === "wheel") move(event.wheelDirection === "down" ? 3 : -3);
  });

  return (
    <Box ref={root} flexDirection="column">
      <DiffBlock diff={diff} columns={columns} from={from} count={paged ? count : undefined} />
      {paged ? (
        <Text color={theme.acc}>
          Lines {from + 1}–{from + count} of {heights.length}   wheel or pgup/pgdn
        </Text>
      ) : null}
    </Box>
  );
}
