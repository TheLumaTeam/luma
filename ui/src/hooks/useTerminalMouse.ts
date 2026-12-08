import { measureElement, useInput, useStdin, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useRef } from "react";

import { MOUSE_DISABLE, MOUSE_ENABLE, parseMouseInput, screenOrigin } from "./mouseEvents";
import type { TerminalMouseEvent } from "./mouseEvents";

export type { TerminalMouseEvent };

type MouseHandler = (
  event: TerminalMouseEvent,
  contains: (element: DOMElement | null) => boolean,
) => void;

/**
 * The whole of Ink's output. Screen positions are relative to it, whichever
 * part of the tree is listening.
 */
function outputOf(element: DOMElement): DOMElement {
  let node = element;
  while (node.parentNode) node = node.parentNode;
  return node;
}

let mouseModeUsers = 0;
let disableOnExit: (() => void) | null = null;

function enableMouse(stdout: NodeJS.WriteStream) {
  stdout.write(MOUSE_ENABLE);
  // A crash or process.exit skips React cleanup, and a terminal left reporting
  // the mouse prints garbage and cannot select text.
  disableOnExit = () => stdout.write(MOUSE_DISABLE);
  process.once("exit", disableOnExit);
}

function disableMouse(stdout: NodeJS.WriteStream) {
  stdout.write(MOUSE_DISABLE);
  if (disableOnExit) process.removeListener("exit", disableOnExit);
  disableOnExit = null;
}

/** Enables SGR mouse reporting and translates terminal coordinates into Ink's layout space.
 * Keep Shift-modified mouse gestures reserved for the terminal emulator: users can
 * Shift-drag to select and copy text even while Luma's clickable UI is enabled.
 */
export function useTerminalMouse(
  root: { current: DOMElement | null },
  onMouse: MouseHandler,
) {
  const { isRawModeSupported } = useStdin();
  const { stdout } = useStdout();
  const originRow = useRef(0);
  const requestedLayout = useRef("");
  const handler = useRef(onMouse);
  handler.current = onMouse;

  // Declared before the effects below: reading input puts the terminal in raw
  // mode, and a reply to the cursor query sent before then would be echoed.
  useInput((input) => {
    const cursor = /^\u001B?\[(\d+);(\d+)R$/.exec(input);
    if (cursor) {
      if (root.current)
        originRow.current = screenOrigin(
          Number(cursor[1]),
          measureElement(outputOf(root.current)).height,
          stdout.isTTY ? stdout.rows : Number.POSITIVE_INFINITY,
        );
      return;
    }

    const report = parseMouseInput(input);
    if (!report) return;
    const event = { ...report, y: report.y - originRow.current };

    // Shift is the conventional terminal-emulator escape hatch from mouse
    // reporting. Never turn a text-selection gesture into a Luma click/scroll.
    if (event.shift) return;

    const contains = (element: DOMElement | null) => {
      if (!element) return false;
      let top = 0;
      let left = 0;
      for (
        let node: DOMElement | undefined = element;
        node;
        node = node.parentNode
      ) {
        top += node.yogaNode?.getComputedTop() ?? 0;
        left += node.yogaNode?.getComputedLeft() ?? 0;
      }
      const { width, height } = measureElement(element);
      return (
        event.x >= left &&
        event.x < left + width &&
        event.y >= top &&
        event.y < top + height
      );
    };

    handler.current(event, contains);
  });

  useEffect(() => {
    if (!isRawModeSupported || !stdout.isTTY) return;
    if (mouseModeUsers++ === 0) enableMouse(stdout);
    return () => {
      mouseModeUsers = Math.max(0, mouseModeUsers - 1);
      if (mouseModeUsers === 0) disableMouse(stdout);
    };
  }, [isRawModeSupported, stdout]);

  useEffect(() => {
    // Re-query after mount, resize, or entering the alternate screen buffer.
    if (root.current && stdout.isTTY) {
      const { width, height } = measureElement(outputOf(root.current));
      const layout = `${width}:${height}:${stdout.columns}:${stdout.rows}`;
      if (requestedLayout.current === layout) return;
      requestedLayout.current = layout;
      stdout.write("\u001B[6n");
    }
  });
}
