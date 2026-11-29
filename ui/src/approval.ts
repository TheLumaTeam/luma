/** What an approval request offers, and what answering it sends. */

import { parseDiff } from "./components/ui/diff";
import type { ClientMessage } from "./protocol";
import type { Message } from "./state";

export type Confirmation = { name: string; input: string };
export type ApprovalId = "yes" | "yes_auto" | "no";

/** Keys already being typed when a request appears must not answer it. */
export const APPROVAL_DELAY_MS = 300;

const isEdit = (name: string) => name === "write_file" || name === "patch_file";

/** The file an edit request names, from its raw JSON input. */
function editPath(input: string): string | null {
  try {
    const path = (JSON.parse(input) as { path?: unknown }).path;
    return typeof path === "string" && path ? path : null;
  } catch {
    return null;
  }
}

export function approvalTitle({ name, input }: Confirmation): string {
  const path = isEdit(name) ? editPath(input) : null;
  if (path !== null) return `Apply this edit to ${path}?`;
  if (name === "run_command") return "Run this command?";
  if (name === "approve_plan") return "Approve this plan?";
  return `Allow ${name}?`;
}

export function approvalChoices(
  { name }: Confirmation,
  { autoMode, narrow }: { autoMode: boolean; narrow: boolean },
): { id: ApprovalId; label: string }[] {
  const choices: { id: ApprovalId; label: string }[] = [{ id: "yes", label: "Yes" }];
  // Auto mode covers shell commands only, so nothing else offers it.
  if (name === "run_command" && !autoMode)
    choices.push({
      id: "yes_auto",
      label: narrow ? "Yes, turn on auto mode" : "Yes, and turn on auto mode",
    });
  choices.push({
    id: "no",
    label: narrow ? "No, change it" : "No, tell Luma what to do differently",
  });
  return choices;
}

/**
 * Whether this message means an earlier request is over, so a preview before it
 * belongs to something else.
 */
const endsRequest = (message: Message) =>
  message.role === "user" ||
  message.role === "assistant" ||
  message.role === "tool" ||
  (message.role === "system" && message.content.startsWith("Skipped "));

/**
 * Whether part of an edit is missing from the screen: its preview says it was
 * cut, or its own preview cannot be found. The core sends the preview just
 * before it asks, so only the latest one since the last finished step counts.
 */
export function changeNotShown({ name, input }: Confirmation, messages: Message[]): boolean {
  if (!isEdit(name)) return false;
  const path = editPath(input);
  if (path === null) return true;
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]!;
    if (endsRequest(message)) break;
    if (message.role !== "preview") continue;
    if (!message.content.startsWith(`${path}\n`)) break;
    return parseDiff(message.content.slice(path.length + 1)).truncated;
  }
  return true;
}

export function initialApprovalIndex(
  choices: { id: ApprovalId }[],
  truncated: boolean,
): number {
  return truncated ? Math.max(0, choices.findIndex((choice) => choice.id === "no")) : 0;
}

/** The choice a key makes, other than moving and Enter, which the list reads. */
export function approvalKey(
  input: string,
  key: { escape: boolean; ctrl?: boolean; meta?: boolean },
  choices: { id: ApprovalId }[],
  openedAt: number,
  now: number,
): ApprovalId | null {
  if (now - openedAt < APPROVAL_DELAY_MS) return null;
  // Ink reports Escape with `meta` set as well.
  if (key.escape) return "no";
  if (key.ctrl || key.meta) return null;
  const letter = input.toLowerCase();
  if (letter === "a" || letter === "y") return "yes";
  if (letter === "d" || letter === "n") return "no";
  return /^[1-9]$/.test(input) ? (choices[Number(input) - 1]?.id ?? null) : null;
}

type Send = (message: ClientMessage) => void;

/** The protocol carries only yes or no; the explanation is the next message. */
export function sendDenyAndStop(send: Send): void {
  send({ type: "confirm", data: { allowed: false } });
  send({ type: "cancel" });
}

export function sendApproveAndAuto(send: Send): void {
  send({ type: "prompt", data: { text: "/auto on" } });
  send({ type: "confirm", data: { allowed: true } });
}

/**
 * The core may send a snapshot between hearing `/auto on` and hearing the
 * answer, in which the answered request is still pending.
 */
export function stillPending(
  inSnapshot: Confirmation | null,
  answered: Confirmation | null,
): { confirmation: Confirmation | null; answered: Confirmation | null } {
  const repeat =
    inSnapshot !== null &&
    answered !== null &&
    inSnapshot.name === answered.name &&
    inSnapshot.input === answered.input;
  if (repeat) return { confirmation: null, answered };
  return { confirmation: inSnapshot, answered: null };
}
