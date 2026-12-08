/**
 * Carries the Electron app's saved `luma.*` interface settings into this
 * webview's `localStorage` once. Runs before the renderer is imported,
 * because its stores read `localStorage` when first imported.
 */

export interface LegacySettingsSource {
  read(): Promise<Record<string, string> | null>;
  done(): Promise<void>;
}

/** Returns how many values were written. Never throws: the app must start. */
export async function importLegacySettings(source: LegacySettingsSource, storage: Storage): Promise<number> {
  let settings: Record<string, string> | null;
  try {
    settings = await source.read();
  } catch (error) {
    console.warn("[luma] could not read the Electron app's settings", error);
    return 0;
  }
  if (!settings) return 0;
  let written = 0;
  try {
    for (const [key, value] of Object.entries(settings)) {
      if (!key.startsWith("luma.") || typeof value !== "string") continue;
      // A value this app already saved is newer than Electron's.
      if (storage.getItem(key) !== null) continue;
      storage.setItem(key, value);
      written += 1;
    }
  } catch (error) {
    // Not marked done, so the next start tries again.
    console.warn("[luma] could not import the Electron app's settings", error);
    return written;
  }
  try {
    await source.done();
  } catch (error) {
    console.warn("[luma] could not record the settings import", error);
  }
  return written;
}
