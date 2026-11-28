import { Box, Text, useInput } from "ink";
import { useState } from "react";

import { isTerminalControlInput } from "../../hooks/isTerminalControlInput";
import type { AgentRecord } from "../../protocol";
import { theme } from "../../theme";
import { ActionRow } from "../ui/ActionRow";
import { ChoiceList } from "../ui/ChoiceList";
import { KeyHints } from "../ui/KeyHints";
import { safeText } from "../ui/layout";
import { NEW_TEAMMATE, teammateChoices } from "./model";

export type ListAction = "chat" | "settings" | "pause" | "delete";

/** The Teammates, then the selected one's details and what can be done. */
export function TeammateList({
  agents,
  index,
  active,
  onIndexChange,
  onNew,
  onAction,
}: {
  agents: AgentRecord[];
  /** `agents.length` is the row that creates a Teammate. */
  index: number;
  active: boolean;
  onIndexChange: (index: number) => void;
  onNew: () => void;
  onAction: (action: ListAction) => void;
}) {
  const selected = agents[index];
  return (
    <Box flexDirection="column">
      {agents.length === 0 ? (
        <Box marginBottom={1}>
          <Text color={theme.dim}>
            No teammates yet. Press n or choose the row below, or run `luma teammates create
            &lt;name&gt;`.
          </Text>
        </Box>
      ) : null}
      <ChoiceList
        items={teammateChoices(agents)}
        index={index}
        onIndexChange={onIndexChange}
        onActivate={(id) => {
          if (id === NEW_TEAMMATE) onNew();
        }}
        active={active}
        // The actions are below, so the choice must not follow the mouse down.
        hover={false}
      />
      {selected ? (
        <Box flexDirection="column" marginTop={1}>
          <Text>
            <Text bold color={theme.hi}>{safeText(selected.name)}</Text>
            <Text color={theme.dim}>
              {"   "}
              {safeText(selected.description || "No description")}
            </Text>
          </Text>
          <Text color={theme.faint}>
            {selected.kind}, {selected.status.replaceAll("_", " ")}
          </Text>
          <Text color={theme.dim}>
            Skills: {safeText(selected.configuration.skills.join(", ") || "none")}
          </Text>
          <Text color={theme.dim}>
            Workspace: {safeText(selected.configuration.workspace || "default")}
          </Text>
          <Box marginTop={1}>
            <ActionRow
              actions={[
                { id: "chat", label: "chat", keyName: "c" },
                { id: "settings", label: "settings", keyName: "e" },
                { id: "pause", label: selected.status === "paused" ? "resume" : "pause", keyName: "p" },
                ...(selected.id === "agent_global"
                  ? []
                  : [{ id: "delete", label: "delete", keyName: "d" }]),
              ]}
              onAction={(id) => onAction(id as ListAction)}
              active={active}
            />
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}

/**
 * Confirms a deletion. Keeping is highlighted, and `a` and `d` do nothing: `d`
 * is the key that opened this.
 */
export function DeletePrompt({
  name,
  active,
  onDelete,
  onKeep,
}: {
  name: string;
  active: boolean;
  onDelete: () => void;
  onKeep: () => void;
}) {
  const [index, setIndex] = useState(0);
  useInput(
    (input, key) => {
      if (isTerminalControlInput(input) || key.ctrl) return;
      const letter = input.toLowerCase();
      if (key.escape || letter === "n" || input === "1") onKeep();
      else if (letter === "y" || input === "2") onDelete();
    },
    { isActive: active },
  );
  return (
    <Box flexDirection="column">
      <Text bold color={theme.acc}>
        Delete {safeText(name)} and its dependent data? This can't be undone.
      </Text>
      <Box marginTop={1} flexDirection="column">
        <ChoiceList
          items={[
            { id: "keep", label: `1. No, keep ${safeText(name)}` },
            { id: "delete", label: "2. Yes, delete" },
          ]}
          index={index}
          onIndexChange={setIndex}
          onActivate={(id) => (id === "delete" ? onDelete() : onKeep())}
          active={active}
        />
      </Box>
      <Box marginTop={1}>
        <KeyHints hints={["↑↓ move", "enter confirm", "or click"]} />
      </Box>
    </Box>
  );
}
