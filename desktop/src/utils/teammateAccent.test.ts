import { expect, test } from "bun:test";
import { contrastRatio, teammateAccent } from "./teammateAccent";

const MASCOT_COLORS = ["#9298ed", "#67c9ae", "#ed9b7d", "#e5bd70", "#b49be8", "#6ebbd5", "#ee8eb8", "#a8b77b", "#f08b68", "#e5e5e5"];

test("the dark accent is the teammate's own colour", () => {
  expect(teammateAccent("#6ebbd5").dark).toBe("#6ebbd5");
});

test("text on the accent is readable for every mascot colour, in both appearances", () => {
  for (const color of MASCOT_COLORS) {
    const accent = teammateAccent(color);
    expect(contrastRatio(accent.dark, accent.onDark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(accent.light, accent.onLight)).toBeGreaterThanOrEqual(4.5);
  }
});

test("the light accent stands out on the light ground", () => {
  for (const color of MASCOT_COLORS) {
    expect(contrastRatio(teammateAccent(color).light, "#f3f4f6")).toBeGreaterThanOrEqual(3);
  }
});

test("a colour that is not a hex value gives no accent", () => {
  expect(teammateAccent("var(--x)")).toBeNull();
});
