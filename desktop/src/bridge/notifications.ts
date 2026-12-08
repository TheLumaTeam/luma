import { getCurrentWindow } from "@tauri-apps/api/window";
import { isPermissionGranted, onAction, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import type { RuntimeEvent } from "../../../shared/protocol";
import { defaultNotificationPreferences, parseNotificationPreferences, shouldNotify, type NotificationPreferences } from "../notificationPreferences";

function runtimeEvents(event: { type: string; data: unknown }): RuntimeEvent[] {
  if (event.type === "runtime_update" && typeof event.data === "object" && event.data !== null && "events" in event.data && Array.isArray(event.data.events)) {
    return event.data.events as RuntimeEvent[];
  }
  if (event.type === "runtime_notice" && typeof event.data === "object" && event.data !== null && "event" in event.data) {
    return [(event.data as { event: RuntimeEvent }).event];
  }
  return [];
}

async function bringWindowForward(): Promise<void> {
  const current = getCurrentWindow();
  if (await current.isMinimized()) await current.unminimize();
  await current.show();
  await current.setFocus();
}

export async function installNotifications(): Promise<void> {
  let preferences: NotificationPreferences = defaultNotificationPreferences;
  try {
    preferences = parseNotificationPreferences(await window.luma.getNotificationPreferences());
  } catch (error) {
    console.warn("[luma] could not load notification preferences", error);
  }

  window.addEventListener("luma:notification-preferences", (event) => {
    preferences = parseNotificationPreferences((event as CustomEvent<unknown>).detail);
  });

  try {
    await onAction((event) => {
      if (event.actionId !== "tap") return;
      const agentId = event.notification?.extra?.agentId;
      if (typeof agentId !== "string") return;
      // Like Electron: bring the window back before showing the Teammate.
      void bringWindowForward()
        .catch((error: unknown) => console.warn("[luma] could not focus the window", error))
        .finally(() => window.dispatchEvent(new CustomEvent("luma:open-teammate", { detail: agentId })));
    });
  } catch (error) {
    console.warn("[luma] could not register notification actions", error);
  }

  const currentWindow = getCurrentWindow();
  window.luma.onEvent((event) => {
    for (const item of runtimeEvents(event)) {
      if (item.event_type !== "teammate.notification" || !item.agent_id) continue;
      const payload = item.payload as { name?: unknown; body?: unknown; reason?: unknown };
      if (typeof payload.name !== "string" || typeof payload.body !== "string") continue;
      if (!shouldNotify(preferences, item.agent_id, new Date())) continue;
      const name = payload.name;
      const body = payload.body;
      const completed = payload.reason === "completed";
      const agentId = item.agent_id;
      void (async () => {
        try {
          if (await currentWindow.isFocused()) return;
          let permitted = await isPermissionGranted();
          if (!permitted) permitted = (await requestPermission()) === "granted";
          if (!permitted) return;
          sendNotification({
            title: completed ? `${name} finished` : name,
            body,
            extra: { agentId },
          });
        } catch (error) {
          console.warn("[luma] could not show Teammate notification", error);
        }
      })();
    }
  });
}
