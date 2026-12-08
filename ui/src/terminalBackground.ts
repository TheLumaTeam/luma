/** Works out once, at startup, whether the terminal is dark or light. */

export type Mode = "dark" | "light";

/** A whole reply, terminator included. */
const OSC_REPLY = /\u001B?\]11;rgba?:[0-9a-f/]+(?:\u0007|\u001B\\)/i;
const QUERY = "\u001B]11;?\u0007";

export function parseOsc11(reply: string): Mode | null {
  const match = /\]11;rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i.exec(reply);
  if (!match) return null;
  const [red, green, blue] = match.slice(1, 4).map((digits) => {
    const value = parseInt(digits!, 16) / (16 ** digits!.length - 1);
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  return luminance > 0.5 ? "light" : "dark";
}

export function modeFromColorFgBg(value: string | undefined): Mode | null {
  const field = value?.split(";").at(-1);
  if (!field || !/^\d+$/.test(field)) return null;
  const color = Number(field);
  if (color === 7 || color === 15) return "light";
  return color <= 6 || color === 8 ? "dark" : null;
}

export async function detectMode(
  env: Record<string, string | undefined>,
  query: () => Promise<string | null>,
): Promise<Mode> {
  const chosen = env.LUMA_THEME?.toLowerCase();
  if (chosen === "dark" || chosen === "light") return chosen;
  const reply = await query();
  return (reply ? parseOsc11(reply) : null) ?? modeFromColorFgBg(env.COLORFGBG) ?? "dark";
}

/** A background report, including one that arrives after we stopped waiting. */
export function isOscReply(input: string): boolean {
  return /^\u001B?\]11;rgba?:[0-9a-f/]+(?:\u0007|\u001B\\)?$/i.test(input);
}

type QueryInput = Pick<
  NodeJS.ReadStream,
  | "isTTY"
  | "isRaw"
  | "setRawMode"
  | "setEncoding"
  | "read"
  | "unshift"
  | "on"
  | "removeListener"
  | "pause"
  | "ref"
  | "unref"
>;
type QueryOutput = Pick<NodeJS.WriteStream, "isTTY" | "write">;

/** Asks the terminal for its background colour. Null if it does not say. */
export function queryBackground(
  stdin: QueryInput,
  stdout: QueryOutput,
  timeoutMs = 200,
): Promise<string | null> {
  if (!stdin.isTTY || !stdout.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const wasRaw = stdin.isRaw;
    let received = "";
    const finish = (reply: string | null) => {
      clearTimeout(timer);
      stdin.removeListener("readable", onReadable);
      stdin.setRawMode(Boolean(wasRaw));
      // Let go of the terminal. Ink takes hold of it again when it starts.
      stdin.pause();
      stdin.unref();
      // Give back what was typed while we listened. The start of a reply that
      // is still arriving goes back too, so that Ink sees it whole.
      const rest = received.replace(OSC_REPLY, "");
      if (rest) stdin.unshift(rest);
      resolve(reply);
    };
    const onReadable = () => {
      let chunk: unknown;
      while ((chunk = stdin.read()) !== null) received += String(chunk);
      // Wait for the terminator, so that none of the reply is left behind.
      const match = OSC_REPLY.exec(received);
      if (match) finish(match[0]);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.ref();
    stdin.on("readable", onReadable);
    stdout.write(QUERY);
  });
}
