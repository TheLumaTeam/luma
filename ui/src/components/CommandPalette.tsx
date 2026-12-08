import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import type { CommandDescriptor } from "../protocol";
import { theme } from "../theme";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { ChoiceList } from "./ui/ChoiceList";
import { KeyHints } from "./ui/KeyHints";
import { SearchLine } from "./ui/SearchLine";

function fuzzyScore(value: string, query: string): number | null {
  const candidate = value.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  if (candidate === needle) return 1_000;
  if (candidate.startsWith(needle))
    return 800 - (candidate.length - needle.length);
  const substring = candidate.indexOf(needle);
  if (substring >= 0) return 500 - substring;
  let cursor = 0;
  let previous = -2;
  let score = 0;
  for (const character of needle) {
    const index = candidate.indexOf(character, cursor);
    if (index < 0) return null;
    score += index === previous + 1 ? 12 : Math.max(1, 8 - (index - cursor));
    if (index === 0 || /[^a-z0-9]/.test(candidate[index - 1] ?? "")) score += 8;
    previous = index;
    cursor = index + 1;
  }
  return score;
}

export function CommandPalette({
  commands,
  onSelect,
  onClose,
}: {
  commands: CommandDescriptor[];
  onSelect: (command: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const filtered = useMemo(
    () =>
      commands
        .map((item) => ({
          item,
          score: Math.max(
            fuzzyScore(item.command, query) ?? -1,
            fuzzyScore(item.description, query) ?? -1,
            fuzzyScore(item.category, query) ?? -1,
            fuzzyScore(item.id.replace(/[-_]/g, " "), query) ?? -1,
          ),
        }))
        .filter((entry) => entry.score >= 0)
        .sort(
          (left, right) =>
            right.score - left.score ||
            left.item.category.localeCompare(right.item.category),
        )
        .map((entry) => entry.item),
    [commands, query],
  );

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow || key.downArrow || key.return || key.tab) return;
    if (key.backspace || key.delete) {
      setQuery((value) => value.slice(0, -1));
      setSelected(0);
      return;
    }
    if (!key.ctrl && !key.meta && input) {
      setQuery((value) => value + input);
      setSelected(0);
    }
  });

  return (
    <Box flexDirection="column">
      <SearchLine value={query} placeholder="Search commands" />
      <Box flexDirection="column" marginTop={1}>
        {filtered.length === 0 ? (
          <Text color={theme.dim}>No command matches. Delete some text to see more.</Text>
        ) : (
          <ChoiceList
            items={filtered.map((item) => ({
              id: item.id,
              label: item.command,
              note: item.description,
              right: item.shortcut ?? undefined,
            }))}
            index={selected}
            onIndexChange={setSelected}
            onActivate={(id) => {
              const command = filtered.find((item) => item.id === id);
              if (command) onSelect(command.command);
            }}
            active
          />
        )}
      </Box>
      <Box marginTop={1}>
        <KeyHints
          hints={["type to filter", "↑↓ move", "enter open", "or click"]}
          close={{ label: "esc close", onClose }}
        />
      </Box>
    </Box>
  );
}
