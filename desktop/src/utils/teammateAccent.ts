/**
 * The Teammates workspace takes its accent from the selected teammate's
 * mascot colour. Mascot colours are light pastels: right as they are on the
 * dark ground, but too faint on the light one, so light mode uses a deeper
 * shade of the same hue. Each comes with the text colour to put on it.
 */

export type TeammateAccent = { dark: string; onDark: string; light: string; onLight: string };

const INK = "#121316";
const WHITE = "#ffffff";
const LIGHT_GROUND = "#f3f4f6";

function parse(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex([r, g, b]: [number, number, number]) {
  return `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(hex: string) {
  const rgb = parse(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

function readableOn(background: string) {
  return contrastRatio(background, INK) >= contrastRatio(background, WHITE) ? INK : WHITE;
}

/** Mix toward black until white text on it, and it on the light ground, both read. */
function deepen(rgb: [number, number, number]) {
  for (let step = 0; step <= 20; step += 1) {
    const amount = 1 - step * 0.04;
    const candidate = toHex([rgb[0] * amount, rgb[1] * amount, rgb[2] * amount]);
    if (contrastRatio(candidate, WHITE) >= 4.5 && contrastRatio(candidate, LIGHT_GROUND) >= 3) return candidate;
  }
  return toHex([rgb[0] * 0.2, rgb[1] * 0.2, rgb[2] * 0.2]);
}

export function teammateAccent(color: string): TeammateAccent | null {
  const rgb = parse(color);
  if (!rgb) return null;
  const dark = toHex(rgb);
  const light = deepen(rgb);
  return { dark, onDark: readableOn(dark), light, onLight: readableOn(light) };
}
