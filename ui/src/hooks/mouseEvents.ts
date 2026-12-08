/** Decoding of SGR mouse reports. */

export type TerminalMouseEvent = {
  x: number;
  y: number;
  button: number;
  action: "press" | "release" | "wheel" | "move";
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  wheelDirection: "up" | "down" | null;
};

/** Button presses, drags, hover, and SGR coordinates. */
export const MOUSE_ENABLE = "\u001B[?1002h\u001B[?1003h\u001B[?1006h";
export const MOUSE_DISABLE = "\u001B[?1006l\u001B[?1003l\u001B[?1002l";

/** `x` and `y` are 0-based terminal coordinates. */
export function parseMouseInput(input: string): TerminalMouseEvent | null {
  const match = /^\u001B?\[<(\d+);(\d+);(\d+)([Mm])$/.exec(input);
  if (!match) return null;
  const code = Number(match[1]);
  const wheel = (code & 64) !== 0;
  return {
    x: Number(match[2]) - 1,
    y: Number(match[3]) - 1,
    button: code & 3,
    action: wheel
      ? "wheel"
      : match[4] === "m"
        ? "release"
        : (code & 32) !== 0
          ? "move"
          : "press",
    shift: (code & 4) !== 0,
    alt: (code & 8) !== 0,
    ctrl: (code & 16) !== 0,
    wheelDirection: wheel ? ((code & 1) === 0 ? "up" : "down") : null,
  };
}

/**
 * The terminal row on which Ink's output starts, given where the cursor sits
 * just after it. Negative once the output is taller than the screen.
 */
export function screenOrigin(cursorRow: number, height: number, rows: number): number {
  if (height >= rows) return rows - height;
  return Math.max(0, cursorRow - height - 1);
}
