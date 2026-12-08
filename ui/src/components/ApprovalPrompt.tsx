import { Box, Text, useInput, useStdout } from "ink";
import { useEffect, useRef, useState } from "react";

import {
  APPROVAL_DELAY_MS,
  approvalChoices,
  approvalKey,
  approvalTitle,
  initialApprovalIndex,
} from "../approval";
import type { ApprovalId, Confirmation } from "../approval";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { theme } from "../theme";
import { ChoiceList } from "./ui/ChoiceList";
import { KeyHints } from "./ui/KeyHints";
import { PAD, fit, isNarrow, revealText, wrapText } from "./ui/layout";

/** What is being approved, shown whole. A diff or a plan is already above. */
function Subject({ confirmation, width }: { confirmation: Confirmation; width: number }) {
  const { name, input } = confirmation;
  if (name === "write_file" || name === "patch_file" || name === "approve_plan") return null;
  if (name === "run_command") {
    const rows = revealText(input.replace(/^run_command → /, ""))
      .split("\n")
      .flatMap((line) => wrapText(line, width - 2));
    return (
      <Box marginBottom={1}>
        <Text color={theme.hi} backgroundColor={theme.ctxbg}>
          {rows.map((row) => ` ${fit(row, width - 2)} `).join("\n")}
        </Text>
      </Box>
    );
  }
  return (
    <Box marginBottom={1}>
      <Text color={theme.dim}>{revealText(input)}</Text>
    </Box>
  );
}

/** An approval request, shown in place of the input. */
export function ApprovalPrompt({
  confirmation,
  truncated,
  autoMode,
  active,
  onApprove,
  onApproveAndAuto,
  onDeny,
  onCancel,
}: {
  confirmation: Confirmation;
  /** Part of the change is not on screen. */
  truncated: boolean;
  autoMode: boolean;
  active: boolean;
  onApprove: () => void;
  onApproveAndAuto: () => void;
  onDeny: () => void;
  onCancel: () => void;
}) {
  const { stdout } = useStdout();
  const columns = stdout.columns || 80;
  const choices = approvalChoices(confirmation, { autoMode, narrow: isNarrow(columns) });
  const [index, setIndex] = useState(() => initialApprovalIndex(choices, truncated));
  const openedAt = useRef(Date.now());
  const [ready, setReady] = useState(false);
  const answered = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), APPROVAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  const choose = (id: string) => {
    if (answered.current || Date.now() - openedAt.current < APPROVAL_DELAY_MS) return;
    answered.current = true;
    if (id === "yes") onApprove();
    else if (id === "yes_auto") onApproveAndAuto();
    else onDeny();
  };

  useInput(
    (input, key) => {
      if (isTerminalControlInput(input)) return;
      if ((key.ctrl || key.meta) && input.toLowerCase() === "c") {
        onCancel();
        return;
      }
      const choice = approvalKey(input, key, choices, openedAt.current, Date.now());
      if (choice) choose(choice satisfies ApprovalId);
    },
    { isActive: active },
  );

  const keyFor: Record<ApprovalId, string | undefined> = { yes: "a", yes_auto: undefined, no: "d" };

  return (
    <Box flexDirection="column" marginTop={1}>
      <Subject confirmation={confirmation} width={Math.max(10, columns - PAD * 2)} />
      <Text bold color={theme.acc}>
        {revealText(approvalTitle(confirmation))}
      </Text>
      {truncated ? <Text color={theme.acc}>Part of this change is not shown.</Text> : null}
      <Box marginTop={1} flexDirection="column">
        <ChoiceList
          items={choices.map((choice, at) => ({
            id: choice.id,
            label: `${at + 1}. ${choice.label}`,
            right: keyFor[choice.id],
          }))}
          index={index}
          onIndexChange={setIndex}
          onActivate={choose}
          active={active}
          keys={ready}
          // A stray mouse must not move a cut change off No.
          hover={!truncated}
          // The wheel pages through the change above.
          wheel={false}
        />
      </Box>
      {choices.some((choice) => choice.id === "yes_auto") ? (
        <Box marginLeft={2}>
          <Text color={theme.dim}>
            Auto mode runs commands it judges safe and still asks about the rest.
          </Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <KeyHints hints={["↑↓ move", "enter confirm", "a approve", "d deny", "or click"]} />
      </Box>
    </Box>
  );
}
