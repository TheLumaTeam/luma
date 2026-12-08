import { useSyncExternalStore } from "react";

/**
 * Developer mode shows commands, file paths, code and raw tool data in chats.
 * Off by default: chats then describe each step in plain words.
 */

const KEY = "luma.developer-mode";
const listeners = new Set<() => void>();

function read() {
  try { return window.localStorage.getItem(KEY) === "true"; }
  catch { return false; }
}

let current = read();

function notify() {
  for (const listener of listeners) listener();
}

export function setDeveloperMode(enabled: boolean) {
  current = enabled;
  try { window.localStorage.setItem(KEY, String(enabled)); }
  catch { /* The setting still applies for this session. */ }
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Keep other windows of the app in step.
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) { current = read(); notify(); }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useDeveloperMode() {
  return useSyncExternalStore(subscribe, () => current, () => false);
}
