import { Box } from "ink";
import type { ReactNode } from "react";

/**
 * The transcript's area. On a full screen it takes the room that is left and
 * keeps the end in view, cutting whole rows from the top. Its content must not
 * shrink: Yoga would squeeze rows into one another, silently dropping lines of
 * a diff.
 */
export function Viewport({ fill, children }: { fill: boolean; children: ReactNode }) {
  return (
    <Box
      flexDirection="column"
      justifyContent="flex-end"
      width="100%"
      flexGrow={fill ? 1 : 0}
      flexShrink={fill ? 1 : 0}
      flexBasis={fill ? 0 : undefined}
      minHeight={0}
      overflow={fill ? "hidden" : "visible"}
    >
      {/* Growing keeps short content at the top. */}
      <Box flexDirection="column" flexGrow={1} flexShrink={0}>
        {children}
      </Box>
    </Box>
  );
}
