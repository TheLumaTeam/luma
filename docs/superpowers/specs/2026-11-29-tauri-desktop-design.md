# Move Luma Desktop from Electron to Tauri

## Intent

Replace Electron with Tauri 2. The reason, in the owner's words: "Electron is
so slow, bad, and eats memory."

This project is the move only. Speed and memory work is a second project that
starts after the move.

## Goals

- Luma Desktop runs on Tauri 2 on every target released today: macOS (arm64,
  x86_64), Linux (arm64, x86_64), and Windows (x86_64).
- Everything the Electron app does, the Tauri app does.
- The download and installed size are much smaller.
- Installing, upgrading, and uninstalling work as described in
  `2026-11-28-desktop-app-install-design.md`.
- Electron is removed once the Tauri app matches it.

## Non-goals

- Lowering memory use or making the interface faster. Do not refactor
  `App.tsx` or change rendering behaviour for performance.
- Redesigning the interface.
- Changing the Core protocol, the Ink client, or the dashboard.
- Native installers, code signing, notarization, and auto-update.

## Anti-goals

- A feature disappears or silently does nothing.
- Upgrading leaves a broken app, two apps, or a launcher entry that fails.
- The new app is less safe: the interface gains access to files or processes
  that it cannot reach today.
- A release ships Tauri on a platform where nobody has run it.

## What is known from testing

A throwaway test on one Apple silicon Mac (macOS 27.2) ran the real Luma
interface with a simulated backend in minimal Tauri and Electron apps. These
are single runs, so treat them as indications.

| | Tauri | Electron |
|---|---|---|
| Test app size, without Core | 9.6 MB | 303 MB |
| Memory when idle | 229 MB | 351 MB |
| Memory after a streaming reply | 541 MB | 572 MB |
| Memory after terminal output | 466 MB | 542 MB |
| Memory in the editor | 700 MB | 806 MB |
| 95th percentile frame gap while streaming | 26 ms | 17.5 ms |
| Median keystroke time in the editor | 20 ms | 19.6 ms |

- An earlier Tauri run used 349 MB when idle, against 367 MB for Electron in
  its own run. The idle saving is not established.
- The owner's move does not depend on a memory saving in this project. Release
  notes must not promise one.
- The terminal and Monaco loaded in WebKit with no console errors.
- In a smaller, separate test page, Monaco in WebKit drew only the line being
  typed and left the other lines blank. The cause was not found. It may be that
  page's setup. The editor in the full interface was not checked visually.
- Nothing was tested on Linux or Windows.

## Constraints

- Tauri 2 stable. Tauri 3 is in alpha.
- `desktop/` keeps using npm.
- The root `cargo` commands in CI must not start building the desktop shell, so
  the Tauri crate is not a member of the root package's workspace.
- Existing installs upgrade in place, so these stay the same:
  - the bundle identifier `com.thelumateam.luma`
  - `~/Applications/Luma.app` with its executable at `Contents/MacOS/Luma` and
    Core at `Contents/Resources/luma-core`
  - `desktop/Luma.exe` on Windows and the `desktop/Luma` executable on Linux
- The Core protocol is unchanged.

## Approaches

### Framework

| Option | Trade-off | Result |
|---|---|---|
| Tauri 2 | Keeps the React interface, Monaco, and xterm. Uses a different browser engine per system. | **Chosen** |
| GPUI | No web view. Every screen is rebuilt, and the framework is pre-1.0. | Not chosen. Its benchmark was stopped before it gave a fair result. |

### Order

| Option | Trade-off | Result |
|---|---|---|
| Move, then optimize | Faults from the move are easy to trace. The first release may not feel faster. | **Chosen** |
| Optimize, then move | Earlier gains in today's app, but the move waits. | Not chosen |
| Both together | One release with gains, but faults are hard to trace. | Not chosen |

### Connecting the interface to the backend (builder's call, not yet discussed)

| Option | Trade-off | Result |
|---|---|---|
| One Rust command per current channel | Closest to today, but about 100 handlers, mostly simple relays, and Rust must restate many protocol messages. | Not chosen |
| A TypeScript bridge that builds protocol messages, plus one Rust relay command with an allow list | Reuses `shared/protocol.ts` and keeps Rust small. Every check that protects the user must be moved into Rust. | **Chosen** |

## Design

### Layout

- `desktop/src-tauri/`: the new Rust shell.
- `desktop/src/bridge/`: a TypeScript implementation of `window.luma`.
- `renderer.d.ts` stays the contract, so interface code keeps calling
  `window.luma` as it does today.
- `window.luma.platform` must be set before the first paint.

### Core connection

- Rust starts `luma-core desktop-server`, reads its JSON lines, matches replies
  by `request_id`, applies timeouts, forwards events, and handles Core exiting.
- Core is found in the same order as today: the user's saved choice,
  `install.json`, then the bundled copy. Development builds use
  `../target/{debug,release}/luma-core` or `LUMA_BINARY`.
- The relay accepts only the message types the interface sends today. The list
  comes from `main.ts`.
- Replies are checked with `parseServerEvent`.

### Work that moves from `main.ts` into Rust

Anything that touches files, processes, or the operating system:

- Workspace listing, reading, and writing, including the checks against paths
  and symlinks that leave the workspace.
- Chat attachments, with the current limits: 8 files, 1 MiB each, 4 MiB total,
  UTF-8 text only.
- Embedded terminals (`portable-pty` replaces `node-pty`). They close when the
  page reloads or the app quits.
- Opening an external terminal, loading the login shell's `PATH`, gateway
  commands and logs, skills and extension folders, the title bar status file,
  and the choice of Core binary.
- Every other validation `main.ts` performs on values from the interface.

These checks get Rust tests. The desktop app has no tests today.

### Window and system features

| Feature | Change |
|---|---|
| Title bar dragging | `-webkit-app-region` becomes Tauri drag regions. |
| macOS title bar | Overlay style with the traffic lights where they are now. |
| Windows title bar | Electron's title bar overlay has no direct equivalent. Keep minimize, maximize, and close working, including theme colours. |
| Background material | Keep macOS vibrancy and Windows acrylic. Linux stays solid. |
| Menus | Recreate the application menu and shortcuts, and the right-click menu: links, editing, and spelling. |
| Links and navigation | External links open in the browser. The window cannot navigate away from the app. |
| Notifications | Keep the preferences, and keep click-to-open-Teammate. Check early that the chosen library reports clicks on all three systems. |
| `confirm`, `alert`, `prompt` | Do not rely on the web view's built-in versions. Check them, and replace any that do not work with an in-app dialog. A confirmation that cannot be shown must count as "no". |
| Security | Set a strict content security policy and grant only the Tauri permissions in use. The test app disabled the policy; do not copy that. |

### Saved settings and projects

Electron keeps projects, pinned and renamed chats, theme, layout, and other
preferences in the web view's local storage. Tauri uses different storage, so
without extra work they are lost on upgrade. Chats themselves come from Core.

**Decided:** carry them over (approved with this design). The builder first
tests how to read Electron's storage from the new app. If that is not reliable,
the last Electron release exports the `luma.*` keys to a file in the Luma
configuration folder, which Tauri imports once. The fallback only helps users
who open that release before upgrading.

Notification preferences, the saved workspace, and the choice of Core binary
are ordinary files. The new app reads them from their current locations.

### Packaging, installers, and CI

- `release.yml` builds with the Tauri CLI. The `node-pty` workarounds go.
- `package-bundle.py` keeps the bundle layout. `electron-desktop` in
  `bundle.json` becomes `tauri-desktop`.
- macOS keeps ad hoc signing.
- Linux needs WebKitGTK 4.1 at run time. `install.sh` installs it where it
  already installs system packages, and otherwise says what is missing.
  Distributions without it lose Desktop support; the installer must say so.
- Windows needs WebView2. `install.ps1` checks for it and installs it when it
  is missing, because Luma does not use a Tauri installer.
- `luma-core doctor` checks for these where it checks the Desktop app.
- `validation.yml` runs format, Clippy, and tests for the Tauri crate, plus the
  existing desktop type check and lint.
- Update the installer tests, `CLAUDE.md`, `README.md`, and `docs/`.
- `src/tools/browser.rs` falls back to `desktop/node_modules/playwright` in
  development. Keep `playwright` in `desktop/package.json` as a development
  dependency.

## Order of work

Both apps build from the same interface until step 5. Releases keep shipping
Electron until then.

1. **Check the risks.** On all three systems: the editor draws correctly,
   dialogs, notification clicks, the custom title bar, and reading old settings.
   Stop and report if one has no workable answer.
2. Build the shell, bridge, and Core connection until a chat works.
3. Port the remaining features.
4. Update packaging, installers, and CI.
5. Pass the acceptance checks, then remove Electron.

## Acceptance

- A written checklist covers every `window.luma` method, menu item, and window
  behaviour, and passes on macOS, Linux, and Windows.
- A fresh install and an upgrade from the last Electron release both work on
  each system.
- CI passes and all five release targets build.
- The macOS comparison is repeated with the finished app, five runs each, and
  the results are recorded as the starting point for the optimization project.
  They do not block the release unless the app is visibly worse in use.

## Left to the builder

- Rust module layout and library choices, apart from those named above.
- How the shell is tested beyond the checks above.
- The in-app dialog design, following the existing styles.
