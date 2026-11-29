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
| Title bar and background material | Not checked | Not checked | Not checked |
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

## Observed, for the optimization project

While streaming, the 95th percentile frame gap was 26 ms, with 2 gaps over
50 ms (longest 295 ms). One run, in a debug build.
