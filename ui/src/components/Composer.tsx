import { Box, Text, useInput } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useRef, useState } from "react";

import { theme } from "../theme";

import type { Status } from "../state";
import type { ChatAttachment } from "../../../shared/attachments";
import type { CommandDescriptor } from "../protocol";
import { Markdown } from "./Markdown";
import { QuestionPrompt, useQuestionChoices } from "./QuestionPrompt";
import { ChoiceList } from "./ui/ChoiceList";
import { clampIndex, moveIndex } from "./ui/choices";
import { KeyHints } from "./ui/KeyHints";
import { safeText } from "./ui/layout";
import { useTerminalMouse } from "../hooks/useTerminalMouse";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

type Props = {
  status: Status;
  /** A cancel is on its way; the core would still refuse a new prompt. */
  cancelPending: boolean;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onOpenModelPicker: () => void;
  autoMode: boolean;
  onAttach: () => void;
  attachments: ChatAttachment[];
  attachmentMode: boolean;
  attachmentError: string;
  onCancelAttachment: () => void;
  onRemoveAttachment: (index: number) => void;
  confirmation: { name: string; input: string } | null;
  onConfirm: (allowed: boolean) => void;
  question: { question_id: string; prompt: string; choices: string[] } | null;
  onAnswer: (questionId: string, answer: string) => void;
  onCancelQuestion: () => void;
  onCancelRequest: () => void;
  disabled?: boolean;
  commands: CommandDescriptor[];
};

export function Composer({
  status,
  cancelPending,
  value,
  onChange,
  onSubmit,
  onOpenModelPicker,
  autoMode,
  onAttach,
  attachments,
  attachmentMode,
  attachmentError,
  onCancelAttachment,
  onRemoveAttachment,
  confirmation,
  onConfirm,
  question,
  onAnswer,
  onCancelQuestion,
  onCancelRequest,
  disabled = false,
  commands,
}: Props) {
  const [cursor, setCursor] = useState(value.length);
  const [selectedSuggestion, setSelectedSuggestion] = useState(0);
  const rootElement = useRef<DOMElement>(null);
  const inputElement = useRef<DOMElement>(null);
  const approveElement = useRef<DOMElement>(null);
  const rejectElement = useRef<DOMElement>(null);
  const stopElement = useRef<DOMElement>(null);
  const attachElement = useRef<DOMElement>(null);
  const questionChoiceElements = useRef<Array<DOMElement | null>>([]);
  const attachmentElements = useRef<Array<DOMElement | null>>([]);
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const lastValue = useRef(value);
  const questionChoices = useQuestionChoices(
    question?.question_id,
    question?.choices ?? [],
    value,
  );
  const changeValue = (next: string) => {
    if (next === value) return;
    undoStack.current.push(value);
    if (undoStack.current.length > 100) undoStack.current.shift();
    redoStack.current = [];
    lastValue.current = next;
    onChange(next);
  };
  const commandPrefix = value.slice(0, cursor);
  const suggestions =
    !question && commandPrefix.startsWith("/")
      ? commands
          .filter(({ command }) =>
            command.startsWith(commandPrefix.toLowerCase()),
          )
          .map(({ command, description }) => [command, description] as const)
      : [];
  const busy =
    status === "thinking" ||
    status === "working" ||
    status === "streaming" ||
    status === "waiting" ||
    status === "cancelling";
  const highlighted = clampIndex(selectedSuggestion, suggestions.length);

  const complete = (command: string) => {
    changeValue(`${command} `);
    setCursor(command.length + 1);
  };

  useTerminalMouse(rootElement, (event, contains) => {
    if (event.action !== "press" || event.button !== 0 || disabled) return;
    if (confirmation && contains(approveElement.current)) {
      onConfirm(true);
      return;
    }
    if (confirmation && contains(rejectElement.current)) {
      onConfirm(false);
      return;
    }
    if (question) {
      const choiceIndex = questionChoiceElements.current.findIndex((element) => contains(element));
      if (choiceIndex >= 0 && question.choices[choiceIndex]) {
        onAnswer(question.question_id, question.choices[choiceIndex]!);
        return;
      }
      // The row after the choices means "I'll type it".
      if (choiceIndex >= 0) return;
    }
    const attachmentIndex = attachmentElements.current.findIndex((element) => contains(element));
    if (attachmentIndex >= 0) {
      onRemoveAttachment(attachmentIndex);
      return;
    }
    if (contains(stopElement.current)) {
      onCancelRequest();
      return;
    }
    if (contains(attachElement.current)) {
      onAttach();
      return;
    }
    if (contains(inputElement.current)) setCursor(value.length);
  });

  // Keep the insertion point in sync when the parent clears the prompt after submit.
  useEffect(() => {
    if (value.length === 0) {
      setCursor(0);
      undoStack.current = [];
      redoStack.current = [];
      lastValue.current = "";
    } else if (lastValue.current !== value) {
      setCursor(value.length);
      lastValue.current = value;
    }
  }, [value]);

  useEffect(() => {
    setSelectedSuggestion(0);
  }, [commandPrefix]);

  useInput(
    (input, key) => {
      if (disabled) return;
      if (isTerminalControlInput(input)) return;
      if (attachmentMode && key.escape) {
        onCancelAttachment();
        return;
      }
      if (key.escape || ((key.ctrl || key.meta) && input.toLowerCase() === "c")) {
        if (value.length > 0) {
          changeValue("");
          setCursor(0);
          return;
        }
      }
      if (question) {
        if (
          ((key.ctrl || key.meta) && input.toLowerCase() === "c") ||
          key.escape
        ) {
          onCancelQuestion();
          return;
        }
        if (key.return) {
          const answer = value.trim() ? value : questionChoices.selected;
          if (answer) onAnswer(question.question_id, answer);
          return;
        }
        const choice = questionChoices.handleKey(input, key);
        if (choice.answer) onAnswer(question.question_id, choice.answer);
        if (choice.handled) return;
      }
      if (
        !confirmation &&
        !question &&
        (status === "thinking" ||
          status === "working" ||
          status === "streaming" ||
          status === "waiting") &&
        (key.escape || ((key.ctrl || key.meta) && input.toLowerCase() === "c"))
      ) {
        onCancelRequest();
        return;
      }
      if (
        (key.ctrl || key.meta) &&
        input.toLowerCase() === "x" &&
        attachments.length > 0
      ) {
        onRemoveAttachment(attachments.length - 1);
        return;
      }
      if (confirmation) {
        if (input.toLowerCase() === "y" || key.return) onConfirm(true);
        else if (input.toLowerCase() === "n" || key.escape) onConfirm(false);
        else if ((key.ctrl || key.meta) && input.toLowerCase() === "c")
          onCancelRequest();
        return;
      }
      if ((key.ctrl || key.meta) && input.toLowerCase() === "z") {
        const source = key.shift ? redoStack : undoStack;
        const destination = key.shift ? undoStack : redoStack;
        const previous = source.current.pop();
        if (previous !== undefined) {
          destination.current.push(value);
          lastValue.current = previous;
          onChange(previous);
          setCursor(previous.length);
        }
        return;
      }
      if (key.ctrl && input.toLowerCase() === "g") {
        onOpenModelPicker();
        return;
      }
      if (key.tab && suggestions.length > 0) {
        const suggestion = suggestions[highlighted]?.[0];
        if (!suggestion) return;
        const replacementStart = cursor - commandPrefix.length;
        onChange(
          value.slice(0, replacementStart) + suggestion + value.slice(cursor),
        );
        setCursor(replacementStart + suggestion.length);
        setSelectedSuggestion(0);
        return;
      }
      if ((key.upArrow || key.downArrow) && !key.ctrl && !key.meta && suggestions.length > 0) {
        setSelectedSuggestion((index) =>
          moveIndex(index, key.downArrow ? 1 : -1, suggestions.length),
        );
        return;
      }
      if (key.return) {
        if (key.shift) {
          changeValue(value.slice(0, cursor) + "\n" + value.slice(cursor));
          setCursor(cursor + 1);
          return;
        }
        // A half-typed command is completed; a whole one is sent.
        const typed = value.trim().toLowerCase();
        const suggestion = suggestions[highlighted]?.[0];
        if (suggestion && !commands.some(({ command }) => command === typed)) {
          complete(suggestion);
          return;
        }
        if (!cancelPending) onSubmit();
        return;
      }

      // Most macOS terminals send DEL (\x7f) for the physical Backspace key.
      // Ink exposes that byte as `delete`, while Ctrl+H is `backspace`.
      // Treat both as backward deletion; the forward Delete key is less common
      // and otherwise makes Backspace appear completely broken at end-of-line.
      if (key.backspace || key.delete) {
        if (cursor > 0) {
          changeValue(value.slice(0, cursor - 1) + value.slice(cursor));
          setCursor(cursor - 1);
          setSelectedSuggestion(0);
        }
        return;
      }

      if (key.leftArrow) {
        setCursor((position) => Math.max(0, position - 1));
        return;
      }

      if (key.rightArrow) {
        setCursor((position) => Math.min(value.length, position + 1));
        return;
      }

      if (!key.ctrl && !key.meta && (key.upArrow || key.downArrow)) {
        const lineStart = value.lastIndexOf("\n", cursor - 1) + 1;
        const column = cursor - lineStart;
        const previousLineEnd = lineStart - 1;
        const nextLineStart = value.indexOf("\n", cursor);
        if (key.upArrow && previousLineEnd >= 0) {
          const previousLineStart =
            value.lastIndexOf("\n", previousLineEnd - 1) + 1;
          setCursor(
            previousLineStart +
              Math.min(column, previousLineEnd - previousLineStart),
          );
        } else if (key.downArrow && nextLineStart >= 0) {
          const nextLineEnd = value.indexOf("\n", nextLineStart + 1);
          const end = nextLineEnd < 0 ? value.length : nextLineEnd;
          setCursor(
            nextLineStart + 1 + Math.min(column, end - nextLineStart - 1),
          );
        }
        return;
      }

      if (key.home) {
        setCursor(0);
        return;
      }

      if (key.end) {
        setCursor(value.length);
        return;
      }

      if (!key.ctrl && !key.meta && input) {
        changeValue(value.slice(0, cursor) + input + value.slice(cursor));
        setCursor(cursor + input.length);
        setSelectedSuggestion(0);
      }
    },
    { isActive: !disabled },
  );

  const beforeCursor = value.slice(0, cursor);
  const afterCursor = value.slice(cursor);
  const showMarkdownPreview =
    !attachmentMode &&
    !question &&
    /(?:\*|_|~|`|^#{1,6}(?:\s|$)|^\s*[-*+]\s|^\s*\d+\.\s|^>\s|^\s*```|\[[^\]]+\]\()/m.test(
      value,
    );
  const cursorColor = busy ? theme.dim : theme.acc;
  const placeholder = attachmentMode
    ? ""
    : question
      ? "Type your own answer"
      : busy
        ? "Luma is working"
        : "Describe a task, or / for commands";
  const under = value.slice(cursor, cursor + 1);
  const block = <Text color={cursorColor}>█</Text>;
  const canAttach = !busy && !question && !attachmentMode && !value && !confirmation;
  const removeHint = attachments.length > 0 ? ["ctrl+x remove file"] : [];

  return (
    <Box ref={rootElement} flexDirection="column" width="100%" marginTop={1}>
      {suggestions.length > 0 ? (
        <Box flexDirection="column" marginBottom={1}>
          <ChoiceList
            items={suggestions.map(([command, description]) => ({
              id: command,
              label: command,
              note: description,
            }))}
            index={highlighted}
            onIndexChange={setSelectedSuggestion}
            onActivate={complete}
            active={!disabled}
            // Enter and Tab depend on what is typed, so keys are read above.
            keys={false}
            maxRows={7}
          />
        </Box>
      ) : null}
      {confirmation ? (
        <Box flexDirection="column" marginBottom={1}>
          <Text color={theme.acc} bold>
            Approval required: {confirmation.name}
          </Text>
          {confirmation.name !== "approve_plan" ? (
            <Text>{safeText(confirmation.input)}</Text>
          ) : null}
          <Box flexDirection="row" gap={3}>
            <Box ref={approveElement}><Text color={theme.acc}>approve y</Text></Box>
            <Box ref={rejectElement}><Text color={theme.acc}>reject n</Text></Box>
          </Box>
        </Box>
      ) : null}
      {question ? (
        <QuestionPrompt
          title="Luma needs your input"
          prompt={question.prompt}
          choices={question.choices}
          active={questionChoices.active}
          typing={value.length > 0}
          hint={
            question.choices.length > 0
              ? "↑↓ or a number to choose · Enter confirm · just type to answer your way"
              : "Type your answer and press Enter"
          }
          choiceRef={(index, element) => {
            questionChoiceElements.current[index] = element;
          }}
        />
      ) : null}
      {attachmentError ? (
        <Text color={theme.rem}>{attachmentError}</Text>
      ) : null}

      <Box ref={inputElement} flexDirection="row">
        {attachmentMode ? (
          <Box flexShrink={0}>
            <Text color={theme.dim}>Attach file: </Text>
          </Box>
        ) : null}
        <Text color={theme.hi}>
          {value ? (
            <>
              {value.slice(0, cursor)}
              {disabled ? (
                under
              ) : under && under !== "\n" ? (
                <Text inverse color={cursorColor}>{under}</Text>
              ) : (
                <>
                  {block}
                  {under}
                </>
              )}
              {value.slice(cursor + 1)}
            </>
          ) : (
            <>
              {disabled ? " " : block}
              {placeholder ? <Text color={theme.faint}> {placeholder}</Text> : null}
            </>
          )}
        </Text>
      </Box>
      {showMarkdownPreview ? (
        <Box flexDirection="column" marginTop={1}>
          <Markdown content={value} />
        </Box>
      ) : null}
      {attachments.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {attachments.map((attachment, index) => (
            <Box key={`${attachment.name}-${index}`} ref={(element) => { attachmentElements.current[index] = element; }}>
              <Text wrap="truncate-middle" color={theme.dim}>
                {safeText(attachment.name)}
                <Text color={theme.faint}>{"   remove"}</Text>
              </Text>
            </Box>
          ))}
        </Box>
      ) : null}

      {busy && !question ? (
        <Box ref={stopElement} marginTop={1}>
          {status === "cancelling" ? (
            <Text color={theme.dim}>Cancelling…</Text>
          ) : (
            <Text>
              <Text color={theme.acc}>stop</Text>
              <Text color={theme.faint}>{"  esc"}</Text>
            </Text>
          )}
        </Box>
      ) : question ? (
        <Box marginTop={1}>
          <KeyHints hints={["enter answer", "esc cancel"]} />
        </Box>
      ) : attachmentMode ? (
        <Box marginTop={1}>
          <KeyHints hints={["enter attach"]} close={{ label: "esc back", onClose: onCancelAttachment }} />
        </Box>
      ) : (
        <Box marginTop={1} flexDirection="row" columnGap={3}>
          {canAttach ? (
            <Box ref={attachElement} flexShrink={0}>
              <Text color={theme.acc}>attach</Text>
            </Box>
          ) : null}
          <KeyHints
            used={canAttach ? 9 : 0}
            hints={
              value
                ? ["enter send", "shift+enter newline", "ctrl+z undo", ...removeHint]
                : [...removeHint, "ctrl+k commands", "ctrl+shift+f search", "ctrl+↑↓ prompts"]
            }
          />
        </Box>
      )}
    </Box>
  );
}
