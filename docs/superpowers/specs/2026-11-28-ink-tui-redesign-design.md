# Ink TUI redesign

**Date:** 2026-11-28
**Status:** Approved
**Scope:** `ui/` (the `luma` terminal client), plus two small fixes in `src/agent.rs`

Items marked **(my call)** were not discussed. They were decided while writing and can be overruled. Everything else was agreed on mockups.

## Intent

The current TUI looks AI-generated. Redesign it so it looks deliberately designed and unmistakably like Luma. References the user likes: Claude Code's terminal UI, OpenCode, and the ChatGPT desktop app. The user dislikes the Codex terminal UI.

## Goals

- One column, read top to bottom, on every screen.
- Less on screen: no persistent header, no speaker names, no decorative chrome.
- One shared way to choose things, with the same keys and mouse behaviour everywhere.
- Everything actionable works with a mouse as well as the keyboard.
- Readable on dark and light terminals, wide and narrow.

## Non-goals

- No changes to the Rust core beyond the two fixes under Core fixes. No changes to `shared/protocol.ts`, the desktop app or the dashboard.
- No new agent features. Existing client features stay reachable.
- If something in this design needs data the client does not have, leave it out and say so.

## Anti-goals (any of these means failure)

- Looking like a copy of Claude Code or OpenCode. The approval list is the one deliberate borrowing the user asked for. Do not bring back its two-line input, `›` input prompt or bulleted tool markers.
- A side panel of any kind.
- Filled message blocks. Only diffs, previewed command text and the highlighted row have backgrounds.
- Title rows on screens, lists or panels.
- Labels in a left column (`you`, `edit`, `read`, `approve`).

## Approaches

| Approach | Trade-off |
|---|---|
| Restyle each file in place | Fastest start. Every list keeps its own selection and click code, so behaviour drifts. |
| **Shared parts first, then move screens over (chosen)** | Slower to a first whole screen. Consistent, and each stage can be checked alone. |
| Rewrite the views on top of `session.ts` | Cleanest start, but risks losing behaviour built into today's components. |

The user chose shared parts first: the design repeats a few parts on every screen, and this gets them built once without the risk of a rewrite.

**Order:** core fixes, theme and mouse handling, shared parts, chat, lists and panels, Teammates.

## Constraints

- Ink 6.8 with the repo's patch in `ui/patches/`. Bun, not npm. CI runs `bun run typecheck` and `bun run build`.
- A terminal cannot choose fonts. Hierarchy comes from brightness, bold, spacing and colour.
- Shift-drag stays reserved for the terminal's own text selection.

## Visual system

### Layout

- Two-column left and right padding. All text starts on the same edge.
- One blank line between blocks. Consecutive tool lines have none between them.
- No horizontal rules and no rounded or boxed borders. **(my call)** Markdown tables and code blocks may keep whatever structure they need to stay readable.

### Colour

| Token | Dark | Light | Use |
|---|---|---|---|
| hi | `#f4f5f7` | `#0d0e11` | your messages, the active line, selected row text |
| tx | `#d3d5da` | `#2b2e35` | Luma's replies |
| dim | `#9ba0aa` | `#5a5f6a` | finished work, secondary text |
| faint | `#6b707b` | `#767b86` | hints, project and branch |
| acc | `#9db1ff` | `#2f4fc4` | input cursor, row marker, approval question, clickable actions |
| sel | `#2a2f45` | `#dfe4fb` | highlighted row background |
| add / addbg | `#a3dbad` / `#17321f` | `#14602a` / `#dcf2e0` | added diff line |
| rem / rembg | `#f0a29c` / `#3d1e1e` | `#9c2620` / `#fbe0de` | removed diff line |
| ctxbg | `#202226` | `#eef0f3` | unchanged diff line, previewed command |

- The terminal's own background is never painted.
- **(my call)** Errors use `rem` text. Warnings use `acc`. There is no separate yellow.
- Graphite, Ocean and Moss, and the Ctrl+T switch, are removed. Dark or light is chosen at startup.
- **(my call)** Detection order: `LUMA_THEME=dark|light`, then an OSC 11 background query with a short timeout, then `COLORFGBG`, then dark. The query reply must never reach the input box. OSC 11 support has not been verified.
- **(my call)** Without truecolor, let the terminal's colour downsampling apply, and check that the highlighted row and diffs stay readable at 256 colours. With `NO_COLOR`, the `❯` marker and `+`/`-` signs must still carry the meaning.

## Shared parts

1. **Theme tokens** replace `theme.ts`.
2. **Mouse handling** (extends `useTerminalMouse`):
   - Add motion reporting (mode 1003) and a `move` event for hover.
   - Fix motion reports being read as clicks: the hook does not check the motion bit (32), so under mode 1002 a drag appears to produce `press` events. This was found by reading the code and has not been reproduced. Write a failing test first.
   - Disable the added mode on exit.
3. **Choice list:** rows with `❯` and a `sel` background on the highlighted row, an optional note column and right-aligned text, scrolling with `↓ more`. Up and Down move, Enter activates, the whole row is the click target, hover moves the highlight, the wheel scrolls. Only a click or a key activates.
4. **Action row:** clickable words in `acc`, each followed by its key in `faint`.
5. **Key hints:** one `faint` line, only for the current screen.
6. **Footer:** left `luma  <branch>`; right model, approval mode, context tokens. Model opens the model picker, mode toggles auto mode, context opens the context panel. **(my call)** Mode reads `asks first` or `auto commands`, because auto mode covers only shell commands. Cost is not in the footer. Context is hidden until there is usage.
7. **Diff block:** full-width line backgrounds, line numbers and `+`/`-` signs, long lines wrap with the background continued.
   - After core fix 1, the core sends a unified diff with one or more hunks. The client takes line numbers from each `@@` header.
   - **(my call)** Gaps between hunks show as one `⋯ 120 unchanged lines` row, counted from the headers. Unchanged lines are not sent, so they cannot be expanded.
   - The `---`, `+++` and `@@` rows are not shown. A diff without `@@` rows has no line numbers. Truncation notes (lines starting with `…`) are shown as text.
   - `+N -M` counts come from the diff lines. They are left out when the diff is truncated.

## Screens

### Chat

- **Removed:** the header bar and its session tab strip, "You" and "LUMA" labels, the "What are we working on?" greeting, the sweeping progress bar, colour pulsing, `[ … ]` buttons, the shortcut rows under the input, and the fullscreen banner. Ctrl+Tab and Ctrl+Shift+S still switch sessions.
- **Your messages:** bold `hi` text, no marker. This must be checked in a real terminal. If it is not distinct enough, ask the user rather than adding a marker.
- **Luma's replies:** `tx` Markdown.
- **Tool lines:** one line each in plain words, such as `Read src/runtime.rs` or `Searched for "budget_paused"`. The running one is bold `hi` with elapsed seconds; finished ones are `dim`. A finished run of several collapses to `▸ Read 2 files, ran 1 search   ctrl+o`. Click or Ctrl+O expands. **(my call)** Unknown tools show their name and input. Result counts show only when the client already has them. Elapsed time is measured by the client.
- **Motion (my call):** only the elapsed counter and streaming text change. No spinner, blink or pulse.

- **Keep the transcript through snapshots (my call):** today the `session` handler in `ui/src/session.ts` replaces every message with the core's `role` and `content`, and clears the context count. The core sends a snapshot after approvals, cancels, answers and `/auto`. A finished tool line there holds only the name and duration. For snapshots of the same chat, the client must merge them so tool lines keep their input and the context count survives. Do this before the chat screen. In a reopened chat, where the input is unavailable, a tool line shows its name and duration, and summaries count by tool name.

### Input

- A solid `acc` block cursor, then the text or the placeholder `Describe a task, or / for commands`. No border.
- While working: the cursor turns `dim`, the placeholder reads `Luma is working`, and a clickable `stop  esc` sits above the footer with a blank line between. **(my call)** Typing while working behaves as it does today.
- Editing behaviour (multiline, undo and redo, history, attachments) is unchanged. **(my call)** Clicking the old `+` is replaced by a clickable `attach` action shown beside the key hints when the input is empty and idle. Attached files list one per line, each removable by click or Ctrl+X.
- **(my call)** The live Markdown preview stays, without its "Markdown preview" label or border.
- **(my call)** The session token total, draft token estimate and cost leave the input area. Cost and totals stay in the status panel if it has them today; add them there from existing client state if not.

### Opening

Folder path; `On <branch> with N uncommitted files.`; `Last time: <title>   reopen` (click reopens); then input and footer. A line is left out when its data is missing, for example outside a git repository or with no earlier session.

### Approval

The question replaces the input. It is `acc` bold (`Apply this edit to <path>?`, `Run this command?`, `Approve this plan?`, otherwise `Allow <tool>?`), with what is being approved shown above it: a diff, the command on `ctxbg`, or the plan.

Choices:

1. `Yes`
2. **Shell commands only, while auto mode is off:** `Yes, and turn on auto mode`. A hint under the list says auto mode runs commands it judges safe and still asks about the rest.
3. `No, tell Luma what to do differently`

- Auto mode does not affect file edits, plans or other tools, so choice 2 is not offered for them and the list is `1. Yes`, `2. No, …`.
- Up and Down move. Enter confirms the highlight. Number keys choose. `A` approves, `D` denies. Esc denies. **(my call)** `Y` and `N` keep working. Ctrl+C cancels the request.
- Choice 2 sends `/auto on`, then approves. The core handles `/auto` in the session and shares the switch with the running agent.
- **(my call)** "No, tell Luma what to do differently" sends the rejection, then cancels the turn, and returns to an empty input. Submit stays blocked until the core reports the cancel, to avoid an "agent is busy" error. The protocol carries only yes or no, so the explanation is the user's next message. The no key (`D`, `N`, Esc) does the same.
- **Truncated diff:** if the preview carries a truncation note, show a warning in `acc` (`Part of this change is not shown.`) and highlight `No` first. Enter then denies. `Yes` stays available by `A`, its number, arrows or click.
- The highlight starts on `Yes`. Because single letters act at once, the prompt must not accept input for text that was already being typed when it appeared. **(my call)** Ignore approval keys for 300 ms after it appears.

### Luma's questions

Same choice list. Number keys choose, and typing a free-text answer still works as today. `A` and `D` are ordinary typing here.

### Command list, model picker, sessions, workspaces, conversation search

- They open in place of the input, with a search line, a choice list, key hints and the footer. No title row. `esc close` or `esc back` is in the hints and is clickable.
- Model picker keeps provider choice, API key entry, custom provider, manual model ID and the save-for-later toggle. Fields use a plain prompt line such as `API key (optional)`. **(my call)** With no title, the search placeholder says what is being chosen (`Search providers`, `Search models`, `Search models for this session`).
- **(my call)** The workspace list uses the same pattern, and keeps its dashboard text below the list.

### Command panels

All open in place of the input, with no title row.

| Kind | Layout | Panels |
|---|---|---|
| Records with actions | choice list, selected detail, action row | tasks, approvals, schedules, memory, history |
| List with preview | choice list on top, preview below | git, files, find files, search |
| Read only | two aligned columns, or plain text | status, context, doctor, monitor, workspace, version, tools, skills, plugins, mcp |

- **Click and Enter in approvals and tasks (my call):** they only select. Today a click can approve a request or cancel a task at once; that changes. Acting takes the action key or a click on the action word. In file and search lists, click and Enter still open as today.
- **Every other existing action and key stays.** This includes task cancel and retry, approval approve and deny, attach and open for files, memory and history actions, history prune confirmation, Ctrl+F filtering, paging and auto-refresh.
- **Git (my call):** keeps all its current views (status, diff, log, branches, stage, unstage, staged and the rest) and any file actions. The view switcher is one row of clickable names with their number keys. Diffs use the diff block's colours.
- The changed-files list shows paths and change kind. It has no per-file `+N -M` counts, because the client's git status has none.
- **(my call)** The selected approval shows its tool name and raw arguments, formatted to be readable. `ApprovalRecord` has no diff, and the client does not build one.
- Loading, empty and error states are one plain line that says what happened and what to do.

### Teammates

One column in every view. The footer reads `Teammates   esc back to Luma` (or the Teammate's name and the way back).

- **List:** choice list of name and status, ending with a `+ New teammate` row. The selected Teammate's name, description, skills and workspace sit below, then an action row: chat `c`, settings `e`, pause or resume `p`, delete `d`. `Q` still quits. The empty state keeps its direction on how to create one.
- The mockup showed each Teammate's current work. `AgentRecord` does not carry it, so the list shows name and status only.
- **(my call)** Anything else the current screen shows (task activity, usage or notices, if present) stays, placed below the selected Teammate.
- **Settings:** choice list. Keys `1`–`4`, `5` (internet) and `G` (global context) work as today. No title row; the footer names the Teammate.
- **Chat:** looks like the main chat, including its input and questions. It has no approval prompt today and does not gain one. **(my call)** A task waiting for approval shows a line saying to resolve it with `/approvals` in `luma`.
- **Delete:** approval-style list with `No, keep <name>` highlighted first. `A` and `D` are not shortcuts here, because `D` opens this prompt.
- Standalone `luma teammates` uses the same screens; there `esc` exits instead of returning to chat, and the footer says so.

### Other states (my call; not mocked)

- **Errors:** `rem` text saying what failed, with details indented below when present.
- **System messages and runtime notices:** `dim` lines. Notices keep Ctrl+D to dismiss, shown in the key hints.
- **Exit confirmation:** a two-choice list, `Yes, exit` highlighted first, then `Keep working`. Enter and `Y` still exit, as today.
- **Connecting and connection failure:** one line each, the failure saying how to fix it.
- **Scrolled back:** one `faint` line, `Older messages. Press End for latest.`
- **Plain CLI commands** in `cli.tsx` that do not render Ink screens are out of scope.

## Narrow terminals

Below 64 columns **(my call on the threshold)**: diffs drop line numbers and keep signs; approval choices shorten to `Yes`, `Yes, turn on auto mode`, `No, change it`; hints shorten; the footer drops project and branch; list notes drop before names do. Nothing overflows at 48 columns.

## Core fixes

Agreed with the user. Both are in `src/agent.rs`, with Rust tests. Neither changes the protocol's shape.

### 1. Changes must survive diff truncation

Today `unified_preview` stops after about 12,000 bytes, counting unchanged lines, so a late change can be missing from the approval.

- Send only changed lines with 3 lines of context, as standard hunks with correct `@@ -a,b +c,d @@` headers. Merge hunks whose context touches or overlaps.
- The size limit stays. When it cuts anything off, the output ends with a truncation note starting with `…`, so the client can warn.
- The large-file fallback must not hide a small change: **(my call)** trim the common start and end of both files before applying its size check. It keeps a truncation note when it cuts.
- **(my call)** One very long line must not push every later change out unnoticed. Any cut, including within a line, produces the note.
- The desktop app also shows this string. Its diff view already recognises `@@` rows; check it by eye. No desktop code change is planned.

### 2. Rejections must be remembered

Today a denied edit or command only emits a "Skipped" system message.

- Record an observation in the model's context and saved history saying the action was not approved and did not run, naming the tool and the path or command. Cover both denial paths (edit preview and other tools), including denial by permission policy on the edit path.
- Do this whether the wait ended with a deny **or** a cancel. The client's `No` sends both, and `request_confirmation` can see the cancel first.
- If the cancel wins, the deny may stay queued in the confirmation channel and answer the **next** approval. From the code, nothing drains it (not reproduced). Discard stale confirmations before asking for a new one, in a way that cannot discard the answer to the current request. Check the senders in `desktop.rs` and `worker.rs`.
- A test must show that after reject then cancel, the next turn's context contains the record and the next approval still waits for an answer.

## Testing

- Core changes pass `cargo fmt --all -- --check`, `cargo test --locked --all-features` and `cargo clippy --locked --all-targets --all-features -- -D warnings`. Update the existing preview tests. Cover a change at the end of a long file.
- `bun test`. **(my call)** Add `ink-testing-library` as a dev dependency if rendering tests need it.
- Cover: choice list keys, hover and click; drag and motion never activating anything; mouse reporting switched off on exit; approval choices by tool type; the truncated-diff warning and default; the approval key delay; the no path sending reject then cancel; diff parsing across hunks, gap rows, numbering and truncation; theme detection fallbacks; narrow layouts.
- Check each stage in a real terminal, in a dark and a light profile, at wide and 48 columns, with the mouse. Include Shift-drag copying, and whether motion reporting causes flicker or lag.
- `bun run typecheck` and `bun run build` pass.

## Risks

- Mode 1003 sends many events. Redraw only when the hovered row changes.
- Click positions depend on the cursor-position calculation in `useTerminalMouse`. Check clicks with a long scrollback and in fullscreen.
- `App.tsx`, `TeammatesManager.tsx` and `Composer.tsx` mix input handling with layout. Change behaviour only where this document says to.

## Left to the builder

File layout and component names, exact hint wording, how tool names map to plain-words lines, and the OSC 11 timeout.

## Reference

Mockups are in `.superpowers/brainstorm/24922-1795890701/content/` (local, not committed). Latest versions: `lists.html` (chat and lists), `panels-v2.html`, `teammates-v2.html`, `narrow-light.html`. Where they differ from this document, this document wins.
