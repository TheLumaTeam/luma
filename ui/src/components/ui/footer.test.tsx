import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import { click, locate, plain, tick } from "../../testing/keys";
import { Footer, PlaceFooter } from "./Footer";
import { footerParts } from "./footerParts";

afterEach(cleanup);

const base = { branch: "feat/usage-tracking", model: "gpt-5", autoMode: false, contextTokens: 76_000, columns: 100 };

describe("footerParts", () => {
  test("shows the project and branch, or just the name", () => {
    expect(footerParts(base).left).toBe("luma  feat/usage-tracking");
    expect(footerParts({ ...base, branch: undefined }).left).toBe("luma");
  });
  test("drops project and branch when narrow", () => {
    expect(footerParts({ ...base, columns: 48 }).left).toBe("");
  });
  test("shows all four execution modes", () => {
    expect(footerParts(base).mode).toBe("NORMAL");
    expect(footerParts({ ...base, autoMode: true }).mode).toBe("AUTO");
    expect(footerParts({ ...base, executionMode: "plan" }).mode).toBe("PLAN");
    expect(footerParts({ ...base, executionMode: "yolo" }).mode).toBe("YOLO");
  });
  test("rounds context tokens, and says only the number when narrow", () => {
    expect(footerParts({ ...base, contextTokens: 41_234 }).context).toBe("41k context");
    expect(footerParts({ ...base, contextTokens: 850 }).context).toBe("850 context");
    expect(footerParts({ ...base, columns: 48 }).context).toBe("76k");
  });
  test("hides context until there is usage", () => {
    expect(footerParts({ ...base, contextTokens: null }).context).toBeNull();
  });
});

test("model, mode and context can each be clicked", async () => {
  const clicked: string[] = [];
  const view = render(
    <Footer {...base} onModel={() => clicked.push("model")} onToggleMode={() => clicked.push("mode")} onContext={() => clicked.push("context")} />,
  );
  await tick();
  for (const text of ["gpt-5", "NORMAL", "76k context"]) {
    const at = locate(view.lastFrame(), text);
    view.stdin.write(click(at.x + 1, at.y));
    await tick();
  }
  expect(clicked).toEqual(["model", "mode", "context"]);
});

test("a long branch and model name stay on one line", async () => {
  const view = render(
    <Footer {...base} branch={"feature/".repeat(20)} model={"model-".repeat(20)} onModel={() => {}} onToggleMode={() => {}} onContext={() => {}} />,
  );
  await tick();
  const lines = plain(view.lastFrame()).split("\n");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("76k context");
});

test("the place footer names where you are and offers a way back", async () => {
  let back = 0;
  const view = render(<PlaceFooter left="Teammates" back={{ label: "esc back to Luma", onBack: () => back++ }} />);
  await tick();
  expect(plain(view.lastFrame())).toContain("Teammates   esc back to Luma");
  const at = locate(view.lastFrame(), "esc back");
  view.stdin.write(click(at.x, at.y));
  await tick();
  expect(back).toBe(1);
});
