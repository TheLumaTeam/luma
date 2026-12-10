# Managing Teammates

Teammates are persistent agents managed by the Luma runtime. An agent inside
Luma manages them through the tools below. Only document and rely on tools you
can verify exist — inspect `src/tools/delegation.rs` for the current set and
definitions.

## Discover and inspect

- `list_teammates` — list the persistent agents available to you.
- `list_teams` — list persistent teams/groups.
- `get_delegated_task`, `list_delegated_tasks` — inspect delegated work.

## Create and group

- `create_team` — create a persistent group of Teammates for a shared purpose.
- `add_team_member` — add a Teammate to a team.
- `set_my_role` — set your role within a team.

## Delegate and collaborate

- `delegate_task` — hand an independent subtask to a Teammate. Give clear
  context and deliverables; never delegate secrets or work requiring permissions
  the Teammate does not have.
- `message_teammate` — send a Teammate information that does not need a full task.
- `message_user` — notify the user of something before you finish, or when your
  reply would not reach them (such as in delegated work). Never send the same
  thing twice.
- `add_task_dependency` — declare that one task must wait for another.

## Concurrency and isolation

Independent workspaces can execute in parallel, but only one task at a time can
change files in a given workspace (exclusive leases, `src/lease.rs`). When all
child tasks finish, Luma queues a continuation with their results. Review those
results before claiming delegated work is complete.

## Guidance

Native interfaces (these tools) are preferred over shell commands that poke at
Luma's runtime files or SQLite store directly. Keep delegation asynchronous and
review results rather than trusting them unseen.