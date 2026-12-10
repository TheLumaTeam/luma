# The Rust core

`src/` is the entire agent runtime. This reference points at the files an agent
should read before reasoning about how Luma works internally. Always inspect the
source itself; names and behavior evolve.

## Entry points

- `src/main.rs` — mode dispatch, process startup.
- `src/lib.rs` — crate root; re-exports and shared setup.
- `src/desktop.rs` — the `desktop-server` stdio JSONL server that every client
  talks to. See `desktop.md` in this directory and `src/protocol.rs`.
- `src/gateway.rs` — the durable supervisor for queued and scheduled work.

## The agent loop

- `src/agent.rs` — conversation/agent state and orchestration; builds system
  context (see also `src/worker.rs` for context assembly).
- `src/react.rs` — the ReAct decision loop (model chooses action, reads result).
- `src/context.rs` — history and workspace observations.
- `src/session.rs` and `src/commands.rs` — session state and slash commands.

## Tools

- `src/tools/mod.rs` — the one place `default_registry()` and `teammate_registry()`
  register every tool; keep tool registration in sync here.
- `src/tools/skills.rs` — Agent Skills: discovery, loading, built-in embedding,
  name validation.
- `src/tools/delegation.rs` — Teammates and teams: `delegate_task`,
  `create_team`, `add_team_member`, `list_teams`, `list_teammates`,
  `message_teammate`, `add_task_dependency`, `get_delegated_task`,
  `list_delegated_tasks`.
- `src/tools/memory.rs` — `recall_memory`, `save_memory`.
- `src/tools/routines.rs` — `list_routines`, `load_routine`, `learn_workflow`.
- `src/tools/scheduling.rs` — `schedule_task`, `list_scheduled_tasks`,
  `cancel_scheduled_task`, monitors.
- `src/tools/pages.rs`, `src/tools/cache.rs` — Pages and the application cache.
- `src/tools/filesystem/`, `src/tools/shell.rs`, `src/tools/git.rs`,
  `src/tools/web.rs`, `src/tools/browser.rs` — file, process, and network tools.
- `src/tools/profile.rs`, `src/tools/proposals.rs`, `src/tools/notify.rs`,
  `src/tools/titlebar.rs` — profile/scoping, proposals/reviews, notifications,
  titlebar status.

## Runtime and state

- `src/runtime.rs` — the large SQLite-backed store for agents, tasks, approvals,
  memory, schedules, triggers, and the `events` table.
- `src/worker.rs` — one worker process per Teammate task; assembles agent system
  context, loads attached/global skills and memory.
- `src/lease.rs` — workspace concurrency leases.

## Models and integration

- `src/model/` and `src/provider.rs` — `DynamicModel` over OpenAI-compatible,
  Anthropic and Gemini providers, discovered at runtime.
- `src/mcp/` — MCP client and manager.
- `src/plugins/` — native plugins from `plugin.toml`.
- `src/integration_cli.rs` — `plugins` and `mcp` subcommands.

## Reading the code

Start with `src/tools/mod.rs` for the tool inventory, then follow the specific
files above for whatever you are changing. Prefer source inspection over guessing.