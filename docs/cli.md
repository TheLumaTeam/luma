# CLI and terminal interface

The Ink client provides setup, the interactive terminal UI, dashboard startup,
history, teammate management, task inspection, and one-shot prompts.

## Common commands

```sh
luma setup
luma
luma dashboard
luma dashboard --port 3001
luma history
luma history show <chat-id>
luma summary add <chat-id> "What this chat accomplished"
luma teammates
luma teammates list
luma teammates create Research --skill research --memory "Prefers concise reports"
luma teammates delete <agent-id>
luma tasks list [agent-id]
luma ask "Inspect this project and explain its architecture"
```

The no-argument command opens the interactive Ink terminal UI. The legacy
Ratatui entrypoint remains available in the Rust core. `luma teammates` opens
an interactive manager: use the arrow keys to select a teammate, `d` to
delete, `r` to refresh, and `q` to quit.

## Dashboard

`luma dashboard` starts the Rust Core and its embedded production dashboard;
Ctrl+C stops the process. The default bind address is loopback-only. Cargo
builds the dashboard before compiling `luma-core` and embeds the production
assets in the executable.

## Saved conversations

The terminal UI archives conversations in Luma's platform configuration
directory under `chats/`. Archives contain the transcript, model, workspace,
timestamps, and an optional summary.

Inside an interactive chat:

- `/history` lists recent archives.
- `/restore <chat-id>` loads an archive as the active conversation, including
  its model context.
- `/summary:add <text>` saves a summary for the current conversation.
- `/plan <task>` requests an explicit plan without starting implementation.
- `/resume` continues from the last saved observations after an interruption.
- `/tasks` opens the task manager. Select a task waiting for approval and press
  `a` to approve it; the Teammate chat also has an **approve task** action inline.
- `/approvals` opens the detailed approval inbox for reviewing individual tool
  requests.
- `/mcp` opens the MCP server manager. Select a server and press `e` to
  enable/disable it or `x` to remove it.
- `/plugins` opens the installed plugin manager. Press `e` to enable/disable a
  plugin or `x` to uninstall it.
- `/schedules` opens the schedule manager. Press `e` to pause/resume a schedule
  or `x` to delete it.
- `/memory` opens saved memories. Select an entry and press `x` to forget it.
- `/history` opens saved conversations. Select one and press `r` to restore it.
- `/plans` is a checklist panel. `Esc` or `Ctrl+C` closes the panel without
  terminating the TUI; press `Ctrl+C` again from the main view for the exit
  confirmation.

Slash commands autocomplete; press `Tab` to complete one. Open the model picker
with `/model` or `Ctrl+G`, navigate with the arrow keys, and press `Esc` to
close it. Toggle the alternate full-screen terminal with `Ctrl+F` or
`/fullscreen`.

Use `/terminal` to open persistent shell sessions inside the Luma Computer.
Press `Ctrl+N` to start another shell, `Tab` to switch sessions, and `Ctrl+C`
to stop the selected shell. These sessions preserve shell state while Luma is
running; full-screen TTY applications are not supported. Use `/plans` or
`Ctrl+P` to review the latest generated plan and check off steps as you complete
them. Checklist progress is local to the current TUI process.

Lists and actions also work with the mouse; hold `Shift` while dragging to
select text. Set `LUMA_THEME=dark` or `LUMA_THEME=light` if the terminal UI
guesses your background wrongly.

When no desktop window is subscribed to notifications, macOS notifications
are delivered through the native Notification Center API; no AppleScript
process is launched.
