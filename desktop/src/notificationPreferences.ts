// Shared by the main process, which applies these, and the settings UI.

export interface NotificationPreferences {
  enabled: boolean;
  quietHoursEnabled: boolean;
  /** Local "HH:MM". A start later than the end runs overnight. */
  quietStart: string;
  quietEnd: string;
  mutedAgents: string[];
}

export const defaultNotificationPreferences: NotificationPreferences = {
  enabled: true,
  quietHoursEnabled: false,
  quietStart: "22:00",
  quietEnd: "08:00",
  mutedAgents: [],
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseNotificationPreferences(value: unknown): NotificationPreferences {
  const input = (value && typeof value === "object" ? value : {}) as Partial<NotificationPreferences>;
  const time = (candidate: unknown, fallback: string) => typeof candidate === "string" && TIME.test(candidate) ? candidate : fallback;
  return {
    enabled: typeof input.enabled === "boolean" ? input.enabled : defaultNotificationPreferences.enabled,
    quietHoursEnabled: input.quietHoursEnabled === true,
    quietStart: time(input.quietStart, defaultNotificationPreferences.quietStart),
    quietEnd: time(input.quietEnd, defaultNotificationPreferences.quietEnd),
    mutedAgents: Array.isArray(input.mutedAgents) ? input.mutedAgents.filter((id): id is string => typeof id === "string").slice(0, 500) : [],
  };
}

export function inQuietHours(preferences: NotificationPreferences, now: Date) {
  if (!preferences.quietHoursEnabled) return false;
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const current = now.getHours() * 60 + now.getMinutes();
  const start = minutes(preferences.quietStart);
  const end = minutes(preferences.quietEnd);
  return start <= end ? current >= start && current < end : current >= start || current < end;
}

export function shouldNotify(preferences: NotificationPreferences, agentId: string, now: Date) {
  return preferences.enabled && !preferences.mutedAgents.includes(agentId) && !inQuietHours(preferences, now);
}

/**
 * The Core settings to save so older desktop-only preferences carry over, or
 * null when there is nothing to move: Core settings were already saved, or
 * the old preferences are the defaults.
 */
export function migrateNotificationPreferences(
  legacy: unknown,
  current: import("../../shared/protocol").NotificationSettings,
): import("../../shared/protocol").NotificationSettings | null {
  if (current.customized) return null;
  const old = parseNotificationPreferences(legacy);
  const unchanged = JSON.stringify(old) === JSON.stringify(defaultNotificationPreferences);
  if (unchanged) return null;
  return {
    ...current,
    enabled: old.enabled,
    quiet_hours_enabled: old.quietHoursEnabled,
    quiet_start: old.quietStart,
    quiet_end: old.quietEnd,
    muted_agents: old.mutedAgents,
  };
}
