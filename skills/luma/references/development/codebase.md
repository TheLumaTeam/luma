# Navigating the Luma repository

This is the first reference to read when developing Luma. It tells you where
things live. Always inspect the actual source before making assumptions; code
and the CLAUDE.md can drift.

## Top-level layout

| Directory | What it is | Toolchain |
|---|---|---|
| `src/` | Core: agent loop, tools, sessions, runtime/gateway, protocol server | Cargo |
| `ui/` | `luma` terminal client (Ink/React) | **Bun** |
| `desktop/` | Desktop app | **npm** |
| `dashboard/` | Browser UI (Vite + React), embedded into the core binary | **npm** |
| `shared/` | `protocol.ts`, `attachments.ts`, `mascot.ts` | n/a |
| `scripts/`, `wix/` | Installers and release bundling | bash/PowerShell/Python |
| `skills/` | Bundled first-party Agent Skills | n/a |
| `docs/` | User-facing docs; `docs/architecture.md`, `docs/teammates.md` | n/a |

`GALAXY.md` is Luma's own generated workspace memory, not hand-written docs.

## Where the code lives by concern

- **Agent loop:** `src/agent.rs`, `src/react.rs`, `src/context.rs`.
- **Sessions:** `src/session.rs`, `src/commands.rs`.
- **Tools:** `src/tools/` (register in `src/tools/mod.rs`).
- **Runtime/state:** `src/runtime.rs`, `src/worker.rs`, `src/gateway.rs`,
  `src/lease.rs`.
- **Models:** `src/model/`, `src/provider.rs`.
- **Protocol:** `src/protocol.rs` (Rust) and `shared/protocol.ts` (TypeScript).
- **Extensibility:** `src/mcp/`, `src/plugins/`, `src/tools/skills.rs`,
  `skills/`.
- **Desktop:** `desktop/src/` (renderer) and `desktop/src-tauri/` (Rust shell).
- **CLI:** `ui/`.
- **Dashboard:** `dashboard/` (built by `build.rs` and embedded via
  `include_bytes!` in `src/dashboard.rs`).

Read `platform/architecture.md`, `platform/core.md`, `platform/cli.md`, and
`platform/desktop.md` for focused deep-dives, then open the relevant source
files.