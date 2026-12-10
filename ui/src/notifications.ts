import type { NotificationRecord } from "../../shared/protocol";

const HELD_BACK: Record<string, string> = { muted: "muted", quiet_hours: "quiet hours", disabled: "notifications off" };

/** One notification as a terminal line block: marker, time, title, body, notes. */
export function formatNotification(item: NotificationRecord, now: Date = new Date()): string {
  const when = new Date(item.updated_at * 1000);
  const sameDay = when.toDateString() === now.toDateString();
  const time = sameDay
    ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : when.toLocaleDateString([], { month: "short", day: "numeric" });
  const notes = [
    item.priority === "urgent" ? "urgent" : item.priority === "high" ? "needs you" : null,
    item.occurrences > 1 ? `${item.occurrences}×` : null,
    item.suppressed ? `held back: ${HELD_BACK[item.suppressed] ?? item.suppressed}` : null,
  ].filter(Boolean);
  const marker = item.read_at === null ? "●" : " ";
  const body = item.body.replace(/\s+/g, " ").trim();
  return `${marker} ${time.padEnd(6)} ${item.title}${notes.length ? `  (${notes.join(", ")})` : ""}\n         ${body}\n         ${item.id}`;
}

/** A suggestion with the exact request that runs if it's accepted. */
export function formatProposal(proposal: import("../../shared/protocol").ProposalRecord): string {
  const notes = [
    proposal.status === "open" ? null : proposal.status,
    proposal.from_outside_event ? "after a file change or webhook" : null,
    proposal.occurrences > 1 ? `suggested ${proposal.occurrences}×` : null,
    proposal.result_task_id ? `task ${proposal.result_task_id}` : null,
  ].filter(Boolean);
  const indent = (text: string) => text.trim().split("\n").map((line) => `    ${line}`).join("\n");
  return `${proposal.id}  ${proposal.title}${notes.length ? `  (${notes.join(", ")})` : ""}\n  Why:\n${indent(proposal.reason)}\n  Will run:\n${indent(proposal.action)}`;
}
