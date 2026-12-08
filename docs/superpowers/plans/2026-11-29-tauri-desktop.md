# Tauri Desktop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Electron with Tauri 2 in Luma Desktop, with the same features on macOS, Linux, and Windows.

**Architecture:** The React interface keeps calling `window.luma`. A TypeScript bridge implements it: protocol methods build `ClientMessage`s and pass them through one allow-listed Rust relay to `luma-core desktop-server`. Everything touching files, processes, or the OS is a Rust command. Electron and Tauri build side by side until the last task.

**Tech Stack:** Tauri 2, Rust 2024, `portable-pty`, TypeScript, React 19, Vite 5, npm, `bun test` for TypeScript tests.

**Spec:** `docs/superpowers/specs/2026-11-29-tauri-desktop-design.md`

**Source of truth for behaviour:** `desktop/src/main.ts`, `preload.ts`, `notifications.ts`, `installRecord.ts`, `notificationPreferences.ts`. When porting, keep values and user-visible error text exactly.

## Global Constraints

- Tauri 2 stable, never 3.
- `desktop/` installs with npm. TypeScript tests run with `bun test`; add no test-runner dependency.
- `desktop/src-tauri/Cargo.toml` has its own `[workspace]` table. Root `cargo` commands must not build it.
- Targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`, `aarch64-unknown-linux-gnu`, `x86_64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`.
- Identifier `com.thelumateam.luma`; product and binary name `Luma`.
- Layout: `Luma.app/Contents/MacOS/Luma` with `Contents/Resources/luma-core`; `Luma.exe` or `Luma` with `resources/luma-core[.exe]`.
- Desktop's own files (`notifications.json`, `workspace.json`, `core-binary.json`) stay in `<OS config dir>/Luma`. Shared Core files stay in `<OS config dir>/luma`. Do not use Tauri's identifier-based data directory for either.
- No change to the Core protocol (`PROTOCOL_VERSION` 4), the Ink client, or the dashboard.
- No performance refactoring and no redesign.
- A strict content security policy. `csp: null` is forbidden. Grant only Tauri permissions in use.
- Releases keep shipping Electron until Task 14.
- No Docker.

## Review Focus

1. A workspace path that leaves the folder by `..`, an absolute path, a symlinked parent, or a sibling sharing the prefix (`/w/app` and `/w/app-evil`): read and write are refused. (Task 5)
2. Core output that is split across reads, very large (a long session snapshot of several MiB), or blank lines: every message arrives whole, blanks are ignored. (Task 3)
3. Terminal output that splits a multi-byte character between two PTY reads: no replacement characters appear. (Task 6)
4. Old settings that are missing, corrupt, or already imported: the app starts, and newer Tauri settings are never overwritten. (Task 11)
5. A confirmation dialog dismissed with Escape or by clicking outside, or a second one requested while one is open: the dismissed or displaced action does not run. (Task 9)

## File Structure

```
desktop/
  vite.tauri.config.mts        Tauri renderer build; swaps the entry script
  scripts/package-tauri.mjs    Builds and assembles out/Luma-<platform>-<arch>
  src/bridge/entry.ts          Installs the bridge, then imports ../renderer
  src/bridge/transport.ts      invoke wrapper, event fan-out
  src/bridge/protocol.ts       window.luma methods that speak the Core protocol
  src/bridge/native.ts         window.luma methods backed by Rust commands
  src/bridge/index.ts          createBridge(): Window["luma"]
  src/utils/dialogs.ts         confirmAction / alertUser
  src/components/DialogHost.tsx
  src-tauri/src/
    lib.rs          builder, command registration, app lifecycle
    paths.rs        config directories, install record
    core.rs         Core process, framing, request matching, respawn
    allowlist.rs    message type -> reply type and timeout
    workspace.rs    tree, read, write, attachments, workspace selection
    terminal.rs     embedded and external terminals, login PATH
    settings.rs     core binary choice, gateway, skills, extension folders
    titlebar.rs     title bar status file
    window.rs       window setup, menus, links, theme, full screen
    notifications.rs
    migrate.rs      one-time import of Electron local storage
```

All commands return `Result<T, String>`; the string is the user-visible message. Rust tests run with `cargo test --manifest-path desktop/src-tauri/Cargo.toml`.

---

### Task 1: Shell that loads the interface

**Files:**
- Create: `desktop/src-tauri/{Cargo.toml,Cargo.lock,build.rs,tauri.conf.json,capabilities/default.json,icons/}`, `desktop/src-tauri/src/{main.rs,lib.rs,paths.rs}`, `desktop/vite.tauri.config.mts`, `desktop/src/bridge/{entry.ts,transport.ts,index.ts}`
- Modify: `desktop/package.json`, `.gitignore`

**Interfaces:**
- Produces: `paths::desktop_dir() -> PathBuf` (`<config>/Luma`), `paths::core_dir() -> PathBuf` (`<config>/luma`), `paths::InstallRecord { luma_home, user_name, default_workspace: Option<String> }`, `paths::read_install_record(dir: &Path) -> InstallRecord`, `paths::find_installed_core(record, home: &Path) -> Option<PathBuf>`, `paths::default_workspace(record, home: &Path) -> PathBuf`
- Produces: `window.__LUMA_PLATFORM__` (`"darwin" | "win32" | "linux"`), set by a Tauri initialization script
- Produces: `transport.ts`: `call<T>(command: string, args?: Record<string, unknown>): Promise<T>` (rejects with `Error(message)`), `subscribe<T>(event: string, cb: (value: T) => void): () => void` (synchronous unsubscribe), `ready(): Promise<void>` (all native listeners registered)

- [ ] **Step 1: Write failing tests in `paths.rs`** for the behaviour in `installRecord.ts`: `missing_or_invalid_record_is_empty`, `blank_fields_are_ignored`, `installed_core_prefers_recorded_home_then_default` (default is `%LOCALAPPDATA%\Luma` on Windows, `~/.local/share/luma` elsewhere), `default_workspace_falls_back_to_home_when_not_a_directory`
- [ ] **Step 2: Run** the Rust tests. Expected: compile failure.
- [ ] **Step 3: Scaffold the crate and implement `paths.rs`.** Window: 1280×820, minimum 900×600, title `Luma`. Add scripts `tauri:dev`, `tauri:build`; dev server on port 5173; `NODE_OPTIONS=--max-old-space-size=4096` for builds (Monaco exhausts the default heap).
- [ ] **Step 4: Add the entry.** `vite.tauri.config.mts` rewrites `/src/renderer.tsx` in `index.html` to `/src/bridge/entry.ts`. `entry.ts` assigns `window.luma`, awaits `ready()`, then `await import("../renderer")`. At this stage the bridge returns `platform` and `getStatus() -> {connected:false}`; other methods reject with `Not available yet.`
- [ ] **Step 5: Set the CSP.** Start from `default-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost`. Loosen only for a violation seen in the console, and record why in a comment in the plan's findings file.
- [ ] **Step 6: Verify.** Rust tests pass; `npm run typecheck` passes; `npm run tauri:dev` shows Luma's connection screen with no console errors; `cargo build` at the repository root does not compile `src-tauri`; `npm start` (Electron) still works.
- [ ] **Step 7: Commit** `feat(desktop): add a Tauri shell beside Electron`

### Task 2: Risk checks (gate)

**Files:**
- Create: `docs/superpowers/plans/2026-11-29-tauri-desktop-findings.md`

**Interfaces:**
- Produces: for each risk and each system: pass, or the workaround to use. Tasks 8, 10, and 11 consume the title bar, notification, and storage decisions.

Linux and Windows need a real machine or VM with a screen; CI cannot check these. If none is available, stop and ask the owner.

- [ ] **Step 1: Editor.** In the Tauri shell, with a temporary uncommitted fake bridge, open a TypeScript file of 4,500 lines. All visible lines must be drawn and coloured, before and after typing, scrolling, and resizing. If lines are blank, find the cause before continuing.
- [ ] **Step 2: Terminal and chat.** A streamed Markdown reply and coloured terminal output draw correctly.
- [ ] **Step 3: Dialogs.** Record what `window.confirm`, `window.alert`, and `window.prompt` do.
- [ ] **Step 4: Notifications.** Choose a library that shows a notification and reports a click, including after the window is minimized. Record the library and the API used.
- [ ] **Step 5: Title bar.** macOS overlay with traffic lights at (18, 16); Windows window buttons usable at height 48 in colours `#1A1918`/`#ECEBE8` (dark) and `#EDECE9`/`#1C1B1A` (light); dragging and double-click maximize; macOS vibrancy and Windows acrylic. Record whether macOS needs `macOSPrivateApi`.
- [ ] **Step 6: Old settings.** Set recognisable `luma.*` values in the packaged Electron app. Determine whether Tauri code can read them reliably while Electron is closed (location and format per system). Choose **direct import** or **export release**.
- [ ] **Step 7: Write the findings, commit, and report to the owner.** Stop here if any risk has no workable answer, or if **export release** is chosen (it adds an Electron release the owner must agree to ship first).

### Task 3: Core connection

**Files:**
- Create: `desktop/src-tauri/src/{core.rs,allowlist.rs}`
- Modify: `desktop/src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `paths::*`
- Produces commands: `core_status() -> {connected: bool}`, `core_retry()`, `core_send(message: Value)`, `core_request(message: Value) -> Value` (the whole reply envelope)
- Produces event `luma:event` (a Core envelope as JSON)
- Produces `CoreHandle::{start(), stop(), restart_and_wait().await -> Result<(), String>}` and `binary_path() -> PathBuf`

`allowlist.rs` exposes `reply_for(message_type) -> Option<(&str, Duration)>`. Rust assigns `data.request_id` (UUID), overwriting any supplied one. Timeouts are 10 s except where shown.

| Request types | Reply |
|---|---|
| `history_list` | `history_list` |
| `get_commands` / `run_command` | `commands` / `command_output` |
| `agents_list` / `agent_create`, `agent_update`, `agent_set_status` / `agent_delete` | `agents` / `agent_saved` / `agent_deleted` |
| `tasks_list` / `task_create`, `task_cancel`, `task_steer`, `task_answer_question`, `task_retry`, `task_rename` / `task_delete` | `tasks` / `task_saved` / `task_deleted` |
| `task_actions_list` / `task_actions_reconcile` | `task_actions` / `task_actions_reconciled` |
| `events_since` / `usage_summary` / `runtime_subscribe` | `runtime_events` / `usage_summary` / `runtime_subscribed` |
| `browser_view` (10 s), `browser_take_control` (60 s), `browser_release` (30 s), `browser_clear` (30 s) | `browser_view` |
| `groups_list`, `group_create`, `group_delete` / `group_post`, `group_transcript` / `agent_presence_list` | `groups` / `group_transcript` / `agent_presence` |
| `plugins_list` / `plugin_install`, `plugin_set_enabled` / `plugin_uninstall` | `plugins` / `plugin_saved` / `plugin_deleted` |
| `mcp_list` / `mcp_catalog` (25 s) | `mcp_servers` / `mcp_catalog_result` |
| `mcp_catalog_install`, `mcp_add_stdio`, `mcp_add_http`, `mcp_set_enabled`, `mcp_update` / `mcp_remove` | `mcp_saved` / `mcp_deleted` |
| `approvals_list` / `approval_resolve` | `approvals` / `approval_resolved` |
| `memory_list` / `memory_add` / `memory_delete` | `memory` / `memory_saved` / `memory_deleted` |
| `schedules_list`, `check_in_set` / `schedule_create`, `schedule_set_enabled` / `schedule_delete` | `schedules` / `schedule_saved` / `schedule_deleted` |
| `event_triggers_list` / `event_trigger_create`, `event_trigger_set_enabled` / `event_trigger_delete` | `event_triggers` / `event_trigger_saved` / `event_trigger_deleted` |
| `get_providers` / `get_models` (60 s) | `providers` / `models` |
| `get_setup_config` / `save_setup_config` | `setup_config` / `setup_saved` |
| `set_model`, `set_session_model` (60 s) | `model_changed` |

`core_send` accepts only `get_session`, `prompt`, `confirm`, `answer_question`, `cancel`.

Lifecycle, from `main.ts`: handshake timeout 15 s; requests wait for readiness; at most 3 respawns, delayed `attempt` seconds; the count resets only after 30 s of stable running; stderr is logged; Core gets `desktop-server`, the workspace as its directory, and `LUMA_TITLEBAR_STATUS_FILE=<core_dir>/titlebar-status.json`. After `ready`, subscribe to runtime events. A failure emits `{type:"error",data:{message,request_id:null,category:"initialization_failed"}}`. Binary order: `LUMA_BINARY`; saved custom path; saved `path` mode; installed Core (packaged only); bundled resource, or in development `../target/debug` then `../target/release`, else `luma-core` on `PATH`.

- [ ] **Step 1: Write failing tests.** Drive `core.rs` with a fake Core (a small test binary or script chosen by the test) through an injectable command and event sink:
  - `ready_with_wrong_version_fails` (version `5`)
  - `protocol_version_matches_shared_and_core`: reads `shared/protocol.ts` and `src/protocol.rs` and asserts both equal the Rust constant `4`
  - `reply_is_matched_by_request_id`, `error_reply_rejects_with_its_message`, `unexpected_reply_type_rejects` (`Unexpected response to request: <type>.`), `request_times_out`
  - `every_request_type_is_listed_and_others_are_refused` (`shutdown` is refused by both commands)
  - `invalid_json_line_fails_the_core`, `blank_lines_are_ignored`, `split_and_multi_megabyte_messages_arrive_whole` (a 5 MiB line written in 7-byte and 64 KiB chunks)
  - `exit_rejects_pending_and_respawns_at_most_three_times`, `requested_stop_does_not_respawn`
  - `events_from_a_replaced_process_are_ignored`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** both files and register the commands.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): run Luma Core from the Tauri shell`

### Task 4: Protocol half of the bridge

**Files:**
- Create: `desktop/src/bridge/protocol.ts`, `desktop/src/bridge/protocol.test.ts`
- Modify: `desktop/src/bridge/{index.ts,entry.ts}`, `desktop/package.json`

**Interfaces:**
- Consumes: `call`, `subscribe`; commands from Task 3
- Produces: `createProtocolMethods(deps: { call, subscribe, workspacePath: () => Promise<string> }): Partial<Window["luma"]>` covering every method that `preload.ts` routes to a protocol message, plus `getStatus`, `retryConnection`, `onEvent`

Port argument defaults from `main.ts` exactly: the default agent configuration in `luma:create-agent` (including its read-only tool list), `tasks_list` limit 500, `events_since` limit 1000 with the sequence clamped to a non-negative integer, `memory_list` limit 200 and query null, memory source `"desktop"`, `create-task` defaulting to the current workspace, `restoreChat`/`clearSession` as `prompt` then `get_session`, `saveSetupConfig` followed by `set_model`, `saveProviderSettings` without it, and the checks `isAppConfigInput`, `isSupportedProvider`, the session-model shape, and non-empty question answers. Every event and reply passes through `parseServerEvent(JSON.stringify(value))`. `subscribeRuntime` resolves to nothing.

- [ ] **Step 1: Write failing tests** with a fake `call` that records arguments:
  - `createAgent sends the read-only default configuration` (asserts `require_approval_for_mutations: true`, `allow_network: false`, `workspace` and `allowed_workspaces` equal the current workspace)
  - `getRuntimeEvents clamps the sequence` (`-3` and `NaN` become `0`, `4.9` becomes `4`)
  - `saveSetupConfig sets the model after saving`, `saveProviderSettings does not`
  - `restoreChat sends restore then get_session`
  - `invalid input is rejected without calling Rust` (bad provider, blank answer, bad config)
  - `a malformed reply rejects`, `a malformed event is reported as an error event and later events still arrive`
- [ ] **Step 2: Run** `bun test src/bridge`. Expected: FAIL.
- [ ] **Step 3: Implement.** Import `renderer.d.ts` types; do not change `renderer.d.ts`.
- [ ] **Step 4: Add `bun test src/bridge` as the `test` script, then run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Verify by hand** with a real Core: send a chat message, approve a tool, cancel a reply, open Teammates.
- [ ] **Step 6: Commit** `feat(desktop): connect the interface to Core under Tauri`

### Task 5: Workspace and files

**Files:**
- Create: `desktop/src-tauri/src/workspace.rs`, `desktop/src/bridge/native.ts`
- Modify: `desktop/src-tauri/src/lib.rs`, `desktop/src/bridge/index.ts`

**Interfaces:**
- Consumes: `CoreHandle::restart_and_wait`, `paths::*`
- Produces commands for `getWorkspace`, `getDefaultWorkspace`, `chooseProjectWorkspace`, `setWorkspace`, `chooseWorkspace`, `listWorkspaceFiles`, `readWorkspaceFile`, `writeWorkspaceFile`, `chooseChatAttachments`; event `luma:workspace-changed {path}`
- Produces: `workspace::resolve(root: &Path, relative: &str) -> Result<PathBuf, String>` (checks, then canonicalizes and checks again); `workspace::current() -> PathBuf`

File dialogs open from Rust; the interface never supplies a path for reading or writing outside the workspace. Startup selection follows `app.whenReady` in `main.ts`: `LUMA_WORKSPACE`, then `workspace.json`, then (packaged) the install record's workspace or home, then (development) the current directory, using its parent when run from `desktop/` inside the repository.

- [ ] **Step 1: Write failing tests** using temporary directories:
  - `refuses_absolute_and_parent_paths` → `Invalid workspace path.` / `Workspace paths cannot escape the selected folder.`
  - `refuses_symlinked_file_and_parent_leaving_workspace` → `Workspace symlinks cannot access files outside the selected folder.`
  - `refuses_sibling_sharing_the_prefix`
  - `write_requires_an_existing_file`, and writing through an escaping symlink leaves the target unchanged
  - `read_refuses_over_2_mib_and_binary`
  - `tree_skips_ignored_hidden_and_symlinks` (ignored: `.git node_modules target .next dist build .venv .DS_Store`; visible hidden folders: `.github .agents .vscode .husky .devcontainer`), `tree_stops_at_depth_8_and_2000_entries`, folders first
  - `attachments_enforce_limits` (9 files; one file over 1 MiB; total over 4 MiB; binary; invalid UTF-8), and names are workspace-relative inside it, base names outside
  - `startup_workspace_order`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Keep the error text from `main.ts`. Choosing or setting a workspace restarts Core and emits the change event only after Core is ready.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): port workspace and file access`

### Task 6: Terminals

**Files:**
- Create: `desktop/src-tauri/src/terminal.rs`
- Modify: `desktop/src-tauri/src/lib.rs`, `desktop/src/bridge/native.ts`

**Interfaces:**
- Consumes: `workspace::current`
- Produces commands for `startTerminal`, `writeTerminal`, `resizeTerminal`, `closeTerminal`, `openWorkspaceTerminal`; events `luma:terminal-data {id,data}`, `luma:terminal-exit {id,code,signal}`; `terminal::close_all()`; `terminal::load_login_path()`

- [ ] **Step 1: Write failing tests:**
  - `size_is_clamped` (columns 20–400, rows 5–160; default 100×28)
  - `input_over_16384_is_refused` → `Terminal input is too large.`
  - `utf8_split_between_reads_is_preserved` (feed `é`, `€`, and `🙂` split at every byte boundary to the decoder)
  - `shell_runs_in_workspace_with_env` (`TERM=xterm-256color`, `LUMA_WORKSPACE`), `exit_removes_the_session`, `close_all_ends_children`
  - `login_path_merge_keeps_order_without_duplicates`, `login_path_ignores_failure_and_output_over_64_kib`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `portable-pty` and an incremental UTF-8 decoder. Shell: `$SHELL` or `/bin/zsh` with `-l`; Windows `$PWSH` or `powershell.exe` with `-NoLogo`. External terminal commands and arguments match `openWorkspaceTerminal`. Login `PATH`: macOS only, `-ilc`, 5 s timeout. Close all terminals on page load start and on quit.
- [ ] **Step 4: Run.** Expected: PASS. Then by hand: run `vim` and `top`, resize, reload the window, and confirm no shells remain.
- [ ] **Step 5: Commit** `feat(desktop): port embedded and external terminals`

### Task 7: Settings, gateway, skills, and title bar status

**Files:**
- Create: `desktop/src-tauri/src/{settings.rs,titlebar.rs}`
- Modify: `desktop/src-tauri/src/{lib.rs,core.rs}`, `desktop/src/bridge/native.ts`

**Interfaces:**
- Produces commands for `getCoreBinary`, `chooseCoreBinary`, `setCoreBinary`, `getInstallUserName`, `getGatewayInfo`, `gatewayCommand`, `getGatewayLogs`, `openGatewayLog`, `getSkills`, `createSkill`, `saveSkill`, `deleteSkill`, `openExtensionFolder`, `choosePluginPackage`, `quit`; event `luma:titlebar-status` (`{text,color} | null`)

- [ ] **Step 1: Write failing tests:**
  - `core_binary_custom_requires_absolute_existing_executable_file`, `saved_settings_file_is_0600`, `invalid_saved_settings_fall_back_to_bundled`, `unknown_mode_is_refused`
  - `gateway_command_allows_only_status_start_stop_restart`, `log_lines_clamp_to_1_and_500` (default 100)
  - `skill_names_must_match` `^[a-z0-9][a-z0-9-]{0,63}$` (refuses `../x`, `A`, 65 characters), `skill_over_256_kib_leaves_no_folder`, `create_skill_does_not_overwrite`, `delete_missing_skill_fails`
  - `extension_folder_kind_is_limited` to `skills`, `plugins`, `mcp`
  - `titlebar_status`: stale after 600 s, text cut to 48 characters, unknown colour becomes `blue`, malformed or empty gives null
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Frontmatter format for new skills matches `luma:create-skill`. Poll the status file every 350 ms, sending only changes, and resend after a page load.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): port settings, gateway, skills, and status`

### Task 8: Window, menus, and links

**Files:**
- Create: `desktop/src-tauri/src/window.rs`
- Modify: `desktop/src-tauri/src/lib.rs`, `desktop/src-tauri/capabilities/default.json`, `desktop/src/bridge/native.ts`, `desktop/src/{index.css,design.css,refine.css,components/CommandSurfaces.css}` and the `.tsx` elements they mark draggable

**Interfaces:**
- Consumes: Task 2 title bar findings; `terminal::close_all`, `CoreHandle`
- Produces commands for `setTitlebarTheme` (`light|dark` only), `toggleFullscreen -> bool`; events `luma:open-settings`, `luma:new-chat`, `luma:open-workspace`, `luma:toggle-sidebar`

- [ ] **Step 1: Write failing tests** for `window::external_url(target: &str) -> Option<Url>`: accepts `http` and `https`; refuses `file:`, `javascript:`, `mailto:`, URLs with a user name or password, and invalid text. For `window::may_navigate(url, dev_url: Option<&Url>) -> bool`: only the app's own origin, or the dev server in development.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Menu labels, order, and shortcuts match `createApplicationMenu`. Apply macOS vibrancy and Windows acrylic as Task 2 recorded; Linux stays solid `#1A1918`. `native.ts` implements the matching `on*` subscriptions. Blocked navigation and new windows open externally. Pinch zoom is off. The right-click menu offers what `context-menu` in `main.ts` does (links, editing, spelling), with no browser Reload or Inspect in packaged builds. Single window; closing it ends terminals and Core, quits except on macOS, and clicking the Dock icon recreates both. Mirror every `-webkit-app-region` drag and no-drag rule with Tauri drag regions, leaving the CSS for Electron.
- [ ] **Step 4: Run** tests; then check every menu item, shortcut, drag area, and both themes by hand on each system.
- [ ] **Step 5: Commit** `feat(desktop): port window behaviour and menus`

### Task 9: In-app dialogs

**Files:**
- Create: `desktop/src/utils/dialogs.ts`, `desktop/src/utils/dialogs.test.ts`, `desktop/src/components/DialogHost.tsx`
- Modify: `desktop/src/App.tsx`, `desktop/src/components/{McpStore,GroupChat,ExtensionsPanel,BrowserPanel,RenameDialog}.tsx`

**Interfaces:**
- Produces: `confirmAction(message: string): Promise<boolean>`, `alertUser(message: string): Promise<void>`, `dialogQueue: { current(): DialogRequest | null; resolve(accepted: boolean): void; subscribe(cb): () => void }`

Apply to every use that Task 2 found unreliable. If all work on all three systems, record that and skip this task.

- [ ] **Step 1: Write failing tests:** `confirm resolves true only on accept`; `dismiss resolves false`; `a second request resolves the first as false`; `with no mounted host a confirm resolves false`.
- [ ] **Step 2: Run** `bun test src/utils/dialogs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Escape and backdrop clicks dismiss; focus starts on Cancel; use existing dialog styles. At each call site, `await` before acting and re-check anything that may have changed meanwhile (the selected item still exists).
- [ ] **Step 4: Run** tests, typecheck, lint. Confirm `grep -rn "window\.\(confirm\|alert\)" desktop/src` finds nothing.
- [ ] **Step 5: Commit** `fix(desktop): use in-app confirmation dialogs`

### Task 10: Notifications

**Files:**
- Create: `desktop/src-tauri/src/notifications.rs`
- Modify: `desktop/src-tauri/src/{lib.rs,core.rs}`, `desktop/src/bridge/native.ts`

**Interfaces:**
- Consumes: Task 2 library choice; `luma:event` `runtime_update` events
- Produces commands for `getNotificationPreferences`, `setNotificationPreferences`, and the `onOpenTeammate` subscription (`setLeadCheckIn` belongs to Task 4); event `luma:open-teammate` (agent ID string)

- [ ] **Step 1: Write failing tests** mirroring `notificationPreferences.ts`: defaults (`enabled`, quiet hours off, `22:00`–`08:00`, none muted); invalid times fall back; at most 500 muted IDs; quiet hours same-day and overnight, start inclusive and end exclusive; muted or disabled never notify; only `teammate.notification` events with an agent ID and string `name` and `body`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Save as pretty JSON, mode 0600. Do not notify while the window is focused. A click restores, shows, and focuses the window, then emits the event. Windows uses the identifier as its application user model ID.
- [ ] **Step 4: Run** tests; then check a real notification and click on each system.
- [ ] **Step 5: Commit** `feat(desktop): port Teammate notifications`

### Task 11: Carry over saved settings

**Files:**
- Create: `desktop/src-tauri/src/migrate.rs`, fixtures under `desktop/src-tauri/tests/fixtures/`
- Modify: `desktop/src/bridge/entry.ts`

**Interfaces:**
- Consumes: Task 2 storage findings
- Produces commands `legacy_settings() -> Option<HashMap<String,String>>`, `legacy_settings_done()`

`entry.ts` applies the values before importing the renderer, because stores read `localStorage` when first imported. Only keys starting `luma.` are taken. An existing Tauri value always wins. `legacy_settings_done` records a marker file in `desktop_dir()` and is called only after the writes succeed. Electron's data is never modified or deleted.

This plan assumes **direct import**. If Task 2 chose **export release**, revise this task with the owner first.

- [ ] **Step 1: Write failing tests** against fixtures captured in Task 2 for each system: `reads_luma_keys_including_non_ascii_and_large_workspace_values`, `missing_store_returns_none`, `corrupt_store_returns_none`, `after_done_returns_none`, `non_luma_keys_are_ignored`. TypeScript test: `existing values are not overwritten`, `a failed write does not mark done`, `a failed read still starts the app`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Read from a temporary copy of the store.
- [ ] **Step 4: Run.** Expected: PASS. By hand: set up projects, a pinned and a renamed chat, and a theme in Electron, then open Tauri.
- [ ] **Step 5: Commit** `feat(desktop): import settings from the Electron app`

### Task 12: Packaging and CI

**Files:**
- Create: `desktop/scripts/package-tauri.mjs`
- Modify: `.github/workflows/{validation.yml,release.yml}`, `scripts/package-bundle.py`, `desktop/src-tauri/tauri.conf.json`

**Interfaces:**
- Produces: `node scripts/package-tauri.mjs --platform <darwin|linux|win32> --arch <arm64|x64>` with `LUMA_CORE_BINARY`, writing `desktop/out/Luma-<platform>-<arch>/` in the layout in Global Constraints; exits non-zero if the build fails or the executable or bundled Core is missing

- [ ] **Step 1: Write the script and its checks.** On macOS, sign ad hoc and run `codesign --verify --deep --strict`.
- [ ] **Step 2: Verify the failure path:** an invalid `LUMA_CORE_BINARY` exits non-zero. Then package locally and open the app from Finder.
- [ ] **Step 3: Update `package-bundle.py`:** component `electron-desktop` becomes `tauri-desktop`. Run `bash scripts/test-install.sh`. Expected: PASS.
- [ ] **Step 4: Update CI.** `validation.yml` installs `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev` and runs `cargo fmt --check`, `clippy --all-targets -- -D warnings`, and `test` with `--manifest-path desktop/src-tauri/Cargo.toml`, plus `npm test --prefix desktop` (widen the script to `bun test src`). Add a manually triggered job that builds the Tauri bundle on all five targets; `release.yml` keeps packaging Electron until Task 14.
- [ ] **Step 5: Verify** both workflows on a pushed branch (ask before pushing). Expected: all five Tauri builds pass.
- [ ] **Step 6: Commit** `ci(desktop): build and check the Tauri app`

### Task 13: Installers and doctor

**Files:**
- Modify: `scripts/{install.sh,install.ps1,test-install.sh,test-install.ps1}`, `src/doctor.rs`

**Interfaces:**
- Consumes: the bundle from Task 12. These changes apply only when `bundle.json` lists `tauri-desktop`, since a newer script can install an older release.

- [ ] **Step 1: Write failing installer tests:**
  - Linux, `tauri-desktop` bundle, WebKitGTK 4.1 missing, `apt-get` present: it is installed (`libwebkit2gtk-4.1-0`)
  - Linux, missing and not installable: the install still succeeds and prints that Luma Desktop needs WebKitGTK 4.1
  - Linux or Windows, `electron-desktop` bundle: no new checks run
  - Windows, WebView2 missing: it is installed with Microsoft's Evergreen bootstrapper after verifying its Authenticode signature is Microsoft's; failure prints instructions and does not fail the install
  - Upgrade from an Electron fixture replaces the whole app directory, leaving no Electron files, and one launcher entry
- [ ] **Step 2: Write failing `doctor.rs` tests:** `desktop_app_reports_missing_webview_runtime` on Linux and Windows.
- [ ] **Step 3: Run** `bash scripts/test-install.sh` and `cargo test doctor`. Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** those plus `shellcheck scripts/install.sh scripts/test-install.sh` and the root CI cargo commands. Expected: PASS.
- [ ] **Step 6: Commit** `feat(install): support the Tauri desktop app`

### Task 14: Accept, switch over, and remove Electron

**Files:**
- Create: `docs/desktop-acceptance.md`
- Delete: `desktop/{forge.config.ts,forge.env.d.ts,vite.main.config.ts,vite.preload.config.ts}`, `desktop/src/{main.ts,preload.ts,notifications.ts,installRecord.ts}`
- Modify: `desktop/{package.json,package-lock.json,tsconfig.json}`, `release.yml`, `validation.yml`, `CLAUDE.md`, `README.md`, `CHANGELOG.md`, `docs/{installation,releasing,architecture}.md`, `shared/protocol.ts` (comment), CSS with `-webkit-app-region`

**Interfaces:**
- Consumes: everything above

- [ ] **Step 1: Write the checklist:** one line per `window.luma` member in `renderer.d.ts`, per menu item, and per window behaviour, with a column per system. Include fresh install and upgrade from the last Electron release.
- [ ] **Step 2: Run it** on all three systems. Fix failures. Do not continue with any unchecked line.
- [ ] **Step 3: Repeat the macOS comparison** with the finished app against the last Electron build, five alternating runs each: memory (macOS `footprint`, all app processes) when idle, after a streamed reply, after terminal output, and in the editor; frame gaps while streaming; keystroke time. Record medians in the findings file. If the app is visibly worse in use, stop and tell the owner.
- [ ] **Step 4: Get the owner's approval to remove Electron.**
- [ ] **Step 5: Switch and remove.** `release.yml` uses `package-tauri.mjs`; drop the Windows 2022 pin comment and `node-pty` workarounds (change the runner image only if its build passes). Move the Tauri scripts to `start`, `package`, `typecheck`; keep `playwright` as a development dependency (used by `src/tools/browser.rs`); move `notificationPreferences.ts` types only if the settings interface still imports them. Release notes promise no memory saving.
- [ ] **Step 6: Verify:** every command in `CLAUDE.md`, the five release builds, and `git grep -niE 'electron|node-pty'` returning only historical entries, old specs and plans, and the installers' handling of older releases.
- [ ] **Step 7: Commit** `feat(desktop)!: replace Electron with Tauri`
