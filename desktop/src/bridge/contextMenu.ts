import { invoke } from "@tauri-apps/api/core";
import { Menu, MenuItem, PredefinedMenuItem } from "@tauri-apps/api/menu";

/** What was under the pointer when the user right-clicked. */
export interface ContextTarget {
  /** A web link under the pointer, if any. */
  link: string | null;
  /** Text fields and editors keep the webview's own menu (spelling, editing). */
  editable: boolean;
  /** Selected text in the page. */
  selection: string;
}

export type ContextAction = "open-link" | "copy-link" | "copy" | "select-all";
export type ContextPlan = { kind: "native" } | { kind: "none" } | { kind: "menu"; items: (ContextAction | "separator")[] };

const WEB_LINK = /^https?:\/\//i;

/**
 * Electron shows a menu for links, editable fields and selections, and no
 * browser Reload or Inspect. Editable fields keep the webview's menu, which
 * carries the spelling suggestions and editing commands; everything else
 * gets Luma's own menu or none.
 */
export function contextMenuPlan(target: ContextTarget): ContextPlan {
  const items: (ContextAction | "separator")[] = [];
  if (target.link && WEB_LINK.test(target.link)) items.push("open-link", "copy-link");
  if (target.editable) return items.length ? { kind: "menu", items } : { kind: "native" };
  if (target.selection.trim()) {
    if (items.length) items.push("separator");
    items.push("copy", "select-all");
  }
  return items.length ? { kind: "menu", items } : { kind: "none" };
}

function isEditable(element: Element | null): boolean {
  if (!element) return false;
  const field = element.closest("input, textarea, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']");
  if (!field) return false;
  if (field instanceof HTMLInputElement) {
    return !field.readOnly && !field.disabled && !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(field.type);
  }
  if (field instanceof HTMLTextAreaElement) return !field.readOnly && !field.disabled;
  return true;
}

function describeTarget(event: MouseEvent): ContextTarget {
  const element = event.target instanceof Element ? event.target : null;
  const anchor = element?.closest("a[href]") as HTMLAnchorElement | null;
  return {
    link: anchor?.href ?? null,
    editable: isEditable(element),
    selection: window.getSelection()?.toString() ?? "",
  };
}

async function run(action: ContextAction, target: ContextTarget): Promise<void> {
  switch (action) {
    case "open-link":
      if (target.link) await invoke("open_external_url", { url: target.link });
      return;
    case "copy-link":
      if (target.link) await navigator.clipboard.writeText(target.link);
      return;
    case "copy":
    case "select-all":
      // Native items: the system performs these on the focused webview.
      return;
  }
}

const LABELS: Record<ContextAction, string> = {
  "open-link": "Open Link in Browser",
  "copy-link": "Copy Link Address",
  copy: "Copy",
  "select-all": "Select All",
};

async function showMenu(items: (ContextAction | "separator")[], target: ContextTarget): Promise<void> {
  const entries = await Promise.all(items.map((item) => item === "separator"
    ? PredefinedMenuItem.new({ item: "Separator" })
    : item === "copy"
      ? PredefinedMenuItem.new({ item: "Copy", text: LABELS.copy })
      : item === "select-all"
        ? PredefinedMenuItem.new({ item: "SelectAll", text: LABELS["select-all"] })
        : MenuItem.new({
      text: LABELS[item],
      action: () => {
        void run(item, target).catch((error: unknown) => console.warn(`[luma] ${LABELS[item]} failed`, error));
      },
    })));
  const menu = await Menu.new({ items: entries });
  try {
    await menu.popup();
  } finally {
    // Free the native menu once it has closed. Its items' actions still
    // arrive, because they are separate resources.
    window.setTimeout(() => { void menu.close().catch(() => undefined); }, 30_000);
  }
}

/** Replaces the webview's browser menu with Electron's choices. */
export function installContextMenu(): void {
  window.addEventListener("contextmenu", (event) => {
    // Components with their own menu (the editor, file trees) handle it.
    if (event.defaultPrevented) return;
    const target = describeTarget(event);
    const plan = contextMenuPlan(target);
    if (plan.kind === "native") return;
    event.preventDefault();
    if (plan.kind === "menu") {
      void showMenu(plan.items, target).catch((error: unknown) => console.warn("[luma] could not show the context menu", error));
    }
  });
}
