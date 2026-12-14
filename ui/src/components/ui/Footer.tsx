import { Box, Text, useStdout } from "ink";
import type { DOMElement } from "ink";
import { useRef } from "react";

import { useTerminalMouse } from "../../hooks/useTerminalMouse";
import { theme } from "../../theme";
import { footerParts } from "./footerParts";
import type { FooterInput } from "./footerParts";
import { PAD, displayWidth, fit } from "./layout";

const GAP = 3;

const clip = (text: string, width: number) =>
  displayWidth(text) <= width ? text : fit(text, width).trimEnd();

/** Where you are on the left; model, approval mode and context on the right. */
export function Footer({
  onModel,
  onToggleMode,
  onContext,
  ...input
}: Omit<FooterInput, "columns"> & {
  columns?: number;
  onModel: () => void;
  onToggleMode: () => void;
  onContext: () => void;
}) {
  const { stdout } = useStdout();
  const columns = input.columns ?? (stdout.columns || 80);
  const parts = footerParts({ ...input, columns });
  const root = useRef<DOMElement>(null);
  const model = useRef<DOMElement>(null);
  const mode = useRef<DOMElement>(null);
  const context = useRef<DOMElement>(null);

  useTerminalMouse(root, (event, contains) => {
    if (event.action !== "press" || event.button !== 0) return;
    if (contains(model.current)) onModel();
    else if (contains(mode.current)) onToggleMode();
    else if (contains(context.current)) onContext();
  });

  // The mode and context are short and matter most, so the model name and
  // then the branch give up room first.
  const width = Math.max(0, columns - PAD * 2);
  const fixed = displayWidth(parts.mode) + (parts.context ? GAP + displayWidth(parts.context) : 0);
  const name = clip(parts.model, Math.max(6, Math.min(32, width - fixed - GAP)));
  const left = clip(parts.left, Math.max(0, width - fixed - displayWidth(name) - GAP * 2));

  return (
    <Box ref={root} flexDirection="row" justifyContent="space-between" width={width}>
      <Text color={theme.faint}>{left}</Text>
      <Box flexDirection="row" columnGap={GAP} flexShrink={0}>
        <Box ref={model}>
          <Text color={theme.dim}>{name}</Text>
        </Box>
        <Box ref={mode}>
          <Text
            color={{
              NORMAL: "#6f9fe8",
              AUTO: "#55b879",
              PLAN: "#45b9c7",
              YOLO: "#e36b6b",
            }[parts.mode]}
            bold
          >
            {parts.mode}
          </Text>
        </Box>
        {parts.context ? (
          <Box ref={context}>
            <Text color={theme.dim}>{parts.context}</Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}

/** The footer of a place you can leave, such as Teammates. */
export function PlaceFooter({
  left,
  back,
}: {
  left: string;
  back: { label: string; onBack: () => void };
}) {
  const { stdout } = useStdout();
  const root = useRef<DOMElement>(null);
  const target = useRef<DOMElement>(null);
  useTerminalMouse(root, (event, contains) => {
    if (event.action === "press" && event.button === 0 && contains(target.current)) back.onBack();
  });
  const room = (stdout.columns || 80) - PAD * 2 - displayWidth(back.label) - GAP;
  return (
    <Box ref={root} flexDirection="row" columnGap={GAP}>
      <Text color={theme.dim}>{clip(left, Math.max(0, room))}</Text>
      <Box ref={target} flexShrink={0}>
        <Text color={theme.faint}>{back.label}</Text>
      </Box>
    </Box>
  );
}
