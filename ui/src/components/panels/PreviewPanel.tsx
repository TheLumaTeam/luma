import { Box, Text, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useRef } from "react";

import { useTerminalMouse } from "../../hooks/useTerminalMouse";
import { theme } from "../../theme";
import { DiffBlock } from "../ui/DiffBlock";
import { parseDiff } from "../ui/diff";
import { safeText } from "../ui/layout";
import { GIT_VIEWS } from "./keys";

export const PAGE = 14;

/** The Git view switcher: one row of names, each with its key. */
export function GitViews({ view, onChoose }: { view: string; onChoose: (id: string) => void }) {
  const root = useRef<DOMElement>(null);
  const targets = useRef<Array<DOMElement | null>>([]);
  useTerminalMouse(root, (event, contains) => {
    if (event.action !== "press" || event.button !== 0) return;
    const chosen = GIT_VIEWS[targets.current.findIndex((element) => contains(element))];
    if (chosen) onChoose(chosen.id);
  });
  return (
    <Box ref={root} flexDirection="row" flexWrap="wrap" columnGap={3} marginBottom={1}>
      {GIT_VIEWS.map((item, index) => {
        const current =
          item.id === view || (item.id === "diff_selected" && view.startsWith("diff:"));
        return (
          <Box key={item.id} ref={(element) => { targets.current[index] = element; }}>
            <Text>
              <Text color={theme.faint}>{item.keyName} </Text>
              <Text bold={current} color={current ? theme.hi : theme.acc}>{item.label}</Text>
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}

/** How many rows a preview has: diff rows for a diff, otherwise text lines. */
export function previewLength(text: string, isDiff: boolean): number {
  if (isDiff) {
    const parsed = parseDiff(text);
    if (parsed.added + parsed.removed > 0) return parsed.rows.length;
  }
  return text.split("\n").length;
}

/** One page of text or of a diff. */
export function PagedOutput({ text, offset, isDiff }: { text: string; offset: number; isDiff: boolean }) {
  const { stdout } = useStdout();
  const total = previewLength(text, isDiff);
  const parsed = isDiff ? parseDiff(text) : null;
  return (
    <Box flexDirection="column">
      {parsed && parsed.added + parsed.removed > 0 ? (
        <DiffBlock diff={text} columns={stdout.columns || 80} from={offset} count={PAGE} />
      ) : (
        <Text color={theme.tx}>
          {safeText(text.split("\n").slice(offset, offset + PAGE).join("\n"))}
        </Text>
      )}
      {total > PAGE ? (
        <Text color={theme.faint}>
          Lines {offset + 1}–{Math.min(offset + PAGE, total)} of {total}   pgup/pgdn
        </Text>
      ) : null}
    </Box>
  );
}
