/** Helpers for rendering tests. */

export const KEY = {
  up: "\u001B[A",
  down: "\u001B[B",
  enter: "\r",
  escape: "\u001B",
  tab: "\t",
  shiftTab: "\u001B[Z",
  backspace: "\u007F",
} as const;

/** Long enough for Ink to render, subscribe to input and flush a lone Escape. */
export const tick = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** SGR mouse reports at 0-based coordinates. */
export const click = (x: number, y: number) => `\u001B[<0;${x + 1};${y + 1}M`;
export const hover = (x: number, y: number) => `\u001B[<35;${x + 1};${y + 1}M`;
export const wheel = (x: number, y: number, direction: "up" | "down") =>
  `\u001B[<${direction === "up" ? 64 : 65};${x + 1};${y + 1}M`;

export const plain = (frame: string | undefined) =>
  (frame ?? "").replace(/\u001B\[[0-9;]*m/g, "");

/** The row and column where `text` first appears in a frame. */
export function locate(frame: string | undefined, text: string): { x: number; y: number } {
  const lines = plain(frame).split("\n");
  const y = lines.findIndex((line) => line.includes(text));
  if (y < 0) throw new Error(`"${text}" is not on screen:\n${lines.join("\n")}`);
  return { x: lines[y]!.indexOf(text), y };
}
