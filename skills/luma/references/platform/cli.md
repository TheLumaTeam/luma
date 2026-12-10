# The CLI client

The `luma` command users type is the Ink/React terminal client in `ui/`, not the
Rust binary. It drives the core over the stdio JSONL protocol
(`src/protocol.rs` / `shared/protocol.ts`).

## Layout

- `ui/src/cli.tsx` — argument parsing (`commander`) and command dispatch; starts
  the interactive app or runs one-shot subcommands.
- `ui/src/App.tsx`, `ui/src/TeammatesManager.tsx` — main interactive UI and the
  Teammates panel.
- `ui/src/client.ts` — the client that speaks the protocol to the core.
- `ui/src/server.ts` — starts/stops the `desktop-server` process.
- `ui/src/session.ts`, `ui/src/state.ts`, `ui/src/transcript.ts` — session/state.
- `ui/src/protocol.ts` — the CLI's copy of the client protocol (this re-exports
  types from `shared/protocol.ts`).
- `ui/src/approval.ts`, `ui/src/notifications.ts`, `ui/src/eventSources.ts`,
  `ui/src/update.ts` — approvals, notifications, event sources, self-update.
- `ui/CLAUDE.md` — the CLI-specific conventions. Follow Bun conventions here:
  `bun`, not node/npm/vite.

## The protocol contract

The wire format lives in both `src/protocol.rs` (Rust) and `shared/protocol.ts`
(TypeScript), which are hand-maintained copies. When you change a message or
event type, update both and bump `PROTOCOL_VERSION` (currently 4) for breaking
changes. Clients refuse a mismatched core version.

Additive, non-breaking features are discovered via `runtime_capabilities` rather
than a version bump.

## Behavior notes

- The CLI is one of several clients sharing the same `desktop-server` core entry
  point, along with Desktop and the dashboard.
- Local slash commands (`/restore`, `/clear`, `/history ...`) are resolved in the
  core session and never reach the agent model.
- When working on the CLI, keep it in sync with the Desktop client: shared types
  come from `shared/`, and both must accept the same protocol version.