import { expect, test } from "bun:test";
import type { NotificationRecord } from "../../shared/protocol";
import { formatNotification, formatProposal } from "./notifications";

const base: NotificationRecord = {
  id: "notification_1", agent_id: "agent_1", task_id: null, kind: "question", priority: "high",
  title: "Ada", body: "Which\nbranch?", dedup_key: null, occurrences: 1,
  created_at: 1765200000, updated_at: 1765200000, read_at: null, delivered_at: null, delivered_by: null, suppressed: null,
};

test("unread notifications are marked and say why they matter", () => {
  const text = formatNotification(base, new Date(1765200000 * 1000));
  expect(text.startsWith("●")).toBe(true);
  expect(text).toContain("Ada  (needs you)");
  expect(text).toContain("Which branch?");
  expect(text).toContain("notification_1");
});

test("read, repeated and held-back notifications say so", () => {
  const text = formatNotification({ ...base, priority: "normal", read_at: 1, occurrences: 3, suppressed: "quiet_hours" }, new Date(1765200000 * 1000));
  expect(text.startsWith(" ")).toBe(true);
  expect(text).toContain("(3×, held back: quiet hours)");
});

test("proposals show why and exactly what will run", () => {
  const text = formatProposal({
    id: "proposal_1", agent_id: "agent_1", origin_task_id: null, title: "Fix flaky test", reason: "CI failed twice.",
    action: "Make tests/net.rs deterministic.\nThen run cargo test.", priority: "high", status: "open", dedup_key: null,
    from_outside_event: true, occurrences: 2, result_task_id: null, created_at: 1, updated_at: 1, resolved_at: null,
  });
  expect(text).toContain("(after a file change or webhook, suggested 2×)");
  expect(text).toContain("Will run:\n    Make tests/net.rs deterministic.\n    Then run cargo test.");
});
