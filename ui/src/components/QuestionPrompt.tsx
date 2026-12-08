import { Box, Text, useStdout } from "ink";
import type { Key } from "ink";
import { useState } from "react";

import { theme } from "../theme";
import { ChoiceList } from "./ui/ChoiceList";
import { moveIndex } from "./ui/choices";
import { PAD, displayWidth, safeText } from "./ui/layout";

/**
 * Keyboard state for a question's choices. The row after the last choice is the
 * user's own answer, typed into the surrounding input; typing selects it.
 */
export function useQuestionChoices(
  questionId: string | undefined,
  choices: string[],
  typed: string,
) {
  const [picked, setPicked] = useState({ questionId, index: 0 });
  // A new question starts at the top without waiting for an effect.
  const index = picked.questionId === questionId ? picked.index : 0;
  const active = typed.length > 0 ? choices.length : index;

  return {
    active,
    /** The choice Enter would send, if the user has not typed their own. */
    selected: choices[active] as string | undefined,
    highlight(next: number) {
      if (!typed.length) setPicked({ questionId, index: next });
    },
    /** Handles navigation keys. `answer` is set when a number picks a choice. */
    handleKey(input: string, key: Key): { handled: boolean; answer?: string } {
      if (!choices.length || typed.length > 0) return { handled: false };
      if (key.upArrow || key.downArrow) {
        setPicked({
          questionId,
          index: moveIndex(index, key.downArrow ? 1 : -1, choices.length + 1),
        });
        return { handled: true };
      }
      // Numbers type normally once the user's own answer row is selected.
      const number = /^[1-9]$/.test(input) ? Number(input) - 1 : -1;
      if (!key.ctrl && !key.meta && index < choices.length && number >= 0) {
        if (number < choices.length)
          return { handled: true, answer: choices[number] };
        if (number === choices.length) {
          setPicked({ questionId, index: number });
          return { handled: true };
        }
      }
      return { handled: false };
    },
  };
}

/**
 * A question from Luma and its choices. The surrounding input reads the keys,
 * so that typing a different answer keeps working.
 */
export function QuestionPrompt({
  prompt,
  choices,
  active,
  typing,
  onHighlight,
  onChoose,
}: {
  prompt: string;
  choices: string[];
  active: number;
  /** Whether the user has started typing their own answer. */
  typing: boolean;
  onHighlight: (index: number) => void;
  /** A row was clicked. The row after the choices is the user's own answer. */
  onChoose: (index: number) => void;
}) {
  const { stdout } = useStdout();
  const rows = choices.length
    ? [
        ...choices.map((choice, index) => `${index + 1}. ${safeText(choice).replace(/\s+/g, " ")}`),
        typing ? "Your own answer, below" : "Something else (type your own)",
      ]
    : [];
  const highlighted = rows[active] ?? "";
  // List rows are one line each, so a long choice is repeated in full.
  const cut = displayWidth(highlighted) > (stdout.columns || 80) - PAD * 2 - 2;

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold color={theme.acc}>
        {safeText(prompt)}
      </Text>
      {rows.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <ChoiceList
            items={rows.map((label, index) => ({ id: String(index), label }))}
            index={active}
            onIndexChange={onHighlight}
            onActivate={(id) => onChoose(Number(id))}
            active
            keys={false}
          />
          {cut ? (
            <Box marginLeft={2} marginTop={1}>
              <Text color={theme.dim}>{highlighted}</Text>
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}
