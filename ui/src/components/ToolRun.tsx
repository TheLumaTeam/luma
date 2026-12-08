import { Box, Text, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useRef, useState } from "react";

import { useTerminalMouse } from "../hooks/useTerminalMouse";
import type { Message, ToolInfo } from "../state";
import { theme } from "../theme";
import { runSummary, toolLine } from "../transcript";
import { DiffBlock } from "./ui/DiffBlock";

/** Whole seconds since `startedAt`, redrawn once a second. */
function useElapsedSeconds(startedAt: number | null): number | null {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? null : Math.max(0, Math.floor((now - startedAt) / 1_000));
}

function ToolLine({ tool }: { tool: ToolInfo }) {
  const seconds = useElapsedSeconds(tool.running ? tool.startedAt : null);
  return (
    <Box flexDirection="row">
      <Box flexShrink={1}>
        <Text wrap="truncate" bold={tool.running} color={tool.running ? theme.hi : theme.dim}>
          {toolLine(tool)}
        </Text>
      </Box>
      {seconds === null ? null : (
        <Box flexShrink={0} marginLeft={3}>
          <Text color={theme.faint}>{seconds}s</Text>
        </Box>
      )}
    </Box>
  );
}

/**
 * A run of consecutive tool calls. Several finished calls fold into one
 * summary line; a click or Ctrl+O opens them again.
 */
export function ToolRun({
  tools,
  expanded,
  onToggle,
  live = false,
  active = true,
}: {
  tools: Message[];
  expanded: boolean;
  onToggle: () => void;
  /** More calls may still join this run. */
  live?: boolean;
  /** Whether clicks count. */
  active?: boolean;
}) {
  const { stdout } = useStdout();
  const calls = tools.flatMap((message) =>
    message.tool ? [{ id: message.id, tool: message.tool }] : [],
  );
  const running = calls.some((call) => call.tool.running);
  const folds = calls.length > 1 && !running && !live;
  const root = useRef<DOMElement>(null);
  const trigger = useRef<DOMElement>(null);

  useTerminalMouse(root, (event, contains) => {
    if (active && event.action === "press" && event.button === 0 && contains(trigger.current))
      onToggle();
  });

  const list = !folds || expanded;
  return (
    <Box ref={root} flexDirection="column" marginTop={1}>
      {folds ? (
        <Box ref={trigger}>
          <Text wrap="truncate" color={theme.dim}>
            {expanded ? "▾" : "▸"} {runSummary(calls.map((call) => call.tool))}
            <Text color={theme.faint}>{"   ctrl+o"}</Text>
          </Text>
        </Box>
      ) : null}
      {list ? (
        // A single call has no summary, so the line itself is the trigger.
        <Box ref={folds ? undefined : trigger} flexDirection="column" marginLeft={folds ? 2 : 0}>
          {calls.map((call) => (
            <Box key={call.id} flexDirection="column">
              <ToolLine tool={call.tool} />
              {expanded && call.tool.diff ? (
                <DiffBlock diff={call.tool.diff} columns={(stdout.columns || 80) - (folds ? 2 : 0)} />
              ) : null}
            </Box>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}
