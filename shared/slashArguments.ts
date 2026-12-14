/**
 * What a slash command accepts after its name, shared by the Ink client and the
 * desktop app so both suggest the same things. Command names themselves come
 * from the core; only their arguments are described here.
 */

export type ArgumentSuggestion = {
  /** What replaces the word being typed. */
  value: string;
  /** A short hint shown beside it. */
  note?: string;
};

export type ArgumentContext = {
  /** Saved conversations, for commands that take one. */
  chats: ReadonlyArray<{ id: string; title: string }>;
  /** Model names worth offering. */
  models: ReadonlyArray<string>;
};

type Slot = (context: ArgumentContext) => ArgumentSuggestion[];

const words =
  (...items: Array<[string, string?]>): Slot =>
  () =>
    items.map(([value, note]) => ({ value, note }));

const chats: Slot = ({ chats: saved }) =>
  saved.map((chat) => ({ value: chat.id, note: chat.title }));

/** The words of each command, one slot per argument position. */
const COMMANDS: Record<string, Slot[] | ((previous: string[]) => Slot | null)> = {
  "/auto": [words(["on", "run safe shell commands without asking"], ["off", "ask before every command"])],
  "/mode": [
    words(
      ["normal", "ask before every tool call"],
      ["auto", "review tool calls and approve safe ones automatically"],
      ["plan", "inspect and plan without making changes"],
      ["yolo", "approve permitted tool calls automatically"],
    ),
  ],
  "/model": [
    ({ models }) => [
      { value: "session", note: "choose a model for this conversation only" },
      ...models.map((value) => ({ value })),
    ],
  ],
  "/restore": [chats],
  "/history": (previous) => {
    if (previous.length === 0)
      return words(
        ["list", "saved conversations"],
        ["show", "read one conversation"],
        ["delete", "remove one conversation"],
        ["prune", "remove old conversations"],
      );
    if (previous.length === 1 && (previous[0] === "show" || previous[0] === "delete")) return chats;
    return null;
  },
};

export type ArgumentCompletion = {
  /** Where the word being typed starts in the text. */
  start: number;
  suggestions: ArgumentSuggestion[];
};

/**
 * Suggestions for the argument being typed at the end of `text`, or `null`
 * when the text is not a known command followed by a space.
 */
export function completeArguments(
  text: string,
  context: ArgumentContext,
): ArgumentCompletion | null {
  const match = /^(\/[^\s]+)((?:\s+\S+)*?)\s+(\S*)$/.exec(text);
  if (!match) return null;
  const [, command, middle, typed] = match as unknown as [string, string, string, string];
  const spec = COMMANDS[command.toLowerCase()];
  if (!spec) return null;
  const previous = middle.trim() === "" ? [] : middle.trim().split(/\s+/);
  const slot = typeof spec === "function" ? spec(previous) : (spec[previous.length] ?? null);
  if (!slot) return null;
  const needle = typed.toLowerCase();
  const suggestions = slot(context).filter(
    ({ value, note }) =>
      value.toLowerCase().startsWith(needle) ||
      // A conversation can be found by its title as well as its id.
      (needle.length >= 2 && (note ?? "").toLowerCase().includes(needle)),
  );
  if (suggestions.length === 0) return null;
  return { start: text.length - typed.length, suggestions };
}
