import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";

import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { theme } from "../theme";
import { KeyHints } from "./ui/KeyHints";
import { safeText } from "./ui/layout";

export type PlanStep = { id: string; text: string };

export function parsePlanSteps(source: string): PlanStep[] {
  const lines = source.split("\n");
  const steps = lines.flatMap((line) => {
    const match = line.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+|\[[ xX]\]\s+)(.+?)\s*$/);
    return match?.[1]
      ? [match[1].replace(/^\[[ xX]\]\s+/, "").replace(/\*\*/g, "").trim()]
      : [];
  });
  return steps.map((text, index) => ({ id: String(index), text }));
}

export function PlanPanel({ plan, visible, onClose }: { plan: string; visible: boolean; onClose: () => void }) {
  const steps = parsePlanSteps(plan);
  const [selected, setSelected] = useState(0);
  const [completed, setCompleted] = useState<string[]>([]);
  const active = steps[selected];
  const doneCount = completed.length;
  const visibleStart = Math.min(Math.max(0, selected - 2), Math.max(0, steps.length - 5));
  const visibleSteps = steps.slice(visibleStart, visibleStart + 5);

  useEffect(() => {
    setSelected(0);
    setCompleted([]);
  }, [plan]);

  useInput((input, key) => {
    // Keep Ctrl+C local to the panel. The app-level handler deliberately
    // yields while an overlay is open, and Ink must not receive a stray
    // interrupt that can terminate the interactive session.
    if (input === "\u0003" || (key.ctrl && input.toLowerCase() === "c")) {
      onClose();
      return;
    }
    if (isTerminalControlInput(input)) return;
    if (key.escape) return onClose();
    if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow) setSelected((value) => Math.min(steps.length - 1, value + 1));
    else if (input === " " || key.return) {
      if (!active) return;
      setCompleted((current) => current.includes(active.id)
        ? current.filter((id) => id !== active.id)
        : [...current, active.id]);
    } else if (input.toLowerCase() === "r") setCompleted([]);
  }, { isActive: visible });

  if (!visible) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>Implementation plan</Text>
        <Text color={theme.faint}>{doneCount}/{steps.length} checked</Text>
      </Box>
      <Box marginTop={1} flexDirection="column">
        {steps.length === 0 ? (
          <Text color={theme.dim}>This plan has no numbered or bulleted steps.</Text>
        ) : visibleSteps.map((step, visibleIndex) => {
          const index = visibleStart + visibleIndex;
          const done = completed.includes(step.id);
          return (
            <Box key={step.id} flexDirection="row" width="100%">
              <Text color={index === selected ? theme.acc : theme.faint}>
                {index === selected ? "› " : "  "}
              </Text>
              <Text color={done ? theme.add : index === selected ? theme.hi : theme.tx}>
                {done ? "[x] " : "[ ] "}{safeText(step.text)}
              </Text>
            </Box>
          );
        })}
      </Box>
      {steps.length > visibleSteps.length ? (
        <Text color={theme.faint}>{visibleStart + 1}–{visibleStart + visibleSteps.length} of {steps.length} steps</Text>
      ) : null}
      <Box marginTop={1}>
        <KeyHints hints={["↑↓ select", "space/enter check", "r reset", "ctrl+c close"]} close={{ label: "esc close", onClose }} />
      </Box>
    </Box>
  );
}
