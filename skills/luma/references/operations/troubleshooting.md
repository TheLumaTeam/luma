# Diagnosing runtime failures

Use this when an agent or task in Luma is failing, an approval is stuck, a
schedule did not fire, or a Teammate cannot run.

## First, understand the layers

- **Core** — `luma-core` in any of its modes (`src/main.rs`): `desktop-server`,
  `gateway`, `task-worker`. The log is `luma.log` under
  `dirs::config_dir()/luma`.
- **Runtime state** — `runtime.sqlite3` and `config.toml` under
  `dirs::config_dir()/luma`. Recorded task, approval, schedule, and event data
  lives here.
- **Clients** — CLI (`ui/`), Desktop (`desktop/`), dashboard; each talks to the
  core over the stdio JSONL protocol.

## Diagnostic steps

1. **Determine which process** should be doing the work. A scheduled task that
   did not run points at the gateway; a stuck interactive session points at
   `desktop-server`; a specific task that errored points at `task-worker`.
2. **Check the relevant logs.** `luma.log` (config dir) and per-task worker
   output are the first evidence. Read them before changing anything.
3. **Check runtime records.** Tasks, approvals, schedules, and the append-only
   `events` table are in the SQLite runtime store. Prefer understanding the
   recorded state before touching files.
4. **Reproduce and inspect source.** For code defects, follow the systematic
   path: locate the relevant code (`src/runtime.rs`, `src/worker.rs`,
   `src/gateway.rs`, `src/tools/...`), trace the actual execution path, and
   identify the root cause rather than guessing.
5. **Check approval/permission boundaries.** A tool may be failing because the
   permission profile denies a mutating or network action, or because approval
   is pending. Respect those boundaries; do not bypass them.

## Native interfaces first

Prefer the native tools for operational state (tasks, schedules, memory,
teammates) over shell commands that read Luma's SQLite file directly. Use direct
file access as a deliberate, documented last resort.

## Escalation

If a required capability genuinely does not exist, document that limitation
instead of pretending it does. Do not bypass approval or permission checks to
"fix" a blocked task.