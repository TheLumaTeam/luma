import { Box, Text } from "ink";

import { theme } from "../../theme";
import { displayWidth, fit, safeText } from "../ui/layout";
import type { PanelId, PanelRecord } from "./keys";
import { PagedOutput } from "./PreviewPanel";
import { fieldLines } from "./records";

function Columns({ rows }: { rows: Array<[string, string]> }) {
  const width = Math.min(24, Math.max(0, ...rows.map(([name]) => displayWidth(name)))) + 3;
  return (
    <Box flexDirection="column">
      {rows.map(([name, value], index) => (
        <Box key={`${index}-${name}`} flexDirection="row">
          <Box flexShrink={0}>
            <Text color={theme.dim}>{fit(name, width)}</Text>
          </Box>
          <Text color={theme.tx}>{value}</Text>
        </Box>
      ))}
    </Box>
  );
}

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const text = (value: unknown, fallback: string) =>
  typeof value === "string" && value.length > 0 ? safeText(value) : fallback;

function Monitor({ records }: { records: PanelRecord[] }) {
  const agents = records.filter((record) => typeof record.agent_id === "string" && typeof record.name === "string");
  const tasks = records.filter((record) => typeof record.task_id === "string");
  const metric = (record: PanelRecord) =>
    record.metrics && typeof record.metrics === "object" ? (record.metrics as PanelRecord) : {};
  const sum = (key: string) => agents.reduce((total, agent) => total + number(metric(agent)[key]), 0);
  const counts = tasks.reduce<Record<string, number>>((all, task) => {
    const status = text(task.status, "unknown");
    all[status] = (all[status] ?? 0) + 1;
    return all;
  }, {});
  const summary = Object.entries(counts).map(([status, n]) => `${n} ${status}`).join(", ");
  return (
    <Box flexDirection="column">
      <Columns
        rows={[
          ["Agents", String(agents.length)],
          ["Tasks", `${tasks.length}${summary ? ` (${summary})` : ""}`],
          ["Tokens", `${sum("total_tokens").toLocaleString()} (${sum("prompt_tokens").toLocaleString()} in, ${sum("completion_tokens").toLocaleString()} out)`],
          ["Tools", `${sum("tools_started")} started, ${sum("tools_finished")} finished, ${sum("tool_failures")} failed`],
        ]}
      />
      {agents.length > 0 ? (
        <Box marginTop={1} flexDirection="column">
          <Columns
            rows={agents.slice(0, 8).map((agent): [string, string] => [
              text(agent.name, "Unnamed agent"),
              `${text(agent.status, "unknown")}, ${number(metric(agent).total_tokens).toLocaleString()} tokens, ${number(metric(agent).tools_finished)} tools`,
            ])}
          />
        </Box>
      ) : null}
      {tasks.length > 0 ? (
        <Box marginTop={1} flexDirection="column">
          <Columns
            rows={tasks.slice(0, 8).map((task): [string, string] => [
              text(task.title, String(task.task_id).slice(0, 8)),
              `${text(task.status, "unknown")}, ${number(metric(task).total_tokens).toLocaleString()} tokens`,
            ])}
          />
        </Box>
      ) : null}
    </Box>
  );
}

/** Read-only output: two aligned columns, or plain text. */
export function InfoPanel({
  id,
  output,
  records,
  offset,
}: {
  id: PanelId;
  output: string;
  records: PanelRecord[];
  offset: number;
}) {
  if (id === "monitor" && records.length > 0) return <Monitor records={records} />;
  if (records.length > 0)
    return (
      <Box flexDirection="column">
        {records.map((record, index) => (
          <Box key={index} flexDirection="column" marginTop={index ? 1 : 0}>
            <Columns
              rows={fieldLines(record).map((line): [string, string] => {
                const split = line.indexOf(": ");
                return split > 0 && !line.startsWith(" ")
                  ? [line.slice(0, split), safeText(line.slice(split + 2))]
                  : ["", safeText(line)];
              })}
            />
          </Box>
        ))}
      </Box>
    );
  if (id === "status" || id === "workspace") {
    const lines = safeText(output).split("\n");
    const pairs = lines.filter((line) => /^[^:]{1,24}: /.test(line));
    return (
      <Box flexDirection="column">
        {lines.filter((line) => !pairs.includes(line)).map((line, index) => (
          <Text key={index} color={theme.tx}>{line}</Text>
        ))}
        <Columns
          rows={pairs.map((line): [string, string] => {
            const split = line.indexOf(": ");
            return [line.slice(0, split), line.slice(split + 2)];
          })}
        />
      </Box>
    );
  }
  return <PagedOutput text={output} offset={offset} isDiff={false} />;
}
