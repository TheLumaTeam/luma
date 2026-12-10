---
name: luma
description: Operate and manage the Luma runtime (Teammates, tasks, memory, workflows, models) and understand, maintain, extend, and debug the Luma codebase.
---

# Luma first-party skill

This is Luma's built-in skill for both operating the Luma application and working on
the Luma codebase. Load it whenever a task is about managing Luma itself (its
Teammates, tasks, schedules, memory, models, or runtime) or about developing,
extending, debugging, or contributing to Luma's source.

## Know your environment first

Luma behaves differently depending on where an agent runs. Determine which
interfaces are actually available before acting, and never assume a capability
exists.

- **Agent running inside Luma (Teammate or Code):** you have tools like
  `list_teammates`, `delegate_task`, `list_routines`, `schedule_task`, and
  `recall_memory`. Prefer these native interfaces over shell commands that
  peek at Luma's files and runtime.
- **Agent developing the Luma repository:** you are editing the Rust core and
  the UI clients. Read `references/development/` for architecture, conventions,
  testing, and extension guidance before changing code.
- **Agent talking to a remote Luma or through the CLI / Desktop client:** the
  runtime services another process; you may only have the client protocol or
  CLI surface. Inspect what is present instead of assuming tool access.

To decide which guidance to pull, use `list_skills` and `load_skill` normally.
This skill's reference documents live next to this `SKILL.md` in
`references/`; read the relevant one by relative path rather than loading all
of them into every context.

## Operating Luma

When the task is operational, read the matching reference below and follow it:

- `references/platform/architecture.md` — the overall system and its layers.
- `references/operations/teammates.md` — discover, create, and delegate to Teammates.
- `references/operations/tasks.md` — run, track, schedule, and cancel work; inspect history.
- `references/operations/workflows.md` — routines, workflows, and reusable procedures.
- `references/operations/memory.md` — read and write persistent core and episodic memory.
- `references/operations/models.md` — model and provider configuration.
- `references/operations/troubleshooting.md` — diagnose runtime failures.
- `references/operations/tools.md` — available tools and Luma-scoped permissions.

## Developing Luma

When the task is on the codebase, read the matching reference below:

- `references/development/codebase.md` — repository layout and navigation.
- `references/development/conventions.md` — coding, naming, and compatibility rules.
- `references/development/testing.md` — how to write and run tests and CI.
- `references/development/extensions.md` — add capabilities without breaking Luma.
- `references/platform/core.md` — the Rust core internals.
- `references/platform/cli.md` — the terminal client.
- `references/platform/desktop.md` — the Desktop application.

## Resolution and limits

- Reference paths are relative to this skill's directory. If a reference file is
  missing from disk (for example in an embedded-only build), do not fabricate its
  contents; note the limitation and rely on the codebase and `list_skills` /
  `load_skill` instead.
- Only document and rely on capabilities you can verify exist in Luma. When in
  doubt, inspect the source at the locations these references point to before
  making claims.