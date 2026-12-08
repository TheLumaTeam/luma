import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Runs a Rust command. Rust reports failures as the user-visible message. */
export function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args).catch((reason: unknown) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    throw new Error(message.trim() || "Something went wrong. Please try again.");
  });
}

type Listener = (value: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
const registrations: Promise<unknown>[] = [];

/**
 * The interface expects a synchronous unsubscribe, so each event has one native
 * listener that fans out to local callbacks.
 */
export function subscribe<T>(event: string, callback: (value: T) => void): () => void {
  let set = listeners.get(event);
  if (!set) {
    const created = new Set<Listener>();
    listeners.set(event, (set = created));
    registrations.push(listen(event, ({ payload }) => created.forEach((each) => each(payload))));
  }
  const listener: Listener = (value) => callback(value as T);
  set.add(listener);
  return () => { set.delete(listener); };
}

/** Resolves once every native listener requested so far is registered. */
export async function ready(): Promise<void> {
  await Promise.all(registrations);
}
