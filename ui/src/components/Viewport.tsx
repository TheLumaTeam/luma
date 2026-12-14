import { Box, measureElement } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useRef, type ReactNode } from "react";

import type { UiState } from "../state";

/**
 * Whether the chat may take the full screen. A full screen has no scrollback
 * and a fixed height. Panels can occupy the bottom of the screen while the
 * transcript keeps the remaining space; approvals and questions still use
 * the normal screen because they need their full details visible.
 */
export function fillsScreen({
  fullScreen,
  confirmation,
  question,
}: {
  fullScreen: boolean;
  confirmation: UiState["confirmation"];
  question: UiState["question"];
}): boolean {
  return fullScreen && !confirmation && !question;
}

export type ViewportSize = { view: number; content: number };

/**
 * The transcript's area. On a full screen it takes the room that is left and
 * keeps the end in view, cutting whole rows from the top. Its content must not
 * shrink: Yoga would squeeze rows into one another, silently dropping lines of
 * a diff.
 *
 * `scroll` moves the window up by that many lines from the end. `onMeasure`
 * reports the window's and the content's height, which the owner needs to
 * keep `scroll` in range and to page by a screenful.
 */
export function Viewport({
  fill,
  scroll = 0,
  onMeasure,
  children,
}: {
  fill: boolean;
  scroll?: number;
  onMeasure?: (size: ViewportSize) => void;
  children: ReactNode;
}) {
  const outer = useRef<DOMElement>(null);
  const inner = useRef<DOMElement>(null);
  useEffect(() => {
    if (!fill || !onMeasure || !outer.current || !inner.current) return;
    onMeasure({
      view: measureElement(outer.current).height,
      content: measureElement(inner.current).height,
    });
  });
  return (
    <Box
      ref={outer}
      flexDirection="column"
      justifyContent="flex-end"
      width="100%"
      flexGrow={fill ? 1 : 0}
      flexShrink={fill ? 1 : 0}
      flexBasis={fill ? 0 : undefined}
      minHeight={0}
      overflow={fill ? "hidden" : "visible"}
    >
      {/* Growing keeps short content at the top. A negative bottom margin
          slides the content down, so the lines at its end leave the window. */}
      <Box
        ref={inner}
        flexDirection="column"
        flexGrow={1}
        flexShrink={0}
        marginBottom={fill && scroll > 0 ? -scroll : 0}
      >
        {children}
      </Box>
    </Box>
  );
}
