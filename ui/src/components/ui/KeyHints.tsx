import { Box, Text, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useRef } from "react";

import { useTerminalMouse } from "../../hooks/useTerminalMouse";
import { theme } from "../../theme";
import { PAD, displayWidth } from "./layout";

const SEPARATOR = "   ";

/**
 * One faint line of keys for the current screen. Hints that do not fit are
 * dropped from the end; the way out always stays, and can be clicked.
 */
export function KeyHints({
  hints,
  close,
  used = 0,
}: {
  hints: string[];
  /** Columns taken by whatever shares the line. */
  used?: number;
  close?: { label: "esc close" | "esc back"; onClose: () => void };
}) {
  const { stdout } = useStdout();
  const root = useRef<DOMElement>(null);
  const closeTarget = useRef<DOMElement>(null);

  useTerminalMouse(root, (event, contains) => {
    if (event.action === "press" && event.button === 0 && contains(closeTarget.current))
      close?.onClose();
  });

  const room =
    (stdout.columns || 80) - PAD * 2 - used - (close ? displayWidth(close.label) : 0);
  let shown = "";
  for (const hint of hints) {
    const next = shown ? shown + SEPARATOR + hint : hint;
    if (displayWidth(next) + (close ? SEPARATOR.length : 0) > room) break;
    shown = next;
  }

  return (
    <Box ref={root} flexDirection="row">
      {shown ? <Text color={theme.faint}>{shown + (close ? SEPARATOR : "")}</Text> : null}
      {close ? (
        <Box ref={closeTarget}>
          <Text color={theme.faint}>{close.label}</Text>
        </Box>
      ) : null}
    </Box>
  );
}
