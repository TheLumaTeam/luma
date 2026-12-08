# Luma terminal UI

To install dependencies:

```bash
bun install
```

To start a development server:

```bash
bun dev
```

To run for production:

```bash
bun start
```

The Ink client talks to `luma-core` over the JSONL desktop-server protocol.
`/resume` resumes an interrupted workspace task and `/plan <task>` requests a
plan without implementing it.

### Approvals

File edits show a diff and shell commands show the command, each followed by a
list of choices. Use the arrows and `Enter`, a number, or a click. `A` or `Y`
approves; `D`, `N` or `Esc` rejects and ends the turn, so your next message can
say what to do instead. `Ctrl+C` cancels. Keys are ignored for 300 ms after the
request appears. If part of a change is not shown, `No` is highlighted.

For shell commands, one choice also turns on auto mode. Auto mode covers shell
commands only: file edits and other tools still ask.

### Colours and mouse

The client picks dark or light colours at startup from `LUMA_THEME=dark|light`,
then the terminal's background colour, then `COLORFGBG`, and otherwise uses
dark. It never paints the background. `NO_COLOR` turns colours off.

Everything you can act on can be clicked. Hold `Shift` while dragging to select
text with the terminal itself.

The Commander-powered public CLI includes:

```bash
luma setup
luma history [list]
luma history show <id>
luma summary add <id> <summary...>
luma teammates
luma teammates list
luma teammates create <name> [--skill <name>] [--memory <text>]
luma teammates delete <id>
luma tasks list [agent-id]
luma dashboard [--host <host>] [--port <port>]
luma ask <prompt...>
```
