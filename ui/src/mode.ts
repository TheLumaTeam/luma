import type { UiState } from "./state";

export type ExecutionMode = UiState["executionMode"];
export type ModeNotice = NonNullable<UiState["modeNotice"]>;

export const MODE_COLORS: Record<
  ExecutionMode,
  { foreground: string; background: string }
> = {
  normal: { foreground: "#8bb8f0", background: "#20334d" },
  auto: { foreground: "#75d69a", background: "#1d3929" },
  plan: { foreground: "#6dd6df", background: "#19383d" },
  yolo: { foreground: "#f08a91", background: "#432329" },
};

/** Mode changes are transient status notices, not conversation messages. */
export function parseModeNotice(text: string): ModeNotice | null {
  const match = /^(NORMAL|AUTO|PLAN|YOLO) mode\.\s*(.*)$/i.exec(text.trim());
  if (!match) return null;
  return {
    mode: match[1]!.toLowerCase() as ExecutionMode,
    text: text.trim(),
  };
}
