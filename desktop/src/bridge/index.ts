import { createNativeMethods } from "./native";
import { createProtocolMethods } from "./protocol";
import { call, subscribe } from "./transport";

declare global {
  interface Window { __LUMA_PLATFORM__?: string }
}

/** window.luma for Tauri. Methods not ported yet say so. */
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
      if (name.startsWith("on")) return () => () => undefined;
      return () => Promise.reject(new Error("Not available yet."));
    },
  }) as unknown as Window["luma"];
}
