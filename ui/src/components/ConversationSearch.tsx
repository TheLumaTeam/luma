import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import type { Message } from "../state";
import { theme } from "../theme";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { ChoiceList } from "./ui/ChoiceList";
import { KeyHints } from "./ui/KeyHints";
import { SearchLine } from "./ui/SearchLine";
import { safeText } from "./ui/layout";

const speaker: Partial<Record<Message["role"], string>> = {
  user: "you",
  assistant: "reply",
  preview: "edit",
};

export function ConversationSearch({
  messages,
  onSelect,
  onClose,
}: {
  messages: Message[];
  onSelect: (index: number) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const results = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return [];
    return messages.flatMap((message, index) =>
      message.role === "system"
        ? []
        : message.content.toLocaleLowerCase().includes(needle)
          ? [{ message, index }]
          : [],
    );
  }, [messages, query]);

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

  const count = `${results.length} ${results.length === 1 ? "result" : "results"}`;

  return (
    <Box flexDirection="column">
      <SearchLine value={query} placeholder="Search this conversation" />
      <Box flexDirection="column" marginTop={1}>
        {!query.trim() ? (
          <Text color={theme.dim}>Type to search messages and tool output.</Text>
        ) : results.length === 0 ? (
          <Text color={theme.dim}>No message matches. Try fewer words.</Text>
        ) : (
          <ChoiceList
            items={results.map(({ message }) => ({
              id: message.id,
              label: safeText(message.content).replace(/\s+/g, " ").trim(),
              right: speaker[message.role],
            }))}
            index={selected}
            onIndexChange={setSelected}
            onActivate={(id) => {
              const result = results.find((item) => item.message.id === id);
              if (result) onSelect(result.index);
            }}
            active
          />
        )}
      </Box>
      <Box marginTop={1}>
        <KeyHints
          hints={[...(results.length ? [count] : []), "↑↓ move", "enter jump", "or click"]}
          close={{ label: "esc close", onClose }}
        />
      </Box>
    </Box>
  );
}
