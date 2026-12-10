# The Desktop application

`desktop/` contains Luma's Desktop (Electron) application. It bundles the Rust
core (`luma-core`) and drives it over the same stdio JSONL protocol as the CLI
and dashboard.

> Note: the Desktop layer is being migrated from Electron to a Rust/Tauri shell
> under `desktop/src-tauri/`. Electron-main code is in `desktop/src/bridge/`
> and the renderer in `desktop/src/`. Always inspect the current source before
> editing; the split between the Electron `bridge/` layer and the Tauri
> `src-tauri/` shell may shift.

## Layout

- `desktop/package.json` — Electron app metadata; built with Electron Forge +
  Vite. `desktop/src/main.ts` and `desktop/src/bridge/entry.ts` are main-process
  entry points that spawn `luma-core desktop-server`, correlate requests by
  `request_id`, and expose IPC through a bridge that only trusts the app's own
  frame.
- `desktop/src/preload.ts` — a `contextIsolation`/`sandbox` bridge exposing the
  typed client API; re-parses events with `parseServerEvent`.
- `desktop/src/renderer.d.ts` — types `window.luma`. The renderer is React
  (`desktop/src/App.tsx` plus `components/`, `stores/`, `renderer/hooks/`).
- `desktop/src/bridge/protocol.ts` — the Desktop copy/import of the protocol.
- `desktop/src-tauri/` — the in-progress Rust/Tauri shell
  (`src/tauri.conf.json` in `desktop/src-tauri/` bundles `../../skills` as a
  resource, and `src/` holds Tauri commands for windows, workspace access,
  terminal, and notifier).

## Styling

The renderer layers plain CSS (loaded in order, later wins) on `--luma-*` tokens,
with Tailwind utility classes in TSX. Accent colors are set per workspace
(`data-workspace` / `data-workspace-mode`) and only for the Luma theme family.

## Keeping Desktop and CLI in sync

Shared wire types come from `shared/` (e.g. `shared/protocol.ts`), imported by
both the CLI and Desktop. They must accept the same `PROTOCOL_VERSION`. When
adding a capability, update the Rust protocol, `shared/protocol.ts`, and the
relevant client(s) together. Follow npm (not Bun) conventions inside `desktop/`.