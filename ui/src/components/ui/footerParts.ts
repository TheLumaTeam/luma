import { isNarrow } from "./layout";

export type FooterInput = {
  branch?: string;
  model: string;
  autoMode: boolean;
  contextTokens: number | null;
  columns: number;
};

export function footerParts({ branch, model, autoMode, contextTokens, columns }: FooterInput): {
  left: string;
  model: string;
  mode: "asks first" | "auto commands";
  context: string | null;
} {
  const narrow = isNarrow(columns);
  const count =
    contextTokens === null
      ? null
      : contextTokens >= 1_000
        ? `${Math.round(contextTokens / 1_000)}k`
        : String(contextTokens);
  return {
    left: narrow ? "" : branch ? `luma  ${branch}` : "luma",
    model,
    // Auto mode covers shell commands only; file edits still ask.
    mode: autoMode ? "auto commands" : "asks first",
    context: count === null ? null : narrow ? count : `${count} context`,
  };
}
