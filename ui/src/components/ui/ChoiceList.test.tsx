import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import { useState } from "react";

import { KEY, click, hover, locate, plain, tick, wheel } from "../../testing/keys";
import { ActionRow } from "./ActionRow";
import { ChoiceList } from "./ChoiceList";
import type { Choice } from "./choices";
import { KeyHints } from "./KeyHints";

afterEach(cleanup);

const items = (...ids: string[]): Choice[] => ids.map((id) => ({ id, label: `row ${id}` }));

function Harness({
  list,
  start = 0,
  maxRows,
  onActivate,
  onMove,
}: {
  list: Choice[];
  start?: number;
  maxRows?: number;
  onActivate: (id: string) => void;
  onMove?: (index: number) => void;
}) {
  const [index, setIndex] = useState(start);
  return (
    <ChoiceList
      items={list}
      index={index}
      maxRows={maxRows}
      active
      onIndexChange={(next) => {
        onMove?.(next);
        setIndex(next);
      }}
      onActivate={onActivate}
    />
  );
}

async function mount(element: React.ReactElement) {
  const view = render(element);
  await tick();
  const send = async (data: string) => {
    view.stdin.write(data);
    await tick();
  };
  return { ...view, send };
}

describe("ChoiceList", () => {
  test("marks the highlighted row", async () => {
    const view = await mount(<Harness list={items("a", "b")} onActivate={() => {}} />);
    expect(plain(view.lastFrame())).toContain("❯ row a");
    expect(plain(view.lastFrame())).toContain("  row b");
  });

  test("Down then Enter activates the second row", async () => {
    const chosen: string[] = [];
    const view = await mount(<Harness list={items("a", "b", "c")} onActivate={(id) => chosen.push(id)} />);
    await view.send(KEY.down);
    await view.send(KEY.enter);
    expect(chosen).toEqual(["b"]);
  });

  test("Enter on an empty list does nothing", async () => {
    const chosen: string[] = [];
    const view = await mount(<Harness list={[]} onActivate={(id) => chosen.push(id)} />);
    await view.send(KEY.enter);
    await view.send(KEY.down);
    await view.send(KEY.enter);
    expect(chosen).toEqual([]);
  });

  test("when rows disappear, Enter activates one that remains", async () => {
    const chosen: string[] = [];
    const record = (id: string) => chosen.push(id);
    const view = await mount(<Harness list={items("a", "b", "c")} start={2} onActivate={record} />);
    view.rerender(<Harness list={items("a")} start={2} onActivate={record} />);
    await tick();
    expect(plain(view.lastFrame())).toContain("❯ row a");
    await view.send(KEY.enter);
    expect(chosen).toEqual(["a"]);
  });

  test("hover moves the highlight once per row and activates nothing", async () => {
    const chosen: string[] = [];
    const moves: number[] = [];
    const view = await mount(
      <Harness list={items("a", "b", "c")} onActivate={(id) => chosen.push(id)} onMove={(i) => moves.push(i)} />,
    );
    const target = locate(view.lastFrame(), "row c");
    for (const x of [0, 1, 2, 3]) await view.send(hover(target.x + x, target.y));
    expect(moves).toEqual([2]);
    expect(chosen).toEqual([]);
    expect(plain(view.lastFrame())).toContain("❯ row c");
  });

  test("a click anywhere on a row activates it", async () => {
    const chosen: string[] = [];
    const view = await mount(<Harness list={items("a", "b")} onActivate={(id) => chosen.push(id)} />);
    await view.send(click(60, locate(view.lastFrame(), "row b").y));
    expect(chosen).toEqual(["b"]);
  });

  test("a drag over a row activates nothing", async () => {
    const chosen: string[] = [];
    const view = await mount(<Harness list={items("a", "b")} onActivate={(id) => chosen.push(id)} />);
    const { y } = locate(view.lastFrame(), "row b");
    await view.send(`\u001B[<32;5;${y + 1}M`);
    await view.send(`\u001B[<0;5;${y + 1}m`);
    expect(chosen).toEqual([]);
  });

  test("scrolls with arrows and the wheel, and says there is more", async () => {
    const view = await mount(<Harness list={items("a", "b", "c", "d", "e", "f")} maxRows={3} onActivate={() => {}} />);
    expect(plain(view.lastFrame())).toContain("↓ more");
    expect(plain(view.lastFrame())).not.toContain("↑ more");
    await view.send(wheel(2, 0, "down"));
    expect(plain(view.lastFrame())).toContain("❯ row d");
    expect(plain(view.lastFrame())).toContain("↑ more");
    for (let i = 0; i < 4; i++) await view.send(KEY.down);
    expect(plain(view.lastFrame())).toContain("❯ row f");
    expect(plain(view.lastFrame())).not.toContain("↓ more");
  });

  test("typed terminal reports are not keys", async () => {
    const chosen: string[] = [];
    const view = await mount(<Harness list={items("a", "b")} onActivate={(id) => chosen.push(id)} />);
    await view.send("\u001B[12;1R");
    expect(chosen).toEqual([]);
  });
});

test("clicking an action word runs it; its key is shown beside it", async () => {
  const run: string[] = [];
  const view = await mount(
    <ActionRow
      active
      actions={[
        { id: "chat", label: "chat", keyName: "c" },
        { id: "delete", label: "delete", keyName: "d" },
      ]}
      onAction={(id) => run.push(id)}
    />,
  );
  expect(plain(view.lastFrame())).toContain("chat c");
  const target = locate(view.lastFrame(), "delete");
  await view.send(click(target.x, target.y));
  expect(run).toEqual(["delete"]);
});

test("key hints end with a clickable way out", async () => {
  let closed = 0;
  const view = await mount(
    <KeyHints hints={["↑↓ move", "enter open"]} close={{ label: "esc close", onClose: () => closed++ }} />,
  );
  const target = locate(view.lastFrame(), "esc close");
  await view.send(click(target.x, target.y));
  expect(closed).toBe(1);
});
