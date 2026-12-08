import { createNativeMethods } from "./native";
import { createProtocolMethods } from "./protocol";
import { call, subscribe } from "./transport";

declare global {
  interface Window { __LUMA_PLATFORM__?: string }
}

/** window.luma for Tauri. Every renderer API is backed by a native command or event. */
export function createBridge(): Window["luma"] {
  const methods: Record<string, unknown> = {
    platform: window.__LUMA_PLATFORM__ ?? "linux",
    ...createProtocolMethods({
      call,
      subscribe,
      workspacePath: async () => (await call<{ path: string }>("get_workspace")).path,
    }),
    ...createNativeMethods({ call, subscribe }),
  };
  return new Proxy(methods, {
    get(target, name) {
      if (typeof name !== "string" || name in target) return target[name as string];
      return () => Promise.reject(new Error(`The Tauri desktop bridge does not implement ${name}.`));
    },
  }) as unknown as Window["luma"];
}
