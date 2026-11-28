# Teammates

Teammates are persistent personal agents backed by the Luma Core runtime. Their
identity, permissions, memory, task history, schedules, and event triggers are
stored in the shared SQLite runtime database. The gateway supervises queued
work independently of the Desktop and Dashboard clients.

## Teams and specializations

Teammates can have a specialization such as Architect, Graphics Engineer,
Reviewer, Tester, Researcher, or Security. The runtime adds that role to the
Teammate's task context while preserving its configured system instructions
and permission profile. Desktop offers role presets for common software,
quality, research, operations, and writing responsibilities; each preset can
be edited as free-form specialization text. Provider/model overrides, skills,
workspace grants, network access, and the explicit tool allowlist remain
independently configurable.

Persistent Teams group Teammates around a shared purpose. A Teammate can use
`create_team`, `add_team_member`, and `list_teams` to create a group, assign
named roles, and inspect its roster. Membership and role changes are stored in
SQLite and survive restarts.

## Conversations and tasks

Every Teammate has one ongoing main conversation, with the stable ID
`conversation_main_<agent id>`. Desktop opens it by default, and follow-ups
there keep their context. A separate topic can run as a side thread, which has
its own conversation ID and does not carry into the main one. `/history` shows
all of a Teammate's work. Upgrading adopts each Teammate's most recent direct
conversation as its main one. Scheduled and trigger runs happen in the main
conversation too. The Dashboard and terminal client don't open the main
conversation yet.

Each user message remains a separately cancellable, retryable execution task,
while the conversation ID controls which earlier turns are loaded into the
model context. The newest 20 turns (up to 32,000 characters) are replayed word
for word. Older turns are folded into a rolling summary, updated in batches and
stored as a `conversation.summarized` event. Conversation IDs are scoped to
their owning Teammate and cannot be reused by another agent.

Each run also tells the Teammate its name and role, your local time, its
coworkers, its other open work and a short messaging style. Your custom
instructions override that style.

## Working with a busy Teammate

A message sent while a Teammate works joins that run: the agent reads it before
its next step, and revises a reply it was about to send. A message that arrives
too late is queued as the next one in the same conversation. Stop is a separate
button. Delegated work can't be messaged directly.

The Teammates list shows what each one is doing, whether it needs you, its last
reply and an unread marker. Clients can send `runtime_subscribe` to receive
`runtime_update` events as they are recorded.

## Messages, routines and check-ins

A background run (from a schedule or event trigger) that has nothing to report
replies `NOTHING_TO_REPORT`. It is hidden from the chat, sends no notification
and is left out of later history. Background runs can't be messaged mid-run.

`message_user` lets a Teammate post into its main chat during a run, without an
approval, at most three times per run. Images and rich blocks in these messages
are disabled, and later runs see them as quoted data.

Desktop notifies you about replies, questions, approvals, these messages and
failed routines while the app is open but not focused. You can mute a Teammate
or set quiet hours. Nothing is shown while the app is closed.

Ask in chat for a reminder or recurring work and the Teammate uses
`schedule_task`: times of day with optional weekdays in your local time, an
interval of at least 15 minutes, or a one-time date. Creating or cancelling a
schedule needs your approval. Delegated runs can't schedule work.

One lead Teammate can check in on weekdays at 09:00 and 14:00 (off by default;
each check-in uses your model). It stays silent unless something needs you.

## Rich responses

Teammate replies support Markdown plus optional structured visual blocks. A
Teammate can place one JSON object inside a fenced code block tagged `luma`:

```luma
{"type":"stat","label":"Tasks completed","value":12,"detail":"This week"}
```

Supported block types are `image`, `gallery`, `table`, `stat`, `chart`,
`callout`, `link`, `action`, `choices`, and `form`. Image and link URLs must use
HTTP or HTTPS; unsupported or malformed blocks fall back to a readable JSON
code block. Galleries, table rows, chart series, form fields, and choices are
bounded to keep responses compact. Interactive actions submit a follow-up
message to the same Teammate conversation; they do not execute tools directly
or bypass normal permissions and approvals. Forms support text, textarea, and
select fields, with `{field_name}` placeholders in their prompt template.
Ordinary Markdown and existing conversation history continue to render as
before. Rich blocks cannot execute HTML, scripts, or arbitrary code.

## Long-term memory

Teammates can save durable facts with `save_memory` and retrieve them with
`recall_memory`. Every task starts with a core set: the notes you wrote plus
whatever the Teammate saved with `core: true` (up to 30 entries and 6,000
characters, newest first). Recall ranks matching terms and phrase coverage rather than
requiring an exact contiguous substring. At task start, Luma injects only the
most relevant saved memories instead of every saved note. Exact facts with
different punctuation or word order are deduplicated. Agent memory stays
private; Global and shared-user memory are included only when the Teammate opts
into Global context. Secrets, credentials, temporary task state, and sensitive
personal information should not be saved.

## Proactive work

Teammates support two forms of proactive execution:

- **Schedules** run a prompt once or on a recurring interval.
- **Event triggers** queue a prompt when a supported runtime event occurs.

Event triggers can currently listen for:

- `task.completed`
- `task.failed`
- `approval.requested`
- `memory.created`

Each trigger has a minimum cooldown of one minute and a maximum of 24 hours.
The gateway records each trigger/event delivery transactionally, so a restart
does not duplicate an already queued run. Events that predate trigger creation
are ignored. A task started by an event trigger is marked with its origin; its
own events cannot recursively activate event triggers. Teammate-created memory
events are also excluded from trigger dispatch to avoid save-memory loops.

Triggers are managed in Teammate Settings → Schedules. Paused or stopped
Teammates do not receive new trigger work. Trigger prompts are background
instructions, not approvals: tool permissions, workspace grants, network
policy, and approval requirements continue to apply normally.

`create_monitor` creates a recurring schedule for repository health, CI,
dependency, or security checks. These monitors run as ordinary Teammate tasks
and inherit the Teammate's workspace grants, network policy, and approval
requirements. Dependency updates and repository mutations are recommendations
that still require the normal approval flow.

## Routines and workflow learning

Teammates can discover installed routines with `list_routines` and load their
instructions with `load_routine`. A routine is a reusable Markdown procedure
installed under `.luma/routines/<name>/ROUTINE.md` (workspace-local) or
`~/.config/luma/routines/<name>/ROUTINE.md` (user-wide). When asked to preserve a
successful workflow, a Teammate can call `learn_workflow` with a name, title,
description, and clear step-by-step instructions. Luma adds a redacted summary
of the current task's recorded tool actions as supporting reference and writes
the result to `.luma/routine-drafts/<name>/ROUTINE.md`.

Learned routines are drafts, not executable scripts. Review the procedure,
remove any task-specific assumptions, and move the directory into
`.luma/routines/` to install it. A Teammate can then load and follow it. Existing
schedules and event triggers can automate routine-based work by using the
routine name and its intended outcome in their prompt. Tool permissions,
workspace grants, and approvals are re-evaluated on every run; a learned routine
never stores or grants credentials or permissions.

## Delegation and handoffs

Teammates can discover peers with `list_teammates`, queue independent work with
`delegate_task`, list work delegated anywhere in the conversation with
`list_delegated_tasks`, and inspect a child result with `get_delegated_task`. Delegation
creates a durable child task assigned to the target Teammate; the parent keeps
running and can continue its own work while the gateway later executes the
child. Child tasks inherit the parent's conversation ID while retaining their
own Teammate owner and task history. The parent conversation shows each direct
handoff with its target and status; selecting one opens the target Teammate's
child task. The returned child task ID is the handle used to retrieve its status,
error, and recorded response. Child tasks appear in the target Teammate's
history with a delegated marker. The gateway runs independent workspaces
concurrently, up to eight workers globally and the configured per-Teammate
limit (1–8). Teammates that share a workspace read, research and chat in
parallel. A run takes the workspace lease before its first tool that may change
files (including shell commands, MCP and plugin tools that aren't read-only),
and keeps it until the run ends. A run that has to wait says so. If another run
held the lease after this one started, the waiting tool call is refused once so
the Teammate re-reads files before acting. `delegate_task` accepts an optional `workspace`
path for an explicitly granted alternate checkout, allowing parallel work on
separate checkouts of the same project. Both Teammates must have the path in
their workspace grants.

When a parent finishes before its children, Luma waits for every direct child
to reach a terminal state and then queues one continuation in the original
conversation. The continuation includes each child's response or failure so
the parent can review and integrate the results. A durable unique marker keeps
restarts and simultaneous child completions from creating duplicate
continuations.

Use `add_task_dependency` to make one queued delegated task wait for another.
Dependencies are cycle-checked; a task runs only after every prerequisite
completes successfully, and it fails with an explanation if a prerequisite
fails or is cancelled.

Delegation is bounded to depth 3, three direct children per task, and eight
descendants per root task. Only Teammates can delegate to other Teammates;
paused/stopped targets, self-delegation, cross-agent conversation IDs, and
workspace access outside either agent's grants are rejected. A child's
permission ceiling is the intersection of the parent's effective permissions
and the target Teammate's own profile: denials are combined, approval
requirements become stricter, and network access is never widened. The normal
tool approval flow applies to `delegate_task` unless the parent has explicitly
allowed it. Delegation queues work asynchronously rather than blocking the
supervisor, avoiding parent/child deadlocks.

## Restart recovery and observability

On restart, queued work remains queued and active or waiting tasks are marked
`interrupted`. Luma expires their pending approvals and resumes a completed
parent's continuation when all descendants have become terminal. It does not
automatically replay an interrupted request. Every Teammate tool invocation is
recorded in the SQLite `task_actions` journal with its task attempt, sequence,
tool, bounded input/output, status, and timestamps. A tool action still running
when its worker exits is marked `uncertain`, because its external side effect
may already have happened. Before retrying any task with recorded actions, the
user must inspect the journal and explicitly acknowledge reconciliation. Luma
then injects the action history and acknowledgement into the retry context;
the agent is instructed to inspect current state and avoid repeating completed
actions. This is guarded recovery with human reconciliation, not an automatic
exactly-once guarantee. Tasks without recorded actions can be retried directly.

Proposed plans are stored separately from the task's interactive question
checkpoint. `task.plan_generated` and `task.plan_approved` events preserve the
plan and its approval state across client restarts, and the Desktop and
Dashboard conversation timelines display both.

The read-only `execution_metrics` tool reports persisted token usage, estimated
cost, tool durations/failures, and task lifecycle/execution durations. It reads
up to the latest 1,000 events per Teammate and up to 100 task records per call.
Cost is an estimate using Luma's default token rates, not authoritative billing
data for a provider or custom endpoint.

The read-only `evaluate_agent` tool builds an operational scorecard from
persisted task outcomes and tool events. It reports completion and tool success
rates, failed/interrupted tasks, token usage, sample size, and a reliability
score, with per-agent provider/model comparisons when evaluating more than one
Teammate. The score does not measure answer correctness or code quality; small
samples are marked as developing or insufficient data. Desktop's Teammate
Insights tab shows the same operational measures for the selected agent.

The Desktop and Dashboard global Teammate Inboxes collect pending approvals,
questions, failed and interrupted tasks, and recent completions across all
Teammates. Interrupted tasks can be inspected there, reconciled against the
action journal, and then retried.

## Usage and budgets

Luma records every model call a Teammate task makes, including summaries,
safety checks, retries and chat titles. In Desktop, the **Insights** panel
shows today's and all-time totals, and the **Work** list shows what each task
used. Costs come from your own [model prices](configuration.md#model-prices)
and are estimates. A call without a price has an unknown cost, and a call whose
provider sent no token counts is flagged. Records from before this feature keep
their token counts but not a cost. Records stay after you delete a task, and
are removed when you delete the Teammate. Code chats outside Teammate tasks are
not recorded.

Under a Teammate's **Model** settings you can limit dollars or tokens, per day
or per task. A day starts at local midnight. Limits are off by default.

- Queued work over a limit stays queued. It starts when the new day begins or
  you raise the limit.
- A running task is checked before each model call. When a limit is reached it
  pauses between steps. Use **Resume** after raising the limit, or cancel it.
- A resumed task starts a new run. It is given the journal of the latest 24
  tool actions and told not to repeat finished ones, but it makes new model
  calls to pick up where it stopped.
- If a tool action's outcome is unknown, review the recovery journal before
  resuming.

A limit is not a hard cap. A call's size is known only after it returns, so the
call that reaches a limit can go past it. Tasks running at the same time can
each add one more step. A task limit covers that task only, not work it
delegates, which counts against the other Teammate's limits. A provider that
sends no token counts cannot be limited, and a dollar limit cannot count a model
without a price. In both cases the run shows a warning and continues. Use your
provider's own spending controls if you need a strict cap.
