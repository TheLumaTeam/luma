# Persistent memory

Teammates have persistent memory across tasks. The tools live in
`src/tools/memory.rs`.

## Use memory

- `recall_memory` — retrieve what you (or the agent) previously stored. Before
  relying on past preferences, decisions, or project facts not present in the
  current task, recall them rather than guessing.
- `save_memory` — persist a stable preference, an important project decision, a
  reusable lesson, or other information that will materially help future tasks.

## What to save

Save **selectively**. Use `core` for the few things you must always know, such
as the user's name, standing preferences, and standing rules.

Do **not** save: temporary task details, speculative conclusions, secrets,
credentials, or sensitive personal information.

## Keeping memory correct

If a saved fact becomes outdated, `save_memory` the corrected fact and make the
change clear. Never claim to remember something unless it was saved or is present
in the current conversation.

## Where it lives

Memory is persisted in Luma's SQLite runtime store (`src/runtime.rs`), scoped per
agent. Use the dedicated tools rather than editing the store directly.