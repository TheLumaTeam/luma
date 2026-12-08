import { describe, expect, test } from "bun:test";
import { importLegacySettings, type LegacySettingsSource } from "./legacySettings";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  failWrites = false;
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.values.set(key, value);
  }
}

function source(settings: Record<string, string> | null | Error): LegacySettingsSource & { marked: number } {
  return {
    marked: 0,
    async read() {
      if (settings instanceof Error) throw settings;
      return settings;
    },
    async done() { this.marked += 1; },
  };
}

describe("importLegacySettings", () => {
  test("imports luma values and marks the import done", async () => {
    const storage = new MemoryStorage();
    const from = source({ "luma.theme": "dark", "luma.workspace": "{\"projects\":[]}", "other.key": "x" });
    expect(await importLegacySettings(from, storage)).toBe(2);
    expect(storage.getItem("luma.theme")).toBe("dark");
    expect(storage.getItem("other.key")).toBeNull();
    expect(from.marked).toBe(1);
  });

  test("existing values are not overwritten", async () => {
    const storage = new MemoryStorage();
    storage.setItem("luma.theme", "light");
    const from = source({ "luma.theme": "dark", "luma.accent": "blue" });
    expect(await importLegacySettings(from, storage)).toBe(1);
    expect(storage.getItem("luma.theme")).toBe("light");
    expect(storage.getItem("luma.accent")).toBe("blue");
  });

  test("a failed write does not mark done", async () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    const from = source({ "luma.theme": "dark" });
    await importLegacySettings(from, storage);
    expect(from.marked).toBe(0);
  });

  test("a failed read still starts the app", async () => {
    const from = source(new Error("unreadable"));
    expect(await importLegacySettings(from, new MemoryStorage())).toBe(0);
    expect(from.marked).toBe(0);
  });

  test("nothing to import leaves storage alone", async () => {
    const storage = new MemoryStorage();
    const from = source(null);
    expect(await importLegacySettings(from, storage)).toBe(0);
    expect(storage.length).toBe(0);
    expect(from.marked).toBe(0);
  });
});
