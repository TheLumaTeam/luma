import { Box, Text, useInput } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useRef, useState } from "react";

import { theme } from "../theme";
import { nextBoundary, previousBoundary } from "../cursor";

import type { Status } from "../state";
import type { ChatAttachment } from "../../../shared/attachments";
import type { CommandDescriptor } from "../protocol";
import { Markdown } from "./Markdown";
import { QuestionPrompt, useQuestionChoices } from "./QuestionPrompt";
import { ChoiceList } from "./ui/ChoiceList";
import { clampIndex, moveIndex } from "./ui/choices";
import { KeyHints } from "./ui/KeyHints";
import { safeText } from "./ui/layout";
import { completeArguments, type ArgumentContext } from "../../../shared/slashArguments";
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
  onToggleMode: () => void;
  onAttach: () => void;
  attachments: ChatAttachment[];
  attachmentMode: boolean;
  attachmentError: string;
  onCancelAttachment: () => void;
  onRemoveAttachment: (index: number) => void;
  question: { question_id: string; prompt: string; choices: string[] } | null;
  onAnswer: (questionId: string, answer: string) => void;
  onCancelQuestion: () => void;
  onCancelRequest: () => void;
  commands: CommandDescriptor[];
  /** What the arguments of slash commands can be completed with. */
  argumentContext?: ArgumentContext;
};

/** Text that renders differently as markdown: not every `_` or `~` is markup. */
export const MARKDOWN_MARKUP =
  /\*\*[^*\n]+\*\*|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])|(?<!\w)_[^_\s][^_\n]*_(?!\w)|~~[^~\n]+~~|`[^`\n]+`|^#{1,6}(?:\s|$)|^\s*[-*+]\s|^\s*\d+\.\s|^>\s|^\s*```|\[[^\]]+\]\(/m;

const NO_ARGUMENTS: ArgumentContext = { chats: [], models: [] };

export function Composer({
  status,
  cancelPending,
  value,
  onChange,
  onSubmit,
  onOpenModelPicker,
  onToggleMode,
  onAttach,
  attachments,
  attachmentMode,
  attachmentError,
  onCancelAttachment,
  onRemoveAttachment,
  question,
  onAnswer,
  onCancelQuestion,
  onCancelRequest,
  commands,
  argumentContext = NO_ARGUMENTS,
}: Props) {
  const [cursor, setCursor] = useState(value.length);
  const [selectedSuggestion, setSelectedSuggestion] = useState(0);
  const rootElement = useRef<DOMElement>(null);
  const inputElement = useRef<DOMElement>(null);
  const stopElement = useRef<DOMElement>(null);
  const attachElement = useRef<DOMElement>(null);
  const attachmentElements = useRef<Array<DOMElement | null>>([]);
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const lastValue = useRef(value);
  const questionChoices = useQuestionChoices(
    question?.question_id,
    question?.choices ?? [],
    value,
  );
  // Keys can arrive faster than the screen re-renders, so a handler that read
  // `value` and `cursor` from its render would edit stale text and drop the
  // character typed just before. Edits apply to `live`, which they update at
  // once; `sent` holds our own changes the parent has not rendered yet, so a
  // render showing an older one of them is not mistaken for new text.
  const live = useRef({ value, cursor: value.length });
  const sent = useRef<string[]>([]);
  const seen = useRef(value);
  const external = useRef(false);
  if (value !== seen.current) {
    seen.current = value;
    const at = sent.current.indexOf(value);
    if (at >= 0) sent.current = sent.current.slice(at + 1);
    else {
      // The parent set the text itself: cleared after sending, or recalled.
      sent.current = [];
      external.current = true;
    }
  }
  if (sent.current.length === 0) live.current.value = value;
  const moveCursor = (position: number) => {
    live.current.cursor = position;
    setCursor(position);
  };
  const emit = (next: string) => {
    live.current.value = next;
    sent.current.push(next);
    onChange(next);
  };
  const changeValue = (next: string) => {
    const current = live.current.value;
    if (next === current) return;
    undoStack.current.push(current);
    if (undoStack.current.length > 100) undoStack.current.shift();
    redoStack.current = [];
    lastValue.current = next;
    emit(next);
  };
  const commandPrefix = value.slice(0, cursor);
  const argument =
    !question && !attachmentMode
      ? completeArguments(commandPrefix, argumentContext)
      : null;
  const suggestions = argument
    ? argument.suggestions.map(({ value: word, note }) => [word, note ?? ""] as const)
    : !question && commandPrefix.startsWith("/")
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

  /** Puts the chosen word in place of the argument being typed. */
  const completeArgument = (word: string) => {
    if (!argument) return;
    const { value: text, cursor: at } = live.current;
    const head = text.slice(0, argument.start) + word;
    // Another argument can follow, so leave room for it.
    const more = completeArguments(`${head} `, argumentContext) !== null;
    const next = head + (more ? " " : "") + text.slice(at);
    changeValue(next);
    moveCursor(head.length + (more ? 1 : 0));
    setSelectedSuggestion(0);
  };

  const complete = (command: string) => {
    changeValue(`${command} `);
    moveCursor(command.length + 1);
  };

  useTerminalMouse(rootElement, (event, contains) => {
    if (event.action !== "press" || event.button !== 0) return;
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
    if (contains(inputElement.current)) moveCursor(value.length);
  });

  // Keep the insertion point in sync when the parent clears the prompt after submit.
  useEffect(() => {
    if (value.length === 0) {
      moveCursor(0);
      undoStack.current = [];
      redoStack.current = [];
      lastValue.current = "";
    } else if (external.current) {
      moveCursor(value.length);
      lastValue.current = value;
    }
    external.current = false;
  }, [value]);

  useEffect(() => {
    setSelectedSuggestion(0);
  }, [commandPrefix]);

  useInput(
    (input, key) => {
      // The text and cursor as of this key, not as of the last render.
      const value = live.current.value;
      const cursor = live.current.cursor;
      if (isTerminalControlInput(input)) return;
      if (attachmentMode && key.escape) {
        onCancelAttachment();
        return;
      }
      // Esc stops the request; the half-typed next message is kept.
      if (
        key.escape &&
        !question &&
        (status === "thinking" ||
          status === "working" ||
          status === "streaming" ||
          status === "waiting")
      ) {
        onCancelRequest();
        return;
      }
      if (key.escape || ((key.ctrl || key.meta) && input.toLowerCase() === "c")) {
        if (value.length > 0) {
          changeValue("");
          moveCursor(0);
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
      if ((key.ctrl || key.meta) && input.toLowerCase() === "z") {
        const source = key.shift ? redoStack : undoStack;
        const destination = key.shift ? undoStack : redoStack;
        const previous = source.current.pop();
        if (previous !== undefined) {
          destination.current.push(value);
          lastValue.current = previous;
          emit(previous);
          moveCursor(previous.length);
        }
        return;
      }
      if (key.ctrl && input.toLowerCase() === "g") {
        onOpenModelPicker();
        return;
      }
      if (key.tab && key.shift) {
        onToggleMode();
        return;
      }
      if (key.tab && suggestions.length > 0) {
        const suggestion = suggestions[highlighted]?.[0];
        if (!suggestion) return;
        if (argument) {
          completeArgument(suggestion);
          return;
        }
        const replacementStart = cursor - commandPrefix.length;
        changeValue(
          value.slice(0, replacementStart) + suggestion + value.slice(cursor),
        );
        moveCursor(replacementStart + suggestion.length);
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
          moveCursor(cursor + 1);
          return;
        }
        // A half-typed argument is completed; a whole one is sent.
        if (argument) {
          const word = value.slice(argument.start, cursor).toLowerCase();
          const picked = suggestions[highlighted]?.[0];
          if (picked && picked.toLowerCase() !== word) {
            completeArgument(picked);
            return;
          }
          if (!cancelPending) onSubmit();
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
          const start = previousBoundary(value, cursor);
          changeValue(value.slice(0, start) + value.slice(cursor));
          moveCursor(start);
          setSelectedSuggestion(0);
        }
        return;
      }

      if (key.leftArrow) {
        moveCursor(previousBoundary(value, cursor));
        return;
      }

      if (key.rightArrow) {
        moveCursor(nextBoundary(value, cursor));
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
          moveCursor(
            previousLineStart +
              Math.min(column, previousLineEnd - previousLineStart),
          );
        } else if (key.downArrow && nextLineStart >= 0) {
          const nextLineEnd = value.indexOf("\n", nextLineStart + 1);
          const end = nextLineEnd < 0 ? value.length : nextLineEnd;
          moveCursor(
            nextLineStart + 1 + Math.min(column, end - nextLineStart - 1),
          );
        }
        return;
      }

      if (key.home) {
        moveCursor(0);
        return;
      }

      if (key.end) {
        moveCursor(value.length);
        return;
      }

      if (!key.ctrl && !key.meta && input) {
        changeValue(value.slice(0, cursor) + input + value.slice(cursor));
        moveCursor(cursor + input.length);
        setSelectedSuggestion(0);
      }
    },
  );

  const beforeCursor = value.slice(0, cursor);
  const afterCursor = value.slice(cursor);
  const showMarkdownPreview =
    !attachmentMode &&
    !question &&
    MARKDOWN_MARKUP.test(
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
  const underEnd = nextBoundary(value, cursor);
  const under = value.slice(cursor, underEnd);
  const block = <Text color={cursorColor}>█</Text>;
  const canAttach = !busy && !question && !attachmentMode && !value;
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
            onActivate={argument ? completeArgument : complete}
            active
            // Enter and Tab depend on what is typed, so keys are read above.
            keys={false}
            maxRows={7}
          />
        </Box>
      ) : null}
      {question ? (
        <QuestionPrompt
          prompt={question.prompt}
          choices={question.choices}
          active={questionChoices.active}
          typing={value.length > 0}
          onHighlight={questionChoices.highlight}
          onChoose={(index) => {
            const choice = question.choices[index];
            if (choice) onAnswer(question.question_id, choice);
            // The row after the choices means "I'll type it".
            else questionChoices.highlight(index);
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
              {under && under !== "\n" ? (
                <Text inverse color={cursorColor}>{under}</Text>
              ) : (
                <>
                  {block}
                  {under}
                </>
              )}
              {value.slice(underEnd)}
            </>
          ) : (
            <>
              {block}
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
          <KeyHints hints={["enter answer", "esc cancel", "↑↓ move", "or type your own"]} />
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
                ? ["shift+tab mode", "enter send", "shift+enter newline", "ctrl+z undo", ...removeHint]
                : ["shift+tab mode", ...removeHint, "ctrl+k commands", "ctrl+shift+f search", "ctrl+↑↓ prompts"]
            }
          />
        </Box>
      )}
    </Box>
  );
}
