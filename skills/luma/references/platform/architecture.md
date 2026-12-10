# Luma architecture

Luma is a coding agent plus a persistent "Teammates" runtime. Everything agents
actually do lives in a single Rust binary, the **core** (`luma-core`, crate
`luma-core`). Every user interface is a separate client that drives the core
over a newline-delimited JSON protocol on stdio.

## The binary is the system

The core dispatches on its first argument (`src/main.rs`):

- `desktop-server` — the stdio JSONL server every client uses (`src/desktop.rs`).
  It ensures the gateway is running, then loops over client messages.
- `gateway [status|start|stop|restart]` — the durable supervisor
  (`src/gateway.rs`) that runs queued and scheduled Teammate tasks independent
  of any UI. Local IPC only (Unix socket, or `127.0.0.1:39271` on Windows).
- `task-worker <task-id>` — one worker process per Teammate task
  (`src/worker.rs`).
- `plugins ...` / `mcp ...` — management subcommands (`src/integration_cli.rs`).
- no args — legacy Ratatui TUI (requires the `tui` feature).

## State

Persistent state lives under `dirs::config_dir()/luma`:
`config.toml`, `runtime.sqlite3`, `gateway.sock`, `luma.log`, `chats/`,
`skills/`. The Desktop app uses the same path via
`app.getPath("appData")/luma`.

## Core layers

- **Agent loop** (`src/agent.rs`, `src/react.rs`) — ReAct. One configured model
  picks an action, observes the tool result, repeats until a final answer. Plans
  are structured, persisted, and gated by approval. Tools live in `src/tools/`
  behind a registry (`src/tools/mod.rs`). `context.rs` holds history and workspace
  observations.
- **Session** (`src/session.rs`) — owns conversation state. Local slash commands
  (`/restore`, `/clear`, `/history ...`) resolve here and never reach the agent.
  Commands are registered in `src/commands.rs`.
- **Models** (`src/model/`, `src/provider.rs`) — OpenAI-compatible, Anthropic and
  Gemini behind one `DynamicModel`, discovered at runtime.
- **Runtime** (`src/runtime.rs`) — the persistent store (SQLite via `rusqlite`)
  for agents (Teammates), tasks, approvals, memory, schedules, event triggers, and
  the append-only `events` table. Teammate tool actions are journaled before and
  after execution.
- **Extensibility** — `src/mcp/` (MCP client/manager), `src/plugins/` (native
  plugins from `plugin.toml`), `src/tools/skills.rs` plus top-level `skills/`
  (Agent Skills).

## The protocol is the contract

`src/protocol.rs` (Rust) and `shared/protocol.ts` (TypeScript) are two
hand-maintained copies of the same wire format: `ClientMessage`/`ServerEvent` as
`{type, data}`, with a `request_id` on every request/response pair. **Change both
together** and bump `PROTOCOL_VERSION` for breaking changes. Clients refuse a
mismatched core.

For focused references on each layer, read `core.md`, `cli.md`, and `desktop.md`
in this directory.