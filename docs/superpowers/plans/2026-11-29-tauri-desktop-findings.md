# Tauri risk checks

Task 2 of `2026-11-29-tauri-desktop.md`. **Incomplete.**

## Method

Debug build of the Tauri shell on macOS 27.2 (Apple silicon), with the full
interface and a temporary, uncommitted fake backend. Window screenshots.

| Risk | macOS | Linux | Windows |
|---|---|---|---|
| Editor | Pass | Not checked | Not checked |
| Terminal and streamed Markdown | Pass | Not checked | Not checked |
| `confirm`, `alert`, `prompt` | **Fail**, workaround known | Not checked | Not checked |
| Notification clicks | Not checked | Not checked | Not checked |
| Title bar | Pass | Decided, not checked | Decided, not checked |
| Background material | Not checked | Not checked | Not checked |
| Reading Electron's settings | Not checked | Not checked | Not checked |

## Editor

A 4,500-line TypeScript file drew and coloured correctly before typing.
Scrolling and resizing by hand were not checked. The "blank lines" seen in
earlier tests were horizontal scrolling: after 300 characters on one line, the
view follows the cursor and the shorter lines are off the left edge.

## Dialogs

All three returned at once and showed nothing: `confirm` gave `false`, `alert`
gave `undefined`, and `prompt` gave `null`. Task 9 is required on macOS, so it
is required.

## Title bar

Decided by the owner on 2026-12-07: a custom title bar everywhere, with the
native traffic lights on macOS and buttons drawn by Luma on Windows and Linux.
Tauri 2 has no equivalent of Electron's `titleBarOverlay`, so the real Windows
caption buttons cannot sit over the page.

- **macOS:** `TitleBarStyle::Overlay`, hidden title. Electron's (18, 16)
  centres the lights 23pt down, above the floating sidebar's top row (its
  toggle is centred 33.5pt down, below the sidebar's 8pt inset). Tauri centres
  them on that row instead. Tao's `traffic_light_position` y is the title bar's
  height less a button's, and the 14pt buttons keep 9pt from its bottom, so
  `(18, 35.75)` puts their centre at 33.5pt, measured from a window screenshot.
  With the sidebar collapsed, the reopen button moves down to match (Tauri
  only). `macOSPrivateApi` is not needed for this; vibrancy is still unchecked.
- **Windows and Linux:** `decorations(false)`; `src/bridge/windowControls.ts`
  draws minimize, maximize/restore and close (Windows: 46×52 flat, red close;
  Linux: round 24px), hidden in full screen. The inspector header, or the
  conversation or Teammate header when no inspector is open, keeps them clear.
  Checked only by forcing the Windows style on macOS; resizing borders, Snap,
  and the buttons themselves need checking on each system.
- **Dragging:** Tauri ignores `-webkit-app-region`. `src/bridge/windowRegions.ts`
  mirrors those CSS rules; a press starts `startDragging`, a double-click
  toggles maximize.

## Observed, for the optimization project

While streaming, the 95th percentile frame gap was 26 ms, with 2 gaps over
50 ms (longest 295 ms). One run, in a debug build.
