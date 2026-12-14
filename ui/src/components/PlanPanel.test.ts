import { describe, expect, test } from "bun:test";

import { parsePlanSteps } from "./PlanPanel";

describe("parsePlanSteps", () => {
  test("extracts ordered and unordered Markdown steps", () => {
    expect(parsePlanSteps("# Plan\n\n1. Inspect the UI\n2) Add tests\n- Verify the build")).toEqual([
      { id: "0", text: "Inspect the UI" },
      { id: "1", text: "Add tests" },
      { id: "2", text: "Verify the build" },
    ]);
  });

  test("accepts Markdown task checkboxes", () => {
    expect(parsePlanSteps("- [ ] First\n- [x] Second").map((step) => step.text)).toEqual([
      "First",
      "Second",
    ]);
  });

  test("returns no steps for prose without a list", () => {
    expect(parsePlanSteps("Review the current implementation first.")).toEqual([]);
  });
});
