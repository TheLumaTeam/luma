import { Box, Text } from "ink";
import type { DOMElement } from "ink";
import { useRef } from "react";

import { useTerminalMouse } from "../../hooks/useTerminalMouse";
import { theme } from "../../theme";

export type Action = { id: string; label: string; keyName: string };

/** Clickable words, each followed by its key. The owning screen handles keys. */
export function ActionRow({
  actions,
  onAction,
  active,
}: {
  actions: Action[];
  onAction: (id: string) => void;
  active: boolean;
}) {
  const root = useRef<DOMElement>(null);
  const targets = useRef<Array<DOMElement | null>>([]);
  targets.current.length = actions.length;

  useTerminalMouse(root, (event, contains) => {
    if (!active || event.action !== "press" || event.button !== 0) return;
    const action = actions[targets.current.findIndex((element) => contains(element))];
    if (action) onAction(action.id);
  });

  return (
    <Box ref={root} flexDirection="row" flexWrap="wrap" columnGap={3}>
      {actions.map((action, index) => (
        <Box
          key={action.id}
          ref={(element) => {
            targets.current[index] = element;
          }}
        >
          <Text>
            <Text color={theme.acc}>{action.label}</Text>
            <Text color={theme.faint}> {action.keyName}</Text>
          </Text>
        </Box>
      ))}
    </Box>
  );
}
