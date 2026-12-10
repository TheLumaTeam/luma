import { expect, test } from "bun:test";
import type { EventSourceRecord } from "../../shared/protocol";
import { formatSource, webhookExample } from "./eventSources";

const hook: EventSourceRecord = {
  id: "source_1", agent_id: "agent_1", kind: "webhook", title: "CI", workspace: null, enabled: true,
  last_event_at: null, error: null, created_at: 1, url: "http://127.0.0.1:39273/hooks/source_1",
};

test("sources show where events come from and why one isn't working", () => {
  expect(formatSource(hook)).toContain("http://127.0.0.1:39273/hooks/source_1");
  expect(formatSource(hook)).toContain("no events yet");
  expect(formatSource({ ...hook, kind: "workspace", workspace: "/repo", url: null, error: "too many files" })).toContain("error: too many files");
  expect(formatSource({ ...hook, enabled: false })).toContain("paused");
});

test("the webhook example authenticates with the token", () => {
  const example = webhookExample(hook.url!, "lwh_abc");
  expect(example).toContain("Authorization: Bearer lwh_abc");
  expect(example).toContain(hook.url!);
});
