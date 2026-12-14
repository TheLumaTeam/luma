import { isNarrow } from "./layout";

export type FooterInput = {
  branch?: string;
  model: string;
  autoMode: boolean;
  executionMode?: "normal" | "auto" | "plan" | "yolo";
  contextTokens: number | null;
  columns: number;
};

export function footerParts({ branch, model, autoMode, executionMode, contextTokens, columns }: FooterInput): {
  left: string;
  model: string;
  mode: "NORMAL" | "AUTO" | "PLAN" | "YOLO";
  context: string | null;
} {
  const narrow = isNarrow(columns);
  const count =
    contextTokens === null
      ? null
      : contextTokens >= 1_000
        ? `${Math.round(contextTokens / 1_000)}k`
        : String(contextTokens);
  const selectedMode = executionMode ?? (autoMode ? "auto" : "normal");
  const modeLabel = ({
    normal: "NORMAL",
    auto: "AUTO",
    plan: "PLAN",
    yolo: "YOLO",
  } as const)[selectedMode];
  return {
    left: narrow ? "" : branch ? `luma  ${branch}` : "luma",
    model,
    mode: modeLabel,
    context: count === null ? null : narrow ? count : `${count} context`,
  };
}
