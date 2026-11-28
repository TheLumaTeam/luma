import type { TextProps } from "ink";

import type { Mode } from "./terminalBackground";

type Color = NonNullable<TextProps["color"]>;

export type Token =
  | "hi"
  | "tx"
  | "dim"
  | "faint"
  | "acc"
  | "sel"
  | "add"
  | "addbg"
  | "rem"
  | "rembg"
  | "ctxbg";

const palettes: Record<Mode, Record<Token, Color>> = {
  dark: {
    hi: "#f4f5f7",
    tx: "#d3d5da",
    dim: "#9ba0aa",
    faint: "#6b707b",
    acc: "#9db1ff",
    sel: "#2a2f45",
    add: "#a3dbad",
    addbg: "#17321f",
    rem: "#f0a29c",
    rembg: "#3d1e1e",
    ctxbg: "#202226",
  },
  light: {
    hi: "#0d0e11",
    tx: "#2b2e35",
    dim: "#5a5f6a",
    faint: "#767b86",
    acc: "#2f4fc4",
    sel: "#dfe4fb",
    add: "#14602a",
    addbg: "#dcf2e0",
    rem: "#9c2620",
    rembg: "#fbe0de",
    ctxbg: "#eef0f3",
  },
};

/** Old names, kept until every screen has moved to the tokens above. */
const aliases = {
  background: undefined,
  surface: "ctxbg",
  surfaceRaised: "sel",
  border: "faint",
  text: "tx",
  secondary: "dim",
  brand: "acc",
  user: "hi",
  tool: "dim",
  plan: "acc",
  muted: "dim",
  chrome: "faint",
  codeBackground: "ctxbg",
  assistant: "tx",
  success: "add",
  error: "rem",
  warning: "acc",
  danger: "rem",
  accent: "acc",
} satisfies Record<string, Token | undefined>;

export const theme = {} as Record<Token | keyof typeof aliases, Color | undefined>;

/** Fills `theme` in place. With `noColor`, markers and signs carry the meaning. */
export function setMode(mode: Mode, noColor = false): void {
  const palette = palettes[mode];
  for (const token of Object.keys(palette) as Token[])
    theme[token] = noColor ? undefined : palette[token];
  for (const [name, token] of Object.entries(aliases))
    theme[name as keyof typeof aliases] = token ? theme[token] : undefined;
}

setMode("dark");

export const glyphs = {
  logo: "◆",

  user: "›",
  assistant: "●",

  tool: "↳",
  plan: "◆",

  success: "✓",
  error: "✗",
  running: "·",

  arrow: "→",
  bullet: "•",
  divider: "─",

  input: "›",
} as const;
