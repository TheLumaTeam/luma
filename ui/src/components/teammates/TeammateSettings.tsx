import { Box, Text, useStdout } from "ink";

import type { AgentRecord } from "../../protocol";
import { theme } from "../../theme";
import { ActionRow } from "../ui/ActionRow";
import { ChoiceList } from "../ui/ChoiceList";
import { clampIndex } from "../ui/choices";
import { KeyHints } from "../ui/KeyHints";
import { isNarrow, safeText } from "../ui/layout";
import type { SettingId } from "./model";

const onOff = (value: boolean) => (value ? "on" : "off");

export function settingRows(agent: AgentRecord) {
  const { configuration } = agent;
  return [
    { id: "personality", key: "1", name: "Personality", value: configuration.system_prompt || "Not configured" },
    { id: "workspace", key: "2", name: "Workspace", value: configuration.workspace || "Default workspace" },
    { id: "skills", key: "3", name: "Skills", value: configuration.skills.join(", ") || "None" },
    { id: "mascot", key: "4", name: "Mascot", value: configuration.mascot || "Auto" },
    { id: "network", key: "5", name: "Internet access and web search", value: onOff(configuration.network_access ?? true) },
    { id: "global", key: "g", name: "Global skills, memory and connectors", value: onOff(configuration.use_global_context) },
  ] satisfies Array<{ id: SettingId; key: string; name: string; value: string }>;
}

export function TeammateSettings({
  agent,
  index,
  active,
  editing,
  editValue,
  onIndexChange,
  onChoose,
  onSave,
  onCancel,
}: {
  agent: AgentRecord;
  index: number;
  active: boolean;
  editing: SettingId | null;
  editValue: string;
  onIndexChange: (index: number) => void;
  onChoose: (id: SettingId) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { stdout } = useStdout();
  const narrow = isNarrow(stdout.columns || 80);
  const rows = settingRows(agent);
  if (editing) {
    return (
      <Box flexDirection="column">
        <Text color={theme.dim}>{rows.find((row) => row.id === editing)?.name}</Text>
        <Text color={theme.hi}>
          {editValue}
          <Text color={theme.acc}>█</Text>
        </Text>
        <Box marginTop={1}>
          <ActionRow
            actions={[
              { id: "save", label: "save", keyName: "enter" },
              { id: "cancel", label: "cancel", keyName: "esc" },
            ]}
            onAction={(id) => (id === "save" ? onSave() : onCancel())}
            active={active}
          />
        </Box>
      </Box>
    );
  }
  const current = rows[clampIndex(index, rows.length)]!;
  return (
    <Box flexDirection="column">
      <ChoiceList
        items={rows.map((row) => {
          const value = safeText(row.value).replace(/\s+/g, " ");
          // A switch's state outlasts the note column on a narrow screen.
          const state = narrow && (row.id === "network" || row.id === "global");
          return {
            id: row.id,
            label: `${row.key}  ${row.name}`,
            ...(state ? { right: value } : { note: value }),
          };
        })}
        index={index}
        onIndexChange={onIndexChange}
        onActivate={(id) => onChoose(id as SettingId)}
        active={active}
      />
      {/* Rows are one line each, so the highlighted value is also shown whole. */}
      <Box marginTop={1} marginLeft={2} flexDirection="column">
        <Text color={theme.faint}>{current.name}</Text>
        <Text color={theme.dim}>{safeText(current.value)}</Text>
      </Box>
      <Box marginTop={1}>
        <KeyHints hints={["↑↓ move", "enter, 1–5 or g changes", "or click"]} />
      </Box>
    </Box>
  );
}
