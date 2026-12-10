import type { EventSourceRecord } from "../../shared/protocol";

/** A shell command that sends a test delivery to a new webhook. */
export function webhookExample(url: string, token: string): string {
  return `  curl -X POST ${url} \\\n    -H "Authorization: Bearer ${token}" \\\n    -H "Content-Type: application/json" \\\n    -d '{"event":"test"}'`;
}

/** One source as terminal lines: id, name, where, state. */
export function formatSource(source: EventSourceRecord): string {
  const where = source.kind === "workspace" ? source.workspace : source.url;
  const state = source.error
    ? `error: ${source.error}`
    : !source.enabled
      ? "paused"
      : source.last_event_at === null
        ? "no events yet"
        : `last event ${new Date(source.last_event_at * 1000).toLocaleString()}`;
  return `${source.id}  ${source.title}  (${source.kind === "workspace" ? "folder" : "webhook"}, agent ${source.agent_id})\n  ${where ?? ""}\n  ${state}`;
}
