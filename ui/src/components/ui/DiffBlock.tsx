import { Box, Text } from "ink";
import { useMemo } from "react";

import { theme } from "../../theme";
import { parseDiff, wrapDiffRow } from "./diff";
import type { DiffRow } from "./diff";
import { PAD, isNarrow } from "./layout";

function colors(row: DiffRow): { color?: string; backgroundColor?: string } {
  switch (row.kind) {
    case "add":
      return { color: theme.add, backgroundColor: theme.addbg };
    case "del":
      return { color: theme.rem, backgroundColor: theme.rembg };
    case "ctx":
      return { color: theme.dim, backgroundColor: theme.ctxbg };
    case "gap":
      return { color: theme.faint };
    case "note":
      return { color: row.text.startsWith("…") ? theme.acc : theme.faint };
  }
}

/** A diff with full-width line backgrounds. `columns` is the terminal's width. */
export function DiffBlock({
  diff,
  columns,
  from = 0,
  count = Number.POSITIVE_INFINITY,
}: {
  diff: string;
  columns: number;
  /** The first row to draw, and how many, when the diff is paged. */
  from?: number;
  count?: number;
}) {
  const parsed = useMemo(() => parseDiff(diff), [diff]);
  const width = Math.max(8, columns - PAD * 2);
  const recognised = parsed.added + parsed.removed > 0;

  // Text that is not a diff, such as git saying there is nothing to show.
  if (!recognised)
    return (
      <Text color={theme.tx}>
        {diff.replace(/\r/g, "").replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, " ").trimEnd()}
      </Text>
    );

  return (
    <Box flexDirection="column">
      {parsed.rows.slice(from, from + count).map((row, index) => (
        <Text key={index} {...colors(row)}>
          {wrapDiffRow(row, width, isNarrow(columns)).join("\n")}
        </Text>
      ))}
    </Box>
  );
}
