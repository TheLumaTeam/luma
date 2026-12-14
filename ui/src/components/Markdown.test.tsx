import { describe, expect, test } from "bun:test";
import { isValidElement, type ReactElement } from "react";

import { theme } from "../theme";
import { highlightedCode } from "./Markdown";

describe("code highlighting", () => {
  test("renders language tokens with semantic Ink colors", () => {
    const nodes = highlightedCode('const answer: string = "ready";', "typescript");
    const colored = nodes.filter((node): node is ReactElement<{ color?: string }> => isValidElement(node));
    expect(colored.some((node) => node.props.color === theme.acc)).toBe(true);
    expect(colored.some((node) => node.props.color === theme.add)).toBe(true);
  });

  test("auto-detects a language when the fence has no language", () => {
    const nodes = highlightedCode("def greet(name):\n    return f'hi {name}'");
    expect(nodes.some(isValidElement)).toBe(true);
  });

  test("leaves unknown explicit languages readable", () => {
    expect(highlightedCode("plain words", "not-a-real-language")).toEqual(["plain words"]);
  });
});
