import { getCurrentWindow } from "@tauri-apps/api/window";
import { isPermissionGranted, onAction, requestPermission } from "@tauri-apps/plugin-notification";
import { migrateNotificationPreferences } from "../notificationPreferences";

async function bringWindowForward(): Promise<void> {
  const current = getCurrentWindow();
  if (await current.isMinimized()) await current.unminimize();
  await current.show();
  await current.setFocus();
}

/**
 * Notifications are shown by the app's native side, which the gateway hands
 * them to (see src-tauri/src/notifier.rs), so they arrive with every window
 * closed. The renderer only asks for permission, moves older desktop-only
 * preferences into Core once, and opens a Teammate when one is clicked.
 */
export async function installNotifications(): Promise<void> {
  try {
    if (!(await isPermissionGranted())) await requestPermission();
  } catch (error) {
    console.warn("[luma] could not request notification permission", error);
  }

  try {
    const [legacy, current] = await Promise.all([window.luma.getNotificationPreferences(), window.luma.getNotificationSettings()]);
    const migrated = migrateNotificationPreferences(legacy, current);
    if (migrated) await window.luma.saveNotificationSettings(migrated);
  } catch (error) {
    console.warn("[luma] could not move notification preferences to Core", error);
  }

  try {
    await onAction((event) => {
      if (event.actionId !== "tap") return;
      const agentId = event.notification?.extra?.agentId;
      if (typeof agentId !== "string") return;
      void bringWindowForward()
        .catch((error: unknown) => console.warn("[luma] could not focus the window", error))
        .finally(() => window.dispatchEvent(new CustomEvent("luma:open-teammate", { detail: agentId })));
    });
  } catch (error) {
    console.warn("[luma] could not register notification actions", error);
  }
}
