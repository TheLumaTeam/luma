import { afterEach, expect, test } from "bun:test";
import { Box, Text } from "ink";
import { cleanup, render } from "ink-testing-library";

import { plain, tick } from "../testing/keys";
import { Viewport } from "./Viewport";

afterEach(cleanup);

const content = Array.from({ length: 6 }, (_, block) => (
  <Box key={block} flexDirection="column" marginTop={1}>
    <Text>block {block} first</Text>
    <Text>block {block} second</Text>
    <Text>block {block} third</Text>
  </Box>
));

test("a full screen cuts whole rows from the top, never from the middle", async () => {
  const view = render(
    <Box flexDirection="column" height={9}>
      <Viewport fill>{content}</Viewport>
      <Text>input</Text>
    </Box>,
  );
  await tick();
  expect(plain(view.lastFrame()).split("\n").map((line) => line.trimEnd())).toEqual([
    "",
    "block 4 first",
    "block 4 second",
    "block 4 third",
    "",
    "block 5 first",
    "block 5 second",
    "block 5 third",
    "input",
  ]);
});

const lines = (view: { lastFrame: () => string | undefined }) =>
  plain(view.lastFrame()).split("\n").map((line) => line.trimEnd());

test("scrolling moves the window up by lines, and says how tall things are", async () => {
  const sizes: Array<{ view: number; content: number }> = [];
  const screen = (scroll: number) => (
    <Box flexDirection="column" height={9}>
      <Viewport fill scroll={scroll} onMeasure={(size) => sizes.push(size)}>
        {content}
      </Viewport>
      <Text>input</Text>
    </Box>
  );
  const view = render(screen(0));
  await tick();
  expect(sizes.at(-1)).toEqual({ view: 8, content: 24 });

  // Two lines up: the end is cut, and lines above it come into view.
  view.rerender(screen(2));
  await tick();
  expect(lines(view)).toEqual([
    "block 3 second",
    "block 3 third",
    "",
    "block 4 first",
    "block 4 second",
    "block 4 third",
    "",
    "block 5 first",
    "input",
  ]);

  // All the way up (content minus window) shows the first line of the transcript.
  view.rerender(screen(16));
  await tick();
  expect(lines(view).slice(0, 3)).toEqual(["", "block 0 first", "block 0 second"]);
});

test("short content stays at the top", async () => {
  const view = render(
    <Box flexDirection="column" height={9}>
      <Viewport fill>
        <Text>only line</Text>
      </Viewport>
      <Text>input</Text>
    </Box>,
  );
  await tick();
  expect(plain(view.lastFrame()).split("\n")[0]).toBe("only line");
});
