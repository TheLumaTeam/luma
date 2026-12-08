import { describe, expect, test } from "bun:test";
import { startsWindowDrag } from "./windowRegions";

// A tiny element tree: each fake element knows its parent and which selectors
// it matches, which is all closest() and contains() need.
type Fake = { parent: Fake | null; matches: (selector: string) => boolean; closest(s: string): Fake | null; contains(o: Fake): boolean };
function element(parent: Fake | null, ...classes: string[]): Fake {
  const self: Fake = {
    parent,
    matches: (selector) => selector.split(", ").some((part) => classes.includes(part)),
    closest(selector) {
      for (let node: Fake | null = self; node; node = node.parent) if (node.matches(selector)) return node;
      return null;
    },
    contains(other) {
      for (let node: Fake | null = other; node; node = node.parent) if (node === self) return true;
      return false;
    },
  };
  return self;
}

describe("window drag regions", () => {
  const body = element(null);
  const header = element(body, ".luma-conversation-header");
  const title = element(header);
  const button = element(header, "button");
  const icon = element(button);

  test("a press on a header or its text drags", () => {
    expect(startsWindowDrag(header)).toBe(true);
    expect(startsWindowDrag(title)).toBe(true);
  });

  test("a press on a control inside a header does not", () => {
    expect(startsWindowDrag(button)).toBe(false);
    expect(startsWindowDrag(icon)).toBe(false);
  });

  test("a press outside every drag region does not", () => {
    expect(startsWindowDrag(element(body, "button"))).toBe(false);
    expect(startsWindowDrag(element(body))).toBe(false);
  });

  test("a drag region inside a control still drags", () => {
    const label = element(body, "label");
    const inner = element(label, ".drag-region");
    expect(startsWindowDrag(inner)).toBe(true);
  });

  test("the window buttons never drag", () => {
    const controls = element(header, ".luma-window-controls");
    expect(startsWindowDrag(element(controls))).toBe(false);
  });
});
