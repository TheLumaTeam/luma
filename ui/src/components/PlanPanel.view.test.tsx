import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";

import { KEY, plain, tick } from "../testing/keys";
import { PlanPanel } from "./PlanPanel";

afterEach(cleanup);

describe("PlanPanel", () => {
  test("moves through steps and tracks local completion", async () => {
    const plan = ["1. Inspect the code", "2. Implement the change"].join(String.fromCharCode(10));
    const view = render(<PlanPanel plan={plan} visible onClose={() => {}} />);
    await tick();
    view.stdin.write(KEY.down);
    await tick();
    view.stdin.write(" ");
    await tick();
    expect(plain(view.lastFrame())).toContain("[x] Implement the change");
    expect(plain(view.lastFrame())).toContain("1/2 checked");
  });

  test("keeps long plans compact and follows the selected step", async () => {
    const plan = Array.from({ length: 8 }, (_, index) => `${index + 1}. Step ${index + 1}`).join(String.fromCharCode(10));
    const view = render(<PlanPanel plan={plan} visible onClose={() => {}} />);
    await tick();
    for (let index = 0; index < 6; index++) {
      view.stdin.write(KEY.down);
      await tick();
    }
    const frame = plain(view.lastFrame());
    expect(frame).toContain("Step 7");
    expect(frame).toContain("4–8 of 8 steps");
    expect(frame).not.toContain("Step 1");
  });

  test("Ctrl+C closes the plan panel without exiting its host TUI", async () => {
    let closed = 0;
    const view = render(<PlanPanel plan="1. Inspect the code" visible onClose={() => closed++} />);
    await tick();
    view.stdin.write("\u0003");
    await tick();
    expect(closed).toBe(1);
  });
});
