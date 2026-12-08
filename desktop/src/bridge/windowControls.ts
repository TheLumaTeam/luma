// The Tauri window has no system title bar on Windows and Linux, so Luma draws
// minimize, maximize and close itself. macOS keeps its native traffic lights
// over the page. On every system, presses on the title areas move the window.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { startsWindowDrag } from "./windowRegions";
import "./windowControls.css";

const ICONS = {
  minimize: '<path d="M0.5 5.5h9" />',
  maximize: '<rect x="0.5" y="0.5" width="9" height="9" rx="1" />',
  restore: '<rect x="0.5" y="2.5" width="7" height="7" rx="1" /><path d="M2.5 2.5v-1a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />',
  close: '<path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />',
};

function button(name: string, label: string, action: () => Promise<void>): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = `luma-window-button luma-window-${name}`;
  element.setAttribute("aria-label", label);
  element.title = label;
  element.tabIndex = -1;
  element.addEventListener("click", () => { void action(); });
  return element;
}

function setIcon(element: HTMLElement, icon: keyof typeof ICONS) {
  element.innerHTML = `<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">${ICONS[icon]}</svg>`;
}

function mountButtons() {
  const appWindow = getCurrentWindow();
  const controls = document.createElement("div");
  controls.className = "luma-window-controls";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Window");

  const minimize = button("minimize", "Minimize", () => appWindow.minimize());
  const maximize = button("maximize", "Maximize", () => appWindow.toggleMaximize());
  const close = button("close", "Close", () => appWindow.close());
  setIcon(minimize, "minimize");
  setIcon(close, "close");
  controls.append(minimize, maximize, close);

  const refresh = async () => {
    const [maximized, fullscreen] = await Promise.all([appWindow.isMaximized(), appWindow.isFullscreen()]);
    setIcon(maximize, maximized ? "restore" : "maximize");
    maximize.setAttribute("aria-label", maximized ? "Restore" : "Maximize");
    maximize.title = maximized ? "Restore" : "Maximize";
    controls.hidden = fullscreen;
  };
  setIcon(maximize, "maximize");
  void refresh();
  void appWindow.onResized(() => { void refresh(); });

  const attach = () => document.body.append(controls);
  if (document.body) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });
}

export function installWindowControls(platform: string) {
  document.documentElement.dataset.windowControls = platform === "darwin" ? "native" : "custom";
  if (platform !== "darwin") mountButtons();

  const appWindow = getCurrentWindow();
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element) || !startsWindowDrag(event.target)) return;
    event.preventDefault();
    // A second press is a double-click on the title area.
    void (event.detail === 2 ? appWindow.toggleMaximize() : appWindow.startDragging());
  });
}
