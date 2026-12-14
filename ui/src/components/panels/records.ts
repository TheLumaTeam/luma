/** Reads rows out of a command's output, and names them. */

import type { Choice } from "../ui/choices";
import { revealText, safeText } from "../ui/layout";
import type { PanelId, PanelRecord } from "./keys";

const isRecord = (item: unknown): item is PanelRecord => typeof item === "object" && item !== null;

export function parseRecords(id: PanelId, output: string): PanelRecord[] {
  try {
    const parsed: unknown = JSON.parse(output);
    if (Array.isArray(parsed)) {
      if (id === "plugins")
        return parsed.flatMap((item) => {
          if (!Array.isArray(item) || !isRecord(item[0]) || !isRecord(item[1])) return [];
          return [{ ...item[1], ...item[0], id: item[0].id, enabled: item[0].enabled }];
        });
      return parsed.filter(isRecord);
    }
    if (isRecord(parsed))
      return Object.values(parsed)
        .flatMap((value) => (Array.isArray(value) ? value : []))
        .filter(isRecord);
  } catch {
    /* Plain-text output is shown as text. */
  }
  if (id !== "files") return [];
  return output
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("... [listing capped"))
    .map((line) => ({ path: line.trim(), directory: line.trim().endsWith("/") }));
}

/** Search's file matches are text, beside the matching conversations. */
export function fileMatches(output: string): string | null {
  try {
    const files = (JSON.parse(output) as { workspace_files?: unknown }).workspace_files;
    return typeof files === "string" && files.trim() ? files : null;
  } catch {
    return null;
  }
}

export const recordKey = (record: PanelRecord, index: number): string =>
  String(record.id ?? record.key ?? record.path ?? index);

const oneLine = (value: unknown) => safeText(String(value)).replace(/\s+/g, " ").trim();

export function recordChoice(id: PanelId, record: PanelRecord, index: number): Choice {
  const key = `${recordKey(record, index)}\u0000${index}`;
  // Changed files show the path and kind; the client has no line counts for them.
  if (typeof record.path === "string")
    return { id: key, label: oneLine(record.path), right: record.kind ? oneLine(record.kind) : undefined };
  const label =
    (id === "approvals" ? record.tool : undefined) ??
    record.title ?? record.name ?? record.content ?? record.prompt ?? record.id ?? record.key ?? `Item ${index + 1}`;
  const right =
    record.status ??
    (record.enabled === undefined ? record.scope : record.enabled ? "enabled" : "disabled");
  return {
    id: key,
    label: oneLine(label),
    note: record.snippet === undefined ? undefined : oneLine(record.snippet),
    right: right === undefined ? undefined : oneLine(right),
  };
}

/** `name: value` lines, with long or multi-line values indented beneath. */
export function fieldLines(value: PanelRecord, skip: string[] = []): string[] {
  return Object.entries(value).flatMap(([name, field]) => {
    if (skip.includes(name) || field === null || field === undefined || field === "") return [];
    const text = typeof field === "string" ? field : JSON.stringify(field, null, 2);
    return text.includes("\n")
      ? [`${name}:`, ...text.split("\n").map((line) => `  ${line}`)]
      : [`${name}: ${text}`];
  });
}

/** An approval's arguments, readable and with nothing left out. */
export function approvalArguments(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && !Array.isArray(parsed)) return fieldLines(parsed).map(revealText);
  } catch {
    /* A command is stored as plain text. */
  }
  return raw.split("\n").map(revealText);
}
