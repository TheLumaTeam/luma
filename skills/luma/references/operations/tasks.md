# Tasks, schedules, and execution history

An agent running inside Luma runs work through the tools below. Verify the
current tool set in `src/tools/delegation.rs` and `src/tools/scheduling.rs`
before relying on a specific name.

## Run and track work

- `delegate_task` — run an independent (sub)task, optionally against a separate
  workspace, while retaining context from the caller.
- `get_delegated_task`, `list_delegated_tasks` — inspect tasks you have delegated
  or that depend on you.

## Schedule and cancel recurring or one-off work

- `schedule_task` — queue work to run once, on an interval, or on a cron-style
  schedule. Tell the user when the first run will happen; never claim it is
  scheduled otherwise.
- `list_scheduled_tasks` — list scheduled work.
- `cancel_scheduled_task` — cancel a previously scheduled task.
- Monitors (`create_monitor`, `list_monitors`, `stop_monitor`) observe runtime or
  repository-health conditions; see `src/tools/scheduling.rs`.

## Understand how execution works

- Teammate task tool actions are journaled before and after execution so a crash
  leaves them "uncertain" until the user reconciles.
- The durable gateway (`gateway`) runs queued and scheduled tasks independent of
  any UI.
- Concurrency is capped by per-Teammate limits and exclusive workspace leases.
- The append-only `events` table records runtime history; other task, action,
  and approval records live in the SQLite runtime store (`src/runtime.rs`).

## Inspecting history

Prefer the native tool interfaces for task and schedule state over reading the
SQLite store directly. If you genuinely need to inspect recorded events or
approvals, understand that they are append-only and stored under
`dirs::config_dir()/luma`; treat any direct file access as an operational
last resort, not the default.