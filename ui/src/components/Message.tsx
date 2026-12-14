import { Box, Text, useStdout } from "ink";
import { memo } from "react";

import { splitChatPrompt } from "../../../shared/attachments";
import type { Message as MessageType } from "../state";
import { theme } from "../theme";
import { PAD } from "./ui/layout";
import { Markdown } from "./Markdown";
import { ReviewedDiff } from "./ReviewedDiff";
import { ToolRun } from "./ToolRun";
import { DiffBlock } from "./ui/DiffBlock";
import { parseDiff } from "./ui/diff";
import { safeText } from "./ui/layout";

type Props = {
  message: MessageType;
  streaming?: boolean;
  /** This is the change an approval is asking about. */
  reviewing?: boolean;
  /** Extend user-message separators to the terminal edges. */
  edgeToEdge?: boolean;
};

/** The path and diff of a proposed change. */
function Preview({ content, reviewing }: { content: string; reviewing: boolean }) {
  const { stdout } = useStdout();
  const split = content.indexOf("\n");
  const path = safeText(split < 0 ? content : content.slice(0, split));
  const diff = split < 0 ? "" : content.slice(split + 1);
  const { added, removed, truncated } = parseDiff(diff);
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text wrap="truncate-middle" color={theme.dim}>
        Edit {path}
        {/* A cut diff cannot say how much changed. */}
        {truncated ? null : (
          <Text>
            {"   "}
            <Text color={theme.add}>+{added}</Text> <Text color={theme.rem}>-{removed}</Text>
          </Text>
        )}
      </Text>
      {reviewing ? (
        <ReviewedDiff diff={diff} />
      ) : (
        <DiffBlock diff={diff} columns={stdout.columns || 80} />
      )}
    </Box>
  );
}

/** One entry of the transcript. Nothing names the speaker: weight and brightness do. */
export const Message = memo(function Message({
  message,
  streaming = false,
  reviewing = false,
  edgeToEdge = false,
}: Props) {
  switch (message.role) {
    case "user": {
      // Attached files go to the model, not onto the screen.
      const attached = splitChatPrompt(message.content);
      return (
        <Box
          flexDirection="column"
          marginTop={1}
          marginX={edgeToEdge ? -PAD : 0}
          paddingX={edgeToEdge ? PAD : 0}
          borderStyle="single"
          borderLeft={false}
          borderRight={false}
          borderColor={theme.dim}
        >
          <Markdown content={attached ? attached.text : message.content} tone="user" />
          {attached ? (
            <Text wrap="truncate-end" color={theme.dim}>
              {safeText(`Attached: ${attached.files.join(", ")}`)}
            </Text>
          ) : null}
        </Box>
      );
    }

    case "assistant":
    case "plan":
      return (
        <Box flexDirection="column" marginTop={1}>
          <Markdown content={message.content} streaming={streaming} />
        </Box>
      );

    case "preview":
      return <Preview content={message.content} reviewing={reviewing} />;

    case "tool":
      return <ToolRun tools={[message]} expanded={false} onToggle={() => {}} active={false} />;

    case "error": {
      const [what, ...details] = safeText(message.content).trim().split("\n");
      return (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.rem}>{what}</Text>
          {details.length > 0 ? (
            <Box marginLeft={2}>
              <Text color={theme.rem}>{details.join("\n")}</Text>
            </Box>
          ) : null}
        </Box>
      );
    }

    case "system":
      return (
        <Box marginTop={1}>
          <Text color={theme.dim}>{safeText(message.content)}</Text>
        </Box>
      );
  }
});
