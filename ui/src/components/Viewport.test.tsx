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
