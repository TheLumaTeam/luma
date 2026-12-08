// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../renderer.d.ts" />
import { invoke } from "@tauri-apps/api/core";
import { installContextMenu } from "./contextMenu";
import { createBridge } from "./index";
import { importLegacySettings } from "./legacySettings";
import { installNotifications } from "./notifications";
import { ready } from "./transport";
import { installWindowControls } from "./windowControls";

window.luma = createBridge();
installWindowControls(window.luma.platform);
installContextMenu();

const legacySettings = importLegacySettings({
  read: () => invoke<Record<string, string> | null>("legacy_settings"),
  done: () => invoke<void>("legacy_settings_done"),
}, window.localStorage);

// The renderer reads window.luma, and its stores read localStorage, as soon as
// it is imported.
void Promise.all([
  legacySettings,
  installNotifications().catch((error: unknown) => console.warn("[luma] notification integration unavailable", error)),
])
  .then(() => ready())
  .then(() => import("../renderer"));
