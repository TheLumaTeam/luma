import { Box, Text, useInput } from "ink";
import { useState } from "react";

import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { theme } from "../theme";
import { ChoiceList } from "./ui/ChoiceList";
import { KeyHints } from "./ui/KeyHints";

/** Asks before leaving. Enter and Y leave, as they always have. */
export function ExitPrompt({
  title,
  onExit,
  onStay,
}: {
  title: string;
  onExit: () => void;
  onStay: () => void;
}) {
  const [index, setIndex] = useState(0);

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    const letter = input.toLowerCase();
    if (((key.ctrl || key.meta) && letter === "c") || key.escape || letter === "n") onStay();
    else if (letter === "y") onExit();
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color={theme.acc}>
        {title}
      </Text>
      <Box marginTop={1} flexDirection="column">
        <ChoiceList
          items={[
            { id: "exit", label: "Yes, exit" },
            { id: "stay", label: "Keep working" },
          ]}
          index={index}
          onIndexChange={setIndex}
          onActivate={(id) => (id === "exit" ? onExit() : onStay())}
          active
        />
      </Box>
      <Box marginTop={1}>
        <KeyHints hints={["↑↓ move", "enter confirm", "y exit", "n keep working"]} />
      </Box>
    </Box>
  );
}
