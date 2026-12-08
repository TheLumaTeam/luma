# Ink TUI Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the `luma` terminal interface as one quiet column with shared lists, approvals, diffs and full mouse support, after fixing two core approval bugs.

**Architecture:** Behaviour that can be decided without rendering (diff parsing, mouse decoding, list navigation, approval choices, transcript merging) lives in pure `.ts` modules with tests. Thin Ink components in `ui/src/components/ui/` draw it. Screens then move onto those parts one at a time, and `session.ts` stays the state owner.

**Tech Stack:** Rust 2024 (core fixes), Bun, Ink 6.8 (patched), React 19, `bun test`, `ink-testing-library` (dev only, if rendering tests need it).

**Spec:** `docs/superpowers/specs/2026-11-28-ink-tui-redesign-design.md`. Read it with this plan. Its colour table, copy and "Anti-goals" are binding.

## Global Constraints

- Only `ui/` changes, except `src/agent.rs` (and its tests) in Tasks 1–2. No changes to `shared/protocol.ts`, `desktop/` or `dashboard/`.
- Bun only in `ui/`. Keep `ui/patches/ink@6.8.0.patch` working.
- No side panel, no title rows, no left-column labels, no filled message blocks, no rounded or boxed borders, no horizontal rules. Backgrounds only on diffs, previewed command text and the highlighted row.
- Do not reintroduce a two-line input, a `›` input prompt or bulleted tool markers.
- Never paint the terminal background. Two-column side padding.
- No spinner, blink or colour pulse. Only the elapsed counter and streaming text move.
- Every existing key and panel action keeps working unless the spec says it changes. Shift-modified mouse events stay ignored.
- If a screen would need data the client lacks, leave it out and report it.
- Narrow layout applies below 64 columns. Nothing overflows at 48.
- Never stage `desktop/src/App.tsx` (unrelated user change), `.superpowers/` or `.playwright-mcp/`. Stage files by name.
- End every commit message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

**Per-task UI check** ("UI gate"), from `ui/`: `bun test && bun run typecheck && bun run build`, all exit 0.
**Core gate**, from the repo root: `cargo fmt --all -- --check && cargo test --locked --all-features && cargo clippy --locked --all-targets --all-features -- -D warnings`.

## Review Focus

1. **Mouse motion reports reaching text fields** (composer, list search, API key, Teammate chat): with mode 1003 they arrive constantly and must never be inserted as text. Test in Task 4.
2. **Approval arriving over a half-typed message:** the draft is still there after answering, and keys already being typed do not answer. Test in Task 11.
3. **A background-colour reply that arrives late or never:** startup does not hang and no reply bytes appear in the input. Test in Task 3.
4. **Wide characters** (CJK, emoji) in rows and diff lines: padded background rows never exceed the width. Tests in Tasks 5 and 7.
5. **Empty or shrinking lists** (no sessions, filter with no match, auto-refresh removing the selected row): Enter and action keys do nothing wrong, and the highlight stays in range. Test in Task 5.

## Facts about the current code

- Live tool message: `session.ts` stores `content = "<name>: <display>"`, then appends `"\n<name> — <ms> ms[ (failed)][\n<diff>]"`.
- `<display>` is `"<name> → <path>"` for file tools, `"run_command → <command>"`, otherwise `"<name> <raw input>"` (`format_tool_display`, `src/agent.rs`).
- A `session` snapshot's `SessionMessage` has `role, content, tool, running, succeeded, expanded, elapsed_ms`. A running tool's `content` is `<display>`; a finished one's is `"<name> — <ms> ms"`. The client currently keeps only `role` and `content`.
- Confirmations: for `write_file`/`patch_file`, `input` is the raw tool JSON (has `path`). For `run_command` it is `"run_command → <command>"`. Plans use name `approve_plan`.
- `ChangePreview` becomes a `preview` message with `content = "<path>\n<diff>"`.

## File map (`ui/src/`)

| File | Responsibility |
|---|---|
| `theme.ts` (rewrite), `terminalBackground.ts` (new) | colour tokens, dark/light detection |
| `hooks/mouseEvents.ts` (new), `hooks/useTerminalMouse.ts` | decoding SGR mouse reports, hit testing |
| `components/ui/choiceList.ts`, `ChoiceList.tsx` | list navigation and rows |
| `components/ui/ActionRow.tsx`, `KeyHints.tsx`, `Footer.tsx`, `layout.ts` | shared chrome, width helpers |
| `components/ui/diff.ts`, `DiffBlock.tsx` | diff parsing and drawing |
| `transcript.ts` (new) | structured tool info, snapshot merge, plain-words tool lines |
| `approval.ts` (new), `components/ApprovalPrompt.tsx` | approval choices and keys |
| `components/Opening.tsx` (new) | opening screen |

---

### Task 1: Core — keep changes visible in diff previews

**Files:** Modify `src/agent.rs` (`unified_preview`, `mod change_preview_tests` and the existing preview tests).

**Interfaces — Produces:** `fn unified_preview(path: &str, old: &str, new: &str) -> String` (signature unchanged). Output: `--- a/{path}`, `+++ b/{path}`, then hunks `@@ -a,b +c,d @@` with 3 context lines; hunks whose context touches or overlaps are merged; an empty side is written `0,0`. Any cut output ends with a line starting `…` (use `… diff truncated`). `\ No newline at end of …` lines stay.

- [ ] **Step 1: Write failing tests.** Build long files with `(1..=2000).map(|n| format!("line {n}\n")).collect::<String>()`.
  - `change_at_end_of_long_file_is_shown`: change `line 1999`; assert output contains `-line 1999\n`, the replacement `+` line, `@@ -1996,5 +1996,5 @@`, does not contain `line 10\n`, and has no line starting `…`.
  - `distant_changes_make_two_hunks`: change lines 10 and 500; assert exactly 2 lines start with `@@`.
  - `near_changes_merge_into_one_hunk`: change lines 10 and 16; assert exactly 1.
  - `new_file_uses_zero_old_range`: old `""`, new `"a\nb\n"`; assert contains `@@ -0,0 +1,2 @@`.
  - `oversized_change_is_marked_truncated`: replace all 2000 lines; assert the last non-`\` line starts with `…` and `output.len() < 14_000`.
  - `huge_line_marks_truncation`: a 20,000-character multibyte line (`"é".repeat(20_000)`) changed near the top, plus a later change; assert no panic and a `…` line.
  - `large_file_small_change_is_complete`: 2000-line files differing in one middle line; assert both changed lines present and no `…`.
- [ ] **Step 2:** `cargo test --locked --all-features preview` — the new tests FAIL.
- [ ] **Step 3: Implement.** Trim the common prefix and suffix lines first, run the existing LCS only on the middle, apply the 250,000-cell check to the middle, then group operations into hunks. Budget stays about 12,000 bytes; cut lines only on a `char` boundary. The fallback for an oversized middle keeps its current form (no `@@`, `…` note).
- [ ] **Step 4:** Run the Core gate. Expected: all pass.
- [ ] **Step 5:** Confirm by reading `desktop/src/components/ToolCalls.tsx` (around line 152) that multi-hunk output renders; report that a visual desktop check is still needed.
- [ ] **Step 6: Commit** `src/agent.rs`: `Keep changed lines in truncated diff previews`.

### Task 2: Core — remember rejections, drop stale answers

**Files:** Modify `src/agent.rs` (`request_confirmation` ~line 2017, the two denial paths in `execute_tool` ~lines 1738–1782). Test: `src/tests/agent_loop.rs`. Read `src/desktop.rs` (Confirm handling) and `src/worker.rs:709` first.

**Interfaces — Produces:** no signature or protocol change. A denied or cancelled approval calls `record_observation(name, &message)` with `message = format!("Not approved: {what} was not run. The user did not allow it.")`, where `what` is the path for file edits and the display string otherwise. When a permission policy (not the user) denies an edit, the message says `permission policy denied this operation.`

- [ ] **Step 1: Write failing tests**, following the harness already used near the `ChangePreview` test (`agent_loop.rs` ~line 802):
  - `denied_edit_is_remembered`: send `Deny` after `ConfirmationRequired`; assert the next model request's messages contain `Not approved:` and the file path, and the file is unchanged.
  - `denied_command_is_remembered`: same for `run_command`, asserting the command text.
  - `reject_then_cancel_is_remembered_and_does_not_answer_the_next_request`: on `ConfirmationRequired` queue `Deny` and cancel the token before the agent is polled; run a second turn on the same agent and channel that asks for approval; assert the first turn's record is in the second turn's context, and the second request is still pending after 200 ms with nothing sent.
- [ ] **Step 2:** `cargo test --locked --all-features -- denied_ reject_then_cancel` — FAIL.
- [ ] **Step 3: Implement.** In `request_confirmation`, before sending `ConfirmationRequired`, drain with `while confirmation_rx.try_recv().is_ok() {}`. No answer to the current request can exist before that event is sent. This needs `&mut Receiver`, which it already has. Record at both denial sites, which covers deny and cancel because both return `false`. Do not record for `approve_plan`; its rejection is already handled.
- [ ] **Step 4:** Check the record survives into the next turn after a cancel (the third test proves it; if interruption discards it, record before the cancel path returns). Fix any existing test that queued an answer before `ConfirmationRequired` by sending it after the event.
- [ ] **Step 5:** Run the Core gate.
- [ ] **Step 6: Commit** `Remember rejected actions and discard stale approval answers`.

### Task 3: Theme tokens and dark/light detection

**Files:** Rewrite `ui/src/theme.ts`; create `ui/src/terminalBackground.ts`, `ui/src/terminalBackground.test.ts`; modify `ui/src/cli.tsx` (before each Ink `render`); delete `ui/src/hooks/useTerminalTheme.ts` and its uses in `App.tsx` and `TeammatesManager.tsx` (including Ctrl+T hints).

**Interfaces — Produces:**
- `type Mode = "dark" | "light"`; `type Token = "hi"|"tx"|"dim"|"faint"|"acc"|"sel"|"add"|"addbg"|"rem"|"rembg"|"ctxbg"`
- `const theme: Record<Token, string | undefined>`; `function setMode(mode: Mode, noColor?: boolean): void` (mutates `theme`; `noColor` makes every value `undefined`). Values: the spec's colour table.
- `parseOsc11(reply: string): Mode | null` (relative luminance > 0.5 is light)
- `modeFromColorFgBg(value: string | undefined): Mode | null` (last `;` field 7 or 15 is light, 0–6 or 8 dark, else null)
- `detectMode(env, query: () => Promise<string | null>): Promise<Mode>` in order `LUMA_THEME`, query, `COLORFGBG`, `"dark"`
- `queryBackground(stdin, stdout, timeoutMs = 200): Promise<string | null>` writes `\x1b]11;?\x07`, restores raw mode, returns null when not a TTY
- `isOscReply(input: string): boolean`, for Ink input handlers

Until Task 15, `theme` also keeps the old keys (`brand`, `muted`, `chrome`, `text`, `secondary`, `border`, `success`, `error`, `warning`, and the rest) as aliases of new tokens so unmoved screens compile. `glyphs` stays until then.

- [ ] **Step 1: Failing tests:** `parseOsc11("\x1b]11;rgb:ffff/ffff/ffff\x07") === "light"`; `…1414/1515/1818\x1b\\` → `"dark"`; two-digit channels work; garbage → null; `modeFromColorFgBg("15;0") === "dark"`, `("0;15") === "light"`; `detectMode({LUMA_THEME:"light"}, …)` never calls query; query null plus no env → `"dark"`; a query that never replies resolves null within the timeout (fake streams); after timeout, `isOscReply` is true for both `\x1b]11;rgb:…` and the same text without the leading ESC.
- [ ] **Step 2:** `bun test src/terminalBackground.test.ts` — FAIL.
- [ ] **Step 3: Implement.** Call `setMode(await detectMode(...), "NO_COLOR" in process.env)` before rendering. Add `isOscReply` to the check in `hooks/isTerminalControlInput.ts`.
- [ ] **Step 4:** UI gate.
- [ ] **Step 5: Commit** `Add dark and light theme tokens with background detection`.

### Task 4: Mouse decoding, hover and the drag bug

**Files:** Create `ui/src/hooks/mouseEvents.ts`, `mouseEvents.test.ts`; modify `useTerminalMouse.ts`, `isTerminalControlInput.ts` and every `useInput` handler that inserts typed text (find them with `grep -rn "useInput" ui/src`).

**Interfaces — Produces:**
- `type TerminalMouseEvent` as today, with `action: "press" | "release" | "wheel" | "move"`
- `parseMouseInput(input: string): TerminalMouseEvent | null` (x and y 0-based, before origin adjustment)
- `MOUSE_ENABLE = "\x1b[?1002h\x1b[?1003h\x1b[?1006h"`, `MOUSE_DISABLE` the reverse with `l`
- `isTerminalControlInput(input: string): boolean` true for SGR mouse reports (with or without ESC), cursor-position replies and OSC 11 replies

- [ ] **Step 1: Failing tests:** `parseMouseInput("[<0;5;3M")` → press, button 0, x 4, y 2; `[<32;5;3M` (drag) → `"move"`, not press; `[<35;5;3M` (hover) → `"move"`; `[<0;5;3m` → release; `[<64;…M` / `[<65;…M` → wheel up/down; shift bit 4 sets `shift`; non-mouse text → null. `isTerminalControlInput` true for `\x1b[<35;10;4M`, `[<35;10;4M`, `[12;1R`, and false for `hello`, `[1]`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** Motion is `code & 32` and not `code & 64`. Keep the shift early return. Also write `MOUSE_DISABLE` on process exit. In each text-inserting handler, return early when `isTerminalControlInput(input)`.
- [ ] **Step 4:** UI gate. Then in a real terminal, run `bun run dev`, sweep the mouse over the input and confirm no characters appear, and that quitting restores normal selection.
- [ ] **Step 5: Commit** `Add mouse hover and stop drags counting as clicks`.

### Task 5: Choice list, action row, key hints

**Files:** Create `ui/src/components/ui/{layout.ts,choiceList.ts,ChoiceList.tsx,ActionRow.tsx,KeyHints.tsx,choiceList.test.ts,ChoiceList.test.tsx}`; modify `package.json` (dev `ink-testing-library`).

**Interfaces — Produces:**
- `layout.ts`: `PAD = 2`; `NARROW = 64`; `isNarrow(columns: number): boolean`; `displayWidth(text): number`; `fit(text: string, width: number): string` (truncate with `…` or pad to exactly `width` display columns; use `string-width`, adding it as a direct dependency)
- `choiceList.ts`: `type Choice = { id: string; label: string; note?: string; right?: string }`; `clampIndex(index: number, length: number): number`; `moveIndex(index, delta, length): number` (clamps, no wrap); `windowStart(index, length, size, previousStart): number`; `composeRow(choice, width, selected): { label: string; note: string; right: string }` (note is dropped before label is shortened)
- `<ChoiceList items={Choice[]} index={number} onIndexChange={(i:number)=>void} onActivate={(id:string)=>void} active={boolean} maxRows={number=10} />`: Up/Down, Enter, wheel, hover moves the highlight (call `onIndexChange` only when the row changes), left press on a row calls `onIndexChange` then `onActivate`. `❯ ` plus `sel` background on the highlighted row; `↓ more` / `↑ more` in `faint`.
- `<ActionRow actions={{ id: string; label: string; keyName: string }[]} onAction={(id)=>void} active />`: clicking calls `onAction`; keys are handled by the owning screen.
- `<KeyHints hints={string[]} close={{ label: "esc close" | "esc back"; onClose: () => void }?} />`

- [ ] **Step 1: Failing tests:** `moveIndex(0,-1,3)===0`; `moveIndex(2,1,3)===2`; `clampIndex(5,0)===0`; `clampIndex(5,3)===2`; `displayWidth(fit("漢字漢字漢字",7))===7`; `displayWidth(fit("a👩‍💻b",10))===10`; `composeRow` at width 24 keeps the full label and an empty note. Rendering: Enter on an empty list calls nothing; with items shrinking from 3 to 1 while index is 2, Enter activates the remaining row; Down then Enter activates the second id.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** UI gate.
- [ ] **Step 5: Commit** `Add shared choice list, action row and key hints`.

### Task 6: Footer

**Files:** Create `components/ui/Footer.tsx`, `footer.ts`, `footer.test.ts`.

**Interfaces — Produces:**
- `footerParts(p: { branch?: string; model: string; autoMode: boolean; contextTokens: number | null; columns: number }): { left: string; model: string; mode: "asks first" | "auto commands"; context: string | null }`. `left` is `luma  <branch>` (just `luma` without a branch), `""` when narrow. `context` is `"76k context"`, or `"76k"` when narrow, null when there is no usage.
- `<Footer … onModel onToggleAuto onContext />` with each right item clickable.
- `<PlaceFooter left={string} back={{label:string;onBack:()=>void}} />` for Teammates.

- [ ] **Step 1: Failing tests** for the five rules above (including `41234 → "41k context"`, `850 → "850 context"`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** UI gate. **Step 5: Commit** `Add the shared footer`.

### Task 7: Diff parsing and diff block

**Files:** Create `components/ui/diff.ts`, `diff.test.ts`, `DiffBlock.tsx`.

**Interfaces — Consumes:** Task 1 output format; `fit`, `isNarrow`.
**Produces:**
```ts
type DiffRow =
  | { kind: "add" | "del" | "ctx"; line: number | null; text: string }
  | { kind: "gap"; count: number }
  | { kind: "note"; text: string };
type ParsedDiff = { rows: DiffRow[]; added: number; removed: number; truncated: boolean };
parseDiff(diff: string): ParsedDiff
wrapDiffRow(row: DiffRow, width: number, narrow: boolean): string[]   // each exactly `width` columns
<DiffBlock diff={string} columns={number} />
```
`del` rows take old line numbers; `add` and `ctx` take new ones. A gap row precedes a hunk that does not start where the last ended (or at line 1). `truncated` is true only for lines starting `…`. Gap text: `⋯ {count} unchanged lines`. A `+N -M` header summary is omitted when truncated.

- [ ] **Step 1: Failing tests:** for `"--- a/x\n+++ b/x\n@@ -5,3 +5,3 @@\n a\n-b\n+c\n d\n"` assert numbers `ctx 5, del 6, add 6, ctx 7`, a leading `gap` of 4, `added 1`, `removed 1`; two hunks give a middle gap with the right count; `@@ -0,0 +1,2 @@` gives no gap; no `@@` gives `line: null`; `… diff truncated` → note and `truncated`; `\ No newline…` → note, not truncated; a removed line whose content starts `--` (row `---x` after a hunk header) is a `del`, not skipped; `wrapDiffRow` of a 100-column CJK line at width 40 returns rows each with `displayWidth === 40`; narrow output has the sign and no number.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; skip `---`/`+++` only before the first hunk or change line. Tabs become 4 spaces. Strip `\r`.
- [ ] **Step 4:** UI gate. **Step 5: Commit** `Draw diffs with line numbers, backgrounds and gaps`.

### Task 8: Structured tool lines that survive snapshots

**Files:** Create `ui/src/transcript.ts`, `transcript.test.ts`; modify `state.ts`, `session.ts` (`ToolStarted`, `ToolFinished`, `case "session"`, `cancel`).

**Interfaces — Produces:**
```ts
// state.ts
type ToolInfo = { name: string; input: string | null; running: boolean; failed: boolean;
                  durationMs: number | null; startedAt: number | null; diff: string | null };
// Message gains: tool?: ToolInfo      UiState gains: cancelPending: boolean
// transcript.ts
mergeSnapshot(previous: Message[], incoming: SessionMessage[], sameChat: boolean, newId?: () => string): Message[]
toolLine(tool: ToolInfo): string
runSummary(tools: ToolInfo[]): string
```
`input` holds the part after `→ ` (or after `"<name> "`). Plain words: `read_file` → `Read <path>` / running `Reading <path>`; `run_command` → `Ran <cmd>` / `Running <cmd>`; search tools → `Searched for "<q>"` / `Searching for "<q>"`; `write_file` → `Wrote` / `Writing`; `patch_file` → `Edited` / `Editing`; check the other names in `src/tools/` and give unknown ones `<name> <input>`. With no input: `<name>  <ms> ms`. Failed lines end ` (failed)`. `runSummary` gives e.g. `Read 2 files, ran 1 search`; commands count as `ran N commands`, anything else `used N other tools`.

- [ ] **Step 1: Failing tests:** merging a finished snapshot line (`tool:"read_file"`, content `read_file — 12 ms`) with a previous message that has `input:"src/a.rs"` keeps `id` and `input` and takes `durationMs 12`; two reads match in order from the end; `sameChat:false` gives `input:null` and `toolLine` → `read_file  12 ms`; a running snapshot line `run_command → ls` parses `input:"ls"`; extra earlier messages on either side do not shift matches; `runSummary` of two reads and one search → `Read 2 files, ran 1 search`; of one read → `Read 1 file`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. In `case "session"`, set `lastPromptTokens` to the current value when `chat_id === activeChatId`, else null. Keep `message.content` as today for search and copy. `cancel()` sets `cancelPending: true`; clear it on `Cancelled`, `Finished`, or a snapshot with `busy: false`; snapshots must not overwrite `cancelling` while it is set.
- [ ] **Step 4:** UI gate. **Step 5: Commit** `Keep tool details across session snapshots`.

### Task 9: Chat transcript and screen frame

**Files:** Modify `components/Message.tsx`, `components/Markdown.tsx` (colours and borders only), `App.tsx` (render section, ~lines 476–948); delete `components/Header.tsx`, `components/Tool.tsx`.

**Interfaces — Consumes:** Tasks 3, 6, 7, 8. **Produces:** `<ToolRun tools={Message[]} expanded onToggle />` in `components/ToolRun.tsx`.

- [ ] **Step 1: Failing rendering tests** (`Message.test.tsx`, `ToolRun.test.tsx`): a user message renders its text with no `You`; assistant renders no `LUMA`; an error renders what failed with details indented; a collapsed run of 3 renders `▸ Read 2 files, ran 1 search` and `ctrl+o`; a running tool renders `Reading src/gateway.rs` and seconds.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** the spec's Chat and "Other states" sections: remove header and tab strip (keep Ctrl+Tab and Ctrl+Shift+S), greeting, fullscreen banner and bottom shortcut line; runtime notices become `dim` lines; scrolled-back line `Older messages. Press End for latest.`; `preview` messages use `DiffBlock` with `Edit <path>`; connecting and failure states one line each; keep click-to-expand and Ctrl+O. Elapsed counts from `tool.startedAt`; no motion hooks.
- [ ] **Step 4:** UI gate. **Step 5: Commit** `Redraw the chat transcript`.

### Task 10: Input, opening screen, footer in chat

**Files:** Modify `components/Composer.tsx`, `App.tsx`, `components/CommandPanel.tsx` (status panel only); create `components/Opening.tsx`; delete `components/PromptHeader.tsx`.

**Interfaces — Consumes:** `Footer`, `ChoiceList`, `KeyHints`, `ActionRow`. **Produces:** `openingLines(p: { path: string; branch?: string; changedCount?: number; last?: { id: string; title: string } }): string[]` in `components/opening.ts`.

- [ ] **Step 1: Failing tests:** full data gives `On <branch> with 1 uncommitted file.` (plural for others, `with no uncommitted files.` for 0) and `Last time: <title>`; no git drops the branch line; no earlier session drops the last line; rendering the composer shows placeholder `Describe a task, or / for commands`, and `Luma is working` plus `stop  esc` while busy, and no `[ ` anywhere.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** the spec's Input and Opening sections. Render `Footer` under the input, wired to the model picker, the auto-mode toggle and the `context` panel. `last` is the newest chat for this workspace other than the active one. Slash suggestions use `ChoiceList` (Tab still completes). `attach` action appears when idle with empty input; attachments list one per line. Keep Markdown preview without label or border. Keep today's behaviour for Enter while busy, but block submit while `cancelPending`. Remove token and cost props; if the status panel's output lacks session cost or tokens, append them there from `state.usage`.
- [ ] **Step 4:** UI gate. **Step 5: Commit** `Redraw the input and opening screen`.

### Task 11: Approvals, questions, exit confirmation

**Files:** Create `ui/src/approval.ts`, `approval.test.ts`, `components/ApprovalPrompt.tsx`, `ApprovalPrompt.test.tsx`; modify `Composer.tsx`, `QuestionPrompt.tsx`, `session.ts`, `App.tsx`.

**Interfaces — Consumes:** `parseDiff`, `ChoiceList`, `cancelPending`. **Produces:**
```ts
type ApprovalId = "yes" | "yes_auto" | "no";
approvalTitle(c: { name: string; input: string }): string
approvalChoices(c, o: { autoMode: boolean; narrow: boolean }): { id: ApprovalId; label: string }[]
initialApprovalIndex(choices, truncated: boolean): number
approvalKey(input: string, key: { escape: boolean }, choices, openedAt: number, now: number): ApprovalId | null
// session actions
approveAndAuto(): void   // sends prompt "/auto on", then confirm(true)
denyAndStop(): void      // confirm(false), then cancel()
```
Titles: `Apply this edit to <path>?` (path from the JSON input), `Run this command?`, `Approve this plan?`, else `Allow <tool>?`. Labels: `Yes`; `Yes, and turn on auto mode` (narrow `Yes, turn on auto mode`); `No, tell Luma what to do differently` (narrow `No, change it`). `yes_auto` only when `name === "run_command"` and auto mode is off. Auto hint: `Auto mode runs commands it judges safe and still asks about the rest.` Truncation warning: `Part of this change is not shown.`

- [ ] **Step 1: Failing tests:** choices by tool (`patch_file`: yes, no; `run_command` off: all three; on: yes, no; `approve_plan`: two); `initialApprovalIndex(choices, true)` points at `no`; `approvalKey("a", …, openedAt 1000, now 1200) === null`, at 1300 → `yes`; `d`, `n`, Esc → `no`; `y` → `yes`; `1`/`2`/`3` map by position and out of range → null; invalid JSON input for an edit gives `Allow patch_file?`. `denyAndStop` sends `confirm` with false before `cancel` (extract the send order into a function taking `send`). Rendering: Enter within 300 ms does nothing; the composer's draft `"half typed"` is unchanged after an approval appears, receives keys, and is answered.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** The 300 ms delay covers Enter and clicks too. The prompt replaces the input; show the command on `ctxbg` for `run_command`; the diff is the preceding `preview` message. Truncated comes from `parseDiff` of that preview. Ctrl+C still cancels. Questions use `ChoiceList` and keep free-text typing; `a`/`d` are plain text there. Exit confirmation: `Yes, exit` first and highlighted, then `Keep working`; Y/N/Esc as today.
- [ ] **Step 4:** UI gate. **Step 5: Commit** `Add the new approval, question and exit prompts`.

### Task 12: Command list, model picker, sessions, workspaces, search

**Files:** Modify `CommandPalette.tsx`, `ModelPicker.tsx`, `WorkspaceSwitcher.tsx`, `ConversationSearch.tsx`, `App.tsx` (each replaces the composer instead of sitting above the transcript).

**Interfaces — Consumes:** `ChoiceList`, `KeyHints`, `Footer`. Component props are unchanged. **Produces:** `<SearchLine value placeholder />` in `components/ui/SearchLine.tsx`.

- [ ] **Step 1: Failing rendering tests**, one per component: no title text (`Command palette`, `Choose a model`), no `[ × close ]`; typing filters; Enter calls the existing callback with the highlighted id; Esc closes; a filter with no match shows one line saying so and Enter calls nothing; model picker placeholders are `Search providers`, `Search models`, and `Search models for this session`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** Keep `fuzzyScore`, provider → key → model flow, custom provider, manual model ID, save toggle, and the workspace path entry (Enter on a typed `/path`) and dashboard text.
- [ ] **Step 4:** UI gate. **Step 5: Commit** `Move pickers onto the shared list`.

### Task 13: Command panels

**Files:** Modify `components/CommandPanel.tsx`; split into `components/panels/{RecordsPanel,PreviewPanel,InfoPanel}.tsx` with `panels/keys.ts` and `keys.test.ts`.

**Interfaces — Consumes:** Tasks 5–7. `CommandPanel` props are unchanged. **Produces:**
`panelKind(id: PanelId): "records" | "preview" | "info"`; `rowActivation(id: PanelId): "select" | "open"` (`select` for `approvals` and `tasks`); `recordActions(id, record): { id: string; label: string; keyName: string }[]`.

- [ ] **Step 0: Inventory.** From the current file's `useInput` and mouse handlers, write down every key and click per panel id in the commit message body. This is the keep-list.
- [ ] **Step 1: Failing tests:** `rowActivation("approvals")==="select"`, same for `tasks`, `files` → `open`; tasks in `queued|running|waiting_for_input|waiting_for_approval` offer cancel `c`, `failed|interrupted` offer retry `r`, completed offer none; approvals offer approve `a`, deny `d`. Rendering: Enter and a row activation on approvals never call `onAction`; `a` calls `onAction("approval_resolve", id, true)`; with no records `a` calls nothing.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** the spec's panel table. Tasks and approvals show the selected record's detail (approval: tool and formatted `arguments`) above the action row; the task filter line reads `ctrl+f to filter tasks`. Git keeps all nine views as one clickable row with number keys, plus stage, unstage and any revert flow; diff output goes through `DiffBlock` (it must show plain text if it has no recognisable diff lines). Changed-file rows show path and kind only. Keep monitor/task auto-refresh, paging, history prune confirmation and Ctrl+D notice dismissal.
- [ ] **Step 4:** UI gate. Check each keep-list entry by hand with `bun run dev`.
- [ ] **Step 5: Commit** `Redraw command panels`.

### Task 14: Teammates

**Files:** Modify `ui/src/TeammatesManager.tsx`; move views to `components/teammates/{TeammateList,TeammateSettings,TeammateChat}.tsx`; create `components/teammates/model.ts` and `model.test.ts`.

**Interfaces — Consumes:** Tasks 5–11. `TeammatesManager` props are unchanged. **Produces:** `teammateChoices(agents: AgentRecord[]): Choice[]` (name, status in `right`, final `{ id: "__new", label: "+ New teammate" }`).

- [ ] **Step 0: Inventory** every key, click, request and displayed field in the current three views, including `TaskActivity`. Keep all of them.
- [ ] **Step 1: Failing tests:** choices for 0 and 2 agents; list rendering shows selected details below, with no left border; delete prompt shows `No, keep <name>` highlighted, and pressing `a` or `d` there does not delete; `agent_global` offers no delete; a task `waiting_for_approval` shows a line containing `/approvals`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** the spec's Teammates section. One column. `c`, `e`, `p`, `d`, `q`, `1`–`5`, `g` as today; Enter on `+ New teammate` starts naming. No current-work column. No approval prompt in Teammate chat. Standalone footer says `esc exit`.
- [ ] **Step 4:** UI gate, then try `bun run src/index.tsx teammates` and `/teammates` in chat.
- [ ] **Step 5: Commit** `Redraw Teammates in one column`.

### Task 15: Cleanup, narrow terminals, final check

**Files:** `theme.ts` (remove aliases and `glyphs`); delete `components/{Tips,Mascot}.tsx` after `grep` confirms no imports, and `hooks/{useSpinner,usePulseColor,useMotionFrame}.ts` once unused; `ui/README.md` and `docs/` mentions of themes, Ctrl+T or old keys.

- [ ] **Step 1: Failing test** `narrow.test.tsx`: render the chat with a diff and an approval, each list and each Teammates view at 48 columns; assert every output line has `displayWidth <= 48`.
- [ ] **Step 2:** Run it; fix each overflow using the spec's Narrow terminals rules until it passes.
- [ ] **Step 3:** Remove aliases and dead files. `grep -rnE 'borderStyle|theme\.(brand|muted|chrome|secondary|border|surface)|\[ [A-Z]' ui/src` returns only justified Markdown table or code-block hits.
- [ ] **Step 4:** Run the UI gate and the Core gate.
- [ ] **Step 5: Real-terminal pass**, in a dark and a light profile, wide and 48 columns: opening, a turn with tools, edit and command approvals, a long diff, each picker and panel, Teammates; mouse hover and click with long scrollback and in fullscreen; Shift-drag copy; watch for flicker or lag while moving the mouse; `NO_COLOR=1` and a 256-colour session. Check whether bold alone makes your messages distinct; if not, ask the user instead of adding a marker. Record what was and was not checked, including whether the OSC 11 query worked.
- [ ] **Step 6: Commit** `Remove the old TUI styling`.
