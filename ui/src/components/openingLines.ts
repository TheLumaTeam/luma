import type { ChatSummary } from "../protocol";
import type { UiState } from "../state";

export type OpeningDetails = {
  path: string;
  branch?: string;
  changedCount?: number;
  last?: { id: string; title: string };
};

/** What the empty screen says. A line without data is left out. */
export function openingLines({ path, branch, changedCount, last }: OpeningDetails): string[] {
  const files =
    changedCount === undefined
      ? ""
      : ` with ${changedCount === 0 ? "no" : changedCount} uncommitted ${changedCount === 1 ? "file" : "files"}`;
  return [
    path,
    ...(branch ? [`On ${branch}${files}.`] : []),
    ...(last ? [`Last time: ${last.title}`] : []),
  ];
}

/** The newest saved chat in this workspace, other than the open one. */
export function lastChat(
  chats: ChatSummary[],
  workspace: string,
  activeChatId: string | null,
): OpeningDetails["last"] {
  const newest = chats
    .filter((chat) => chat.workspace === workspace && chat.id !== activeChatId && chat.messages > 0)
    .sort((left, right) => right.updated_at - left.updated_at)[0];
  return newest && { id: newest.id, title: newest.title };
}

/** Session totals for the status panel. The core's status text has neither. */
export function sessionUsageLines(usage: UiState["usage"]): string[] {
  const number = (value: number) => value.toLocaleString("en-US");
  const unpriced = usage.unpriced_calls ?? 0;
  const missing = unpriced
    ? ` (${unpriced} ${unpriced === 1 ? "call" : "calls"} without a price)`
    : "";
  const dollars = `$${(usage.cost_usd_micros / 1_000_000).toFixed(4)}`;
  const cost = !unpriced
    ? dollars
    : usage.cost_usd_micros > 0
      ? `at least ${dollars}${missing}`
      : `unknown${missing}`;
  return [
    `Session tokens: ${number(usage.total_tokens)} (${number(usage.prompt_tokens)} prompt, ${number(usage.completion_tokens)} completion)`,
    `Session cost: ${cost}`,
  ];
}
