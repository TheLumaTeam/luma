import { expect, test } from "bun:test";
import { changesInbox } from "./useNotificationInbox";

const event = (event_type: string) => ({ sequence: 1, event_id: "e", agent_id: "a", task_id: null, event_type, payload: {}, created_at: 1 });

test("notification and proposal events refresh the inbox; others do not", () => {
  expect(changesInbox({ type: "runtime_update", data: { events: [event("task.queued"), event("teammate.notification")] } })).toBe(true);
  expect(changesInbox({ type: "runtime_notice", data: { event: event("proposal.created") } })).toBe(true);
  expect(changesInbox({ type: "runtime_update", data: { events: [event("task.completed")] } })).toBe(false);
  expect(changesInbox({ type: "agent", data: {} })).toBe(false);
});
