// Terminal reports can arrive split across two reads. Driven through Ink itself,
// with the repo's patch applied.
import { afterEach, describe, expect, test } from "bun:test";
import { Text, useInput } from "ink";
import { cleanup, render } from "ink-testing-library";

import { tick } from "./testing/keys";

afterEach(cleanup);

async function typed(parts: string[], gap: number, settle = 80) {
  const events: string[] = [];
  function Probe() {
    useInput((input, key) => void events.push(key.escape ? "<escape>" : input));
    return <Text> </Text>;
  }
  const view = render(<Probe />);
  await tick();
  for (const part of parts) {
    view.stdin.write(part);
    await tick(gap);
  }
  await tick(settle);
  return events;
}

describe("a report split across reads", () => {
  test("a mouse report split in its numbers is one report", async () => {
    expect(await typed(["\u001B[<35;10", ";5M"], 5)).toEqual(["[<35;10;5M"]);
    cleanup();
    expect(await typed(["\u001B[<35;10", ";5M"], 120)).toEqual(["[<35;10;5M"]);
  });
  test("a split straight after the escape byte is not an Escape key", async () => {
    expect(await typed(["\u001B", "[<35;10;5M"], 4)).toEqual(["[<35;10;5M"]);
  });
  test("a split background reply is one report", async () => {
    const events = await typed(["\u001B]11;rgb:1414/", "1515/1818\u0007"], 120);
    expect(events).toHaveLength(1);
    expect(events[0]).toContain("rgb:1414/1515/1818");
  });
  test("a report that never finishes is dropped, not typed", async () => {
    expect(await typed(["\u001B[<35;10"], 5, 700)).toEqual([]);
  });
  test("the Escape key still arrives quickly", async () => {
    expect(await typed(["\u001B"], 5)).toEqual(["<escape>"]);
  });
});
