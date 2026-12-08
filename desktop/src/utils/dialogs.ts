/**
 * In-app confirmation and alert dialogs.
 *
 * Tauri's webviews do not show `window.confirm` or `window.alert`: they return
 * at once without drawing anything. Every caller awaits these instead, and
 * `DialogHost` draws the one open request.
 */

export type DialogKind = "confirm" | "alert";

export interface DialogRequest {
  id: number;
  kind: DialogKind;
  message: string;
  /** Label of the accepting button. */
  confirmLabel: string;
  /** Marks a confirmation that deletes or discards something. */
  danger: boolean;
}

export interface ConfirmOptions {
  confirmLabel?: string;
  danger?: boolean;
}

type Pending = DialogRequest & { settle: (accepted: boolean) => void };

let current: Pending | null = null;
let nextId = 1;
let hosts = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function open(kind: DialogKind, message: string, options: ConfirmOptions): Promise<boolean> {
  // Without a mounted host nothing could ever answer, so refuse instead of
  // leaving the caller waiting.
  if (hosts === 0) return Promise.resolve(false);
  // One dialog at a time: a newer request dismisses the older one.
  current?.settle(false);
  return new Promise<boolean>((resolve) => {
    const request: Pending = {
      id: nextId++,
      kind,
      message,
      confirmLabel: options.confirmLabel ?? (kind === "alert" ? "OK" : "Confirm"),
      danger: options.danger ?? false,
      settle: (accepted) => {
        if (current === request) {
          current = null;
          notify();
        }
        resolve(accepted);
      },
    };
    current = request;
    notify();
  });
}

/** Asks the user to confirm; resolves true only when they accept. */
export function confirmAction(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  return open("confirm", message, options);
}

/** Shows a message and resolves once the user dismisses it. */
export async function alertUser(message: string): Promise<void> {
  await open("alert", message, {});
}

export const dialogQueue = {
  current(): DialogRequest | null {
    if (!current) return null;
    const { id, kind, message, confirmLabel, danger } = current;
    return { id, kind, message, confirmLabel, danger };
  },
  resolve(accepted: boolean): void {
    current?.settle(accepted);
  },
  subscribe(callback: () => void): () => void {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  },
  /** Called by `DialogHost` while it is mounted. */
  attachHost(): () => void {
    hosts += 1;
    return () => {
      hosts -= 1;
      if (hosts === 0) current?.settle(false);
    };
  },
};
