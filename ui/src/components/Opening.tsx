import { Box, Text } from "ink";
import type { DOMElement } from "ink";
import { useRef } from "react";

import { useTerminalMouse } from "../hooks/useTerminalMouse";
import { theme } from "../theme";
import { openingLines } from "./openingLines";
import type { OpeningDetails } from "./openingLines";
import { safeText } from "./ui/layout";

/** The first screen: where you are, and where you left off. */
export function Opening({
  active,
  onReopen,
  ...details
}: OpeningDetails & { active: boolean; onReopen: (id: string) => void }) {
  const root = useRef<DOMElement>(null);
  const reopen = useRef<DOMElement>(null);
  const [path, ...rest] = openingLines(details).map((line) =>
    safeText(line).replace(/\s+/g, " "),
  );
  const { last } = details;

  useTerminalMouse(root, (event, contains) => {
    if (active && last && event.action === "press" && event.button === 0 && contains(reopen.current))
      onReopen(last.id);
  });

  return (
    <Box ref={root} flexDirection="column" marginTop={1}>
      <Text bold color={theme.hi} wrap="truncate-middle">
        {path}
      </Text>
      {rest.map((line, index) => {
        const isLast = last !== undefined && index === rest.length - 1;
        return (
          <Box key={line} marginTop={1} flexDirection="row" columnGap={3}>
            <Box flexShrink={1}>
              <Text color={theme.dim} wrap={isLast ? "truncate" : "wrap"}>
                {line}
              </Text>
            </Box>
            {isLast ? (
              <Box ref={reopen} flexShrink={0}>
                <Text color={theme.acc}>reopen</Text>
              </Box>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}
