import { expect, test } from "bun:test";
import type { NotificationSettings } from "../../shared/protocol";
import { migrateNotificationPreferences } from "./notificationPreferences";

const core: NotificationSettings = {
  enabled: true, quiet_hours_enabled: false, quiet_start: "22:00", quiet_end: "08:00",
  muted_agents: [], system_fallback: true, sound: true, customized: false,
};

test("older desktop preferences move into Core once", () => {
  const legacy = { enabled: true, quietHoursEnabled: true, quietStart: "23:00", quietEnd: "07:00", mutedAgents: ["agent_1"] };
  expect(migrateNotificationPreferences(legacy, core)).toEqual({
    ...core, quiet_hours_enabled: true, quiet_start: "23:00", quiet_end: "07:00", muted_agents: ["agent_1"],
  });
  // Already saved in Core: never overwritten.
  expect(migrateNotificationPreferences(legacy, { ...core, customized: true })).toBeNull();
});

test("default or missing preferences move nothing", () => {
  expect(migrateNotificationPreferences(undefined, core)).toBeNull();
  expect(migrateNotificationPreferences({ enabled: true }, core)).toBeNull();
});
