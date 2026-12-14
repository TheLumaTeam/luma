# Design: Promote Schedules to a First-Class Panel

**Date:** 2026-12-13
**Status:** Approved for implementation (proceeded without editing scope)

## Intent

Scheduled jobs already work end-to-end in Luma (core tools, background gateway,
runtime storage, dashboard APIs). In the desktop app, however, they are buried
inside each Teammate's **Settings → Automation** section, which only creates
*interval* schedules and shows one teammate at a time. The user wants scheduled
jobs promoted to a **first-class "Schedules"** surface: a dedicated panel that
lists every schedule across all teammates and lets you create, pause/resume,
and delete them — consistently named "Schedules".

## What exists today (so we don't rebuild it)

- **Core (`src/`)** fully supports three schedule kinds in one `schedules` table:
  - interval recurring (`every_seconds`),
  - calendar recurring (`recurrence: { times, days }`),
  - one-shot future run (`run_at`).
  Source: `src/tools/scheduling.rs`, `src/recurrence.rs`, `src/runtime.rs`
  (`create_schedule`, `create_recurring_schedule`, `list_schedules`,
  `delete_schedule`, `set_schedule_enabled`, `enqueue_due_schedule`).
- **Background execution:** the `gateway` (`src/gateway.rs`) runs due schedules
  independently of any UI.
- **Protocol** (`src/protocol.rs` + `shared/protocol.ts`) already has
  `schedules_list`, `schedule_create`, `schedule_delete`, `schedule_set_enabled`.
  **Important:** `schedule_create` currently carries only `run_at` and
  `every_seconds` — **not** `recurrence`. So calendar schedules are today only
  reachable via the `schedule_task` chat tool. This design adds `recurrence` to
  the `ScheduleCreate` client message (additive, see Approach).
- **Desktop plumbing already wired:** IPC handlers (`desktop/src/main.ts`
  `luma:*`), `preload.ts`, `bridge/protocol.ts`, `renderer.d.ts` expose
  `getSchedules`, `createSchedule` (hardcodes `run_at: null`), `deleteSchedule`,
  `setScheduleEnabled`.

### The gaps this design closes

1. No desktop surface lists schedules **across all teammates** at once.
2. The desktop creation UI only supports **interval** schedules; calendar and
   one-shot kinds are unreachable from it (only via chat tools).
3. Naming is inconsistent: the feature is called "Recurring schedule",
   "Automation", "check-in", "/schedule", etc. — not uniformly "Schedules".

## Approach

The user asked for all options at once (do everything, don't ask which option to
trim). Consolidated plan:

- **Placement: a dedicated top-level "Schedules" view** in the desktop app,
  reachable from the primary mode switcher (alongside Code and Teammates).
  This is the genuinely "first-class" interpretation — a real app view, not a
  buried setting. *(Approach B from the discussion. A→modal Settings section and
  C→teammates-level tab were considered but are less "first-class"; the dashboard
  already demonstrates the global list-all pattern we mirror.)*
- **Capability: full.** The panel creates interval, calendar (`at`+`days`), and
  one-shot schedules; lists everything; pause/resume; delete. *(Approach 2A.)*
- **Naming: uniform "Schedules".** Rename the schedule-related wording across the
  desktop app (and where cheap, the docs) to "Schedules". Event *triggers* stay
  under "Automation".

## Wire change: `ScheduleCreate.recurrence` (additive, no version bump)

The protocol `schedule_create` message (both `src/protocol.rs:379` and
`shared/protocol.ts`) gains an optional `recurrence` field:
`{ times: string[]; days: number[] } | null`. The handler in
`src/desktop.rs:837` routes to `create_recurring_schedule` when present,
otherwise keeps calling `create_schedule`. This is **additive** — old cores
ignore the field and old clients don't send it — so it follows the repo
convention for additive features (discovered via capability) and does **not**
bump `PROTOCOL_VERSION`. `create_recurring_schedule` already exposes the same
shape as `ScheduleRecord.recurrence`, so no runtime schema change.

## What changes

### Protocol (`src/protocol.rs` + `shared/protocol.ts`)
- Add optional `recurrence` to `ScheduleCreate`; update mirrors and validation.
  No `PROTOCOL_VERSION` bump (additive).

### Desktop renderer (`desktop/src/`)
- Add a third `AppMode` value (e.g. `"schedules"`) with a switcher button in
  `Sidebar` (`App.tsx` label + `LumaWordmark`/aria handling, which keys off
  `mode === "teammates"` and would need `"schedules"` treated like the
  teammates-family mode).
- Add a `SchedulesPanel` component:
  - loads all schedules via `window.luma.getSchedules()` and all agents via
    `getAgents()`,
  - groups/lists schedules across teammates (agent name, title, prompt,
    `describeSchedule`, next run, enabled state),
  - create form supporting the three kinds (a kind selector + fields: name,
    prompt, owning teammate, and either interval / calendar-at-times+days /
    date-time), reusing the existing `perform`/`busy` pattern,
  - pause/resume and delete per schedule,
  - empty state ("No schedules yet").
- Extend the `createSchedule` bridge signature to accept the extra fields
  (`run_at`/`everySeconds`/`recurrence`).
- Rename copy: `Recurring schedule` → `Schedules`, `/schedule` hint, the
  per-teammate Automation schedule subheading and list to link to the new panel.
- Keep the existing per-Teammate Automation create/list as-is but re-label it
  "Schedules" and have its rows link to the new panel (mirroring how the
  dashboard does per-agent + global). *(Decision: preserve existing behavior;
  the new panel is additive.)*

### Desktop bridge
- `preload.ts`, `renderer.d.ts`, `bridge/protocol.ts`: widen `createSchedule`
  input to optionally carry `everySeconds`, `runAt`, and `recurrence`, forwarding
  to `schedule_create` (which — after the wire change above — accepts all three).

### Rust core
- Add an optional `recurrence` field to the `ScheduleCreate` protocol variant and
  update the `src/desktop.rs:837` handler to route to `create_recurring_schedule`
  when a recurrence is present (else the existing `create_schedule` path).

### Docs
- Update `docs/teammates.md` wording to refer to the new Schedules panel.

## Non-goals / anti-goals
- No runtime storage / gateway / tool model changes.
- No PROTOCOL_VERSION bump (the new `recurrence` field is additive).
- **No editing of an existing schedule** (only create, pause/resume, delete).
  Editing would need a new `schedule_update` wire message — out of scope unless
  requested.
- Event triggers are not renamed; they remain under "Automation".
- No new Ink TUI or dashboard changes in this pass (dashboard already has a
  global Schedules page; Ink stays read-only as today).

## Resolved builder questions (my calls)
- Create-form owning-teammate dropdown lists all non-`agent_global` teammates
  from `getAgents()`; the core refuses unknown agent ids anyway.
- Orphaned schedules (an agent was deleted) render the owner as "Unknown
  teammate" in the list — the core keeps such rows until removed.