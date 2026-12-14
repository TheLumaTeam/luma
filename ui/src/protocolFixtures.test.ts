import { expect, test } from "bun:test";
import fixtures from "../../shared/protocol-fixtures/presence.json";
import { parseServerEvent } from "../../shared/protocol";

// The Rust core parses the same fixture file (src/protocol.rs), so the two
// hand-maintained copies of the protocol cannot drift apart for these messages.
test("presence fixtures parse as server events", () => {
  for (const event of fixtures.server_events) {
    expect(parseServerEvent(JSON.stringify(event))).toEqual(event as never);
  }
});

test("a malformed notification is rejected", () => {
  const bad = structuredClone(fixtures.server_events[0]) as { data: { notifications: Array<Record<string, unknown>> } };
  bad.data.notifications[0]!.priority = "loud";
  expect(() => parseServerEvent(JSON.stringify(bad))).toThrow();
});

test("gateway control status is validated", () => {
  expect(parseServerEvent(JSON.stringify({ type: "gateway_control", data: { request_id: "gateway-1", running: true } }))).toEqual({
    type: "gateway_control",
    data: { request_id: "gateway-1", running: true },
  });
  expect(() => parseServerEvent(JSON.stringify({ type: "gateway_control", data: { request_id: "gateway-1", running: "yes" } }))).toThrow();
});
