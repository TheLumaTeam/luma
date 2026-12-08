import { Box, Text } from "ink";

import { theme } from "../../theme";
import { safeText } from "../ui/layout";
import { approvalArguments, fieldLines } from "./records";
import type { PanelId, PanelRecord } from "./keys";

function TaskProgress({ record }: { record: PanelRecord }) {
  const checkpoint =
    record.checkpoint && typeof record.checkpoint === "object"
      ? (record.checkpoint as PanelRecord)
      : null;
  const plan = typeof checkpoint?.plan === "string" ? checkpoint.plan : null;
  const completed = Array.isArray(checkpoint?.completed_actions)
    ? checkpoint.completed_actions.filter((item): item is string => typeof item === "string")
    : [];
  if (!plan && completed.length === 0) return null;
  return (
    <Box flexDirection="column" marginBottom={1}>
      {plan ? (
        <Text color={theme.tx}>
          Plan, {checkpoint?.plan_approved === true ? "approved" : "awaiting approval"}:{"\n"}
          {safeText(plan)}
        </Text>
      ) : null}
      <Text color={theme.dim}>Completed actions: {completed.length}</Text>
      {completed.slice(-8).map((action, index) => (
        <Text key={`${index}-${action}`} color={theme.dim}>
          {"  "}
          {safeText(action)}
        </Text>
      ))}
    </Box>
  );
}

/** Everything known about the selected record. */
export function RecordDetail({ id, record }: { id: PanelId; record: PanelRecord }) {
  const lines =
    id === "approvals"
      ? [
          `tool: ${safeText(String(record.tool ?? "unknown"))}`,
          ...approvalArguments(String(record.arguments ?? "")),
        ]
      : fieldLines(record).map(safeText);
  const rest = id === "approvals" ? fieldLines(record, ["tool", "arguments", "id", "status"]) : [];
  return (
    <Box flexDirection="column" marginTop={1} marginLeft={2}>
      {id === "tasks" ? <TaskProgress record={record} /> : null}
      <Text color={id === "approvals" ? theme.tx : theme.dim}>{lines.join("\n")}</Text>
      {rest.length > 0 ? <Text color={theme.faint}>{rest.map(safeText).join("\n")}</Text> : null}
    </Box>
  );
}
