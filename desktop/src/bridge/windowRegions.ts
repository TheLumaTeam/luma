// Mirrors the -webkit-app-region rules in index.css, design.css, refine.css and
// CommandSurfaces.css. Electron reads that CSS; Tauri ignores it, so the bridge
// starts window drags itself from these selectors.
export const DRAG_SELECTOR = [
  ".drag-region",
  ".luma-sidebar-brand",
  ".luma-conversation-header",
  ".luma-teammate-header",
  ".luma-session-tabs",
].join(", ");

export const NO_DRAG_SELECTOR = [
  "button", "a", "input", "select", "textarea", "label", "summary",
  "[role=\"tab\"]", "[role=\"button\"]", "[role=\"menuitem\"]",
  ".no-drag", ".luma-command-surfaces", ".luma-window-controls",
].join(", ");

type RegionNode<T> = { closest(selector: string): T | null; contains(other: T): boolean };

/** True when a press on `target` should move the window. */
export function startsWindowDrag<T extends RegionNode<T>>(target: T): boolean {
  const region = target.closest(DRAG_SELECTOR);
  if (!region) return false;
  const control = target.closest(NO_DRAG_SELECTOR);
  // A control outside the drag region (an ancestor of it) does not cancel it.
  return !control || !region.contains(control);
}
