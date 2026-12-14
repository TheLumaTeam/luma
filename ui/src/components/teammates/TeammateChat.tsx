import { Box, Text, useStdout } from "ink";
import type { DOMElement } from "ink";
import type { RefObject } from "react";

import type { Message as MessageType } from "../../state";
import { theme } from "../../theme";
import { Markdown } from "../Markdown";
import { Message } from "../Message";
import { QuestionPrompt } from "../QuestionPrompt";
import { ToolRun } from "../ToolRun";
import { Viewport } from "../Viewport";
import { ActionRow } from "../ui/ActionRow";
import { KeyHints } from "../ui/KeyHints";
import { taskNotice } from "./model";
import type { ChatLine } from "./model";

const roles = { user: "user", assistant: "assistant", status: "system", tool: "tool" } as const;

const asMessage = (line: ChatLine): MessageType => ({
  id: line.id,
  // "Thinking…" stands in until the reply starts.
  role: line.content === "Thinking…" ? "system" : roles[line.role],
  content: line.content,
  timestamp: 0,
  tool: line.tool,
});

function Transcript({
  lines,
  live,
  active,
  expanded,
  onToggle,
}: {
  lines: ChatLine[];
  live: boolean;
  active: boolean;
  expanded: Record<string, boolean>;
  onToggle: (id: string) => void;
}) {
  const blocks: React.ReactNode[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.role !== "tool") {
      blocks.push(<Message key={line.id} message={asMessage(line)} />);
      continue;
    }
    let end = index + 1;
    while (lines[end]?.role === "tool") end++;
    blocks.push(
      <ToolRun
        key={`run-${line.id}`}
        tools={lines.slice(index, end).map(asMessage)}
        live={live && end === lines.length}
        expanded={expanded[line.id] ?? false}
        onToggle={() => onToggle(line.id)}
        active={active}
      />,
    );
    index = end - 1;
  }
  return <>{blocks}</>;
}

const markdownLike = /(?:\*|_|~|`|^#{1,6}(?:\s|$)|^\s*[-*+]\s|^\s*\d+\.\s|^>\s|^\s*```|\[[^\]]+\]\()/m;

/** One Teammate's conversation. It reads like the main chat. */
export function TeammateChat({
  name,
  lines,
  loading,
  older,
  taskId,
  taskStatus,
  input,
  cursor,
  question,
  questionIndex,
  active,
  expanded,
  fill = false,
  inputRef,
  onHighlight,
  onChoose,
  onCancelTask,
  onApproveTask,
  onToggle,
}: {
  name: string;
  lines: ChatLine[];
  loading: boolean;
  /** Scrolled back from the latest message. */
  older: boolean;
  taskId: string | null;
  taskStatus: string | null;
  input: string;
  cursor: number;
  question: { prompt: string; choices: string[] } | null;
  questionIndex: number;
  active: boolean;
  expanded: Record<string, boolean>;
  fill?: boolean;
  inputRef?: RefObject<DOMElement | null>;
  onHighlight: (index: number) => void;
  onChoose: (index: number) => void;
  onCancelTask: () => void;
  onApproveTask: () => void;
  onToggle: (id: string) => void;
}) {
  const { stdout } = useStdout();
  const busy = taskId !== null && !question;
  const notice = taskNotice(taskId ? taskStatus : null);
  const placeholder = question
    ? "Type your own answer"
    : busy
      ? `${name} is working`
      : `Message ${name}`;
  const under = input.slice(cursor, cursor + 1);
  const cursorColor = busy ? theme.dim : theme.acc;

  return (
    <Box flexDirection="column" flexGrow={fill ? 1 : 0} minHeight={0}>
      <Viewport fill={fill}>
        {older ? <Text color={theme.faint}>Older messages. Press End for latest.</Text> : null}
        {loading ? (
          <Text color={theme.dim}>Loading {name}'s history…</Text>
        ) : lines.length === 0 ? (
          <Text color={theme.dim}>Send a message to start a task with {name}.</Text>
        ) : (
          <Transcript lines={lines} live={taskId !== null} active={active} expanded={expanded} onToggle={onToggle} />
        )}
      </Viewport>
      {notice ? (
        <Box marginTop={1}>
          <Text color={theme.acc}>{notice}</Text>
        </Box>
      ) : null}
      {question ? (
        <Box marginTop={1} flexDirection="column">
          <QuestionPrompt
            prompt={question.prompt}
            choices={question.choices}
            active={questionIndex}
            typing={input.length > 0}
            onHighlight={onHighlight}
            onChoose={onChoose}
          />
        </Box>
      ) : null}
      <Box ref={inputRef} marginTop={1}>
        <Text color={theme.hi}>
          {input ? (
            <>
              {input.slice(0, cursor)}
              {under && under !== "\n" ? (
                <Text inverse color={cursorColor}>{under}</Text>
              ) : (
                <>
                  <Text color={cursorColor}>█</Text>
                  {under}
                </>
              )}
              {input.slice(cursor + 1)}
            </>
          ) : (
            <>
              <Text color={cursorColor}>█</Text>
              <Text color={theme.faint}> {placeholder}</Text>
            </>
          )}
        </Text>
      </Box>
      {!question && markdownLike.test(input) ? (
        <Box flexDirection="column" marginTop={1}>
          <Markdown content={input} />
        </Box>
      ) : null}
      {taskId ? (
        <Box marginTop={1} flexDirection="row" columnGap={3} flexWrap="wrap">
          <ActionRow
            actions={[
              ...(taskStatus === "waiting_for_approval"
                ? [{ id: "approve", label: "approve task", keyName: "a" }]
                : []),
              { id: "cancel", label: "cancel task", keyName: "ctrl+c" },
            ]}
            onAction={(action) => action === "approve" ? onApproveTask() : onCancelTask()}
            active={active}
          />
          <Text color={theme.faint}>{taskId.slice(0, 13)}</Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <KeyHints
          hints={[
            question ? "enter answer" : "enter send",
            ...((stdout.columns || 80) >= 64 ? ["shift+enter newline"] : []),
            "pgup older",
            "shift+drag select",
          ]}
        />
      </Box>
    </Box>
  );
}
