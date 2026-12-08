import { Box, Text, useInput, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useRef } from "react";

import { isTerminalControlInput } from "../../hooks/isTerminalControlInput";
import { useTerminalMouse } from "../../hooks/useTerminalMouse";
import { theme } from "../../theme";
import { clampIndex, composeRow, moveIndex, windowStart } from "./choices";
import type { Choice } from "./choices";
import { PAD, displayWidth } from "./layout";

/**
 * The one way to choose something. Only Enter or a click activates a row;
 * moving, hovering and scrolling just move the highlight.
 */
export function ChoiceList({
  items,
  index,
  onIndexChange,
  onActivate,
  active,
  maxRows = 10,
  keys = true,
  hover = true,
  wheel = true,
}: {
  items: Choice[];
  index: number;
  onIndexChange: (index: number) => void;
  onActivate: (id: string) => void;
  active: boolean;
  maxRows?: number;
  /** False when the screen around the list reads the keys itself. */
  keys?: boolean;
  /**
   * False when actions sit below the list: moving the mouse down to one would
   * otherwise drag the choice across the rows in between.
   */
  hover?: boolean;
  /** False when the wheel scrolls something else on the same screen. */
  wheel?: boolean;
}) {
  const { stdout } = useStdout();
  const root = useRef<DOMElement>(null);
  const rows = useRef<Array<DOMElement | null>>([]);
  const previousStart = useRef(0);
  const selected = clampIndex(index, items.length);
  // Read through a ref so that keys arriving before the next render still
  // build on one another.
  const current = useRef(selected);
  current.current = selected;

  const start = windowStart(selected, items.length, maxRows, previousStart.current);
  previousStart.current = start;
  const visible = items.slice(start, start + maxRows);
  rows.current.length = visible.length;

  const width = Math.max(1, (stdout.columns || 80) - PAD * 2);
  const labelColumn = items.some((item) => item.note)
    ? Math.min(
        Math.floor(width * 0.45),
        Math.max(0, ...items.map((item) => displayWidth(item.label))) + 3,
      )
    : 0;

  const move = (next: number) => {
    if (next === current.current) return;
    current.current = next;
    onIndexChange(next);
  };
  const activate = (at: number) => {
    const item = items[at];
    if (item) onActivate(item.id);
  };

  useInput(
    (input, key) => {
      if (isTerminalControlInput(input)) return;
      if (key.upArrow) move(moveIndex(current.current, -1, items.length));
      else if (key.downArrow) move(moveIndex(current.current, 1, items.length));
      else if (key.return) activate(clampIndex(current.current, items.length));
    },
    { isActive: active && keys },
  );

  useTerminalMouse(root, (event, contains) => {
    if (!active) return;
    if (event.action === "wheel") {
      if (wheel && contains(root.current))
        move(moveIndex(current.current, event.wheelDirection === "down" ? 3 : -3, items.length));
      return;
    }
    const row = rows.current.findIndex((element) => contains(element));
    if (row < 0) return;
    if (event.action === "move") {
      if (hover) move(start + row);
    }
    else if (event.action === "press" && event.button === 0) {
      move(start + row);
      activate(start + row);
    }
  });

  return (
    <Box ref={root} flexDirection="column">
      {start > 0 ? <Text color={theme.faint}>{"  ↑ more"}</Text> : null}
      {visible.map((item, offset) => {
        const highlighted = start + offset === selected;
        const row = composeRow(item, Math.max(0, width - 2), highlighted, labelColumn);
        return (
          <Box
            key={item.id}
            ref={(element) => {
              rows.current[offset] = element;
            }}
          >
            <Text backgroundColor={highlighted ? theme.sel : undefined} wrap="truncate">
              <Text bold color={theme.acc}>
                {highlighted ? "❯ " : "  "}
              </Text>
              <Text bold={highlighted} color={highlighted ? theme.hi : theme.tx}>
                {row.label}
              </Text>
              <Text color={theme.dim}>{row.note}</Text>
              <Text color={highlighted ? theme.dim : theme.faint}>{row.right}</Text>
            </Text>
          </Box>
        );
      })}
      {start + visible.length < items.length ? (
        <Text color={theme.faint}>{"  ↓ more"}</Text>
      ) : null}
    </Box>
  );
}
