# Schedules First-Class Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Promote scheduled jobs to a first-class "Schedules" panel in the desktop app — a top-level view listing every schedule across all teammates, letting the user create interval / calendar / one-shot schedules and pause/resume/delete them.

**Architecture:** The core already stores and runs all three schedule kinds; this work (a) adds an optional `recurrence` field to the `schedule_create` wire message so calendar schedules are reachable from the UI, (b) widens the desktop bridge, (c) adds a `SchedulesPanel` component, and (d) wires it in as a third app mode alongside Code and Teammates.

**Tech Stack:** Rust (core protocol/runtime), TypeScript + React (desktop renderer), Electron IPC bridge.

**Spec:** `docs/superpowers/specs/2026-12-13-schedules-firstclass-design.md`

## Global Constraints

- `schedule_create` gains an **optional** `recurrence` field. Old cores ignore it and old clients don't send it → **no `PROTOCOL_VERSION` bump** (additive feature).
- `Recurrence` shape on the wire: `{ times: string[]; days: number[] }` (times are 24-hour `"HH:MM"`; days Monday=1..Sunday=7, empty days = every day). Mirrors `src/recurrence.rs::Recurrence` and `ScheduleRecord.recurrence` in `shared/protocol.ts`.
- Naming: the schedule feature is called **"Schedules"** everywhere in the UI. Event *triggers* stay under "Automation".
- No editing of an existing schedule (only create, pause/resume, delete).
- `create_schedule` rejects intervals outside 60s..1yr (`runtime.rs:3768`), prompts must be non-empty, and `create_recurring_schedule` normalizes time/days. The panel should not send invalid values.

## Review Focus

- A calendar schedule is created with an invalid time (not `"HH:MM"`) → the core bails; the panel must surface that error to the user, not crash.
- A calendar schedule is created with no times selected → the core bails ("give between 1 and 8 times"); panel must prevent empty-times submission.
- An interval schedule is created with hours outside 1..8760 → blocked by the panel's own bounds check before the call.
- A schedule whose owner agent was deleted renders in the all-teammates list → show "Unknown teammate" instead of a blank name.
- Choosing "interval" then switching the create-form kind discards half-entered fields unintentionally → keep the in-progress fields per-kind or reset explicitly.

---

### Task 1: Core runtime + protocol accept calendar recurrence

**Files:**
- Modify: `src/runtime.rs` (near `create_schedule` at ~3754)
- Modify: `src/protocol.rs:379-386` (`ScheduleCreate` variant)
- Modify: `src/desktop.rs:837-853` (`ScheduleCreate` handler)
- Test: `src/runtime.rs` (inline `#[cfg(test)]` module, near existing schedule tests)

**Interfaces:**
- Produces: `RuntimeStore::create_schedule_with(&str agent_id, &str title, &str prompt, Option<i64> run_at, Option<u64> every_seconds, Option<Recurrence>) -> Result<ScheduleRecord>` — routes to `create_recurring_schedule` when `recurrence` is `Some`, else to `create_schedule`. Reuses existing methods.
- Produces: protocol `ScheduleCreate` now has `recurrence: Option<Recurrence>`.

- [ ] **Step 1: Add `runtime` re-export check** — confirm `crate::runtime` doesn't already re-export `Recurrence`; if not, the `create_schedule_with` signature will import `crate::recurrence::Recurrence`.

- [ ] **Step 2: Write the failing test** in `src/runtime.rs` (in-memory store):

```rust
#[test]
fn create_schedule_with_routes_recurrence_to_calendar() {
    let store = RuntimeStore::open_in_memory_for_tests();
    let agent = store
        .create_agent("Ada", None, AgentKind::Teammates, Default::default())
        .unwrap();
    // Calendar path.
    let calendar = store
        .create_schedule_with(
            &agent.id,
            "Brief",
            "Priorities",
            None,
            None,
            Some(Recurrence { times: vec!["08:00".into()], days: vec![1, 2, 3, 4, 5] }),
        )
        .unwrap();
    assert!(calendar.recurrence.is_some());
    // Interval path still works and rejects invalid intervals.
    let interval = store
        .create_schedule_with(&agent.id, "Every", "P", None, Some(3600), None)
        .unwrap();
    assert!(interval.every_seconds == Some(3600));
    assert!(
        store
            .create_schedule_with(&agent.id, "Bad", "P", None, Some(30), None)
            .is_err()
    );
    // Nothing given at all is rejected.
    assert!(
        store
            .create_schedule_with(&agent.id, "Bad", "P", None, None, None)
            .is_err()
    );
}
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cargo test --locked create_schedule_with_routes_recurrence_to_calendar`
Expected: FAIL with "function not defined" (or unresolved `Recurrence`).

- [ ] **Step 4: Implement `create_schedule_with` in `src/runtime.rs`**

```rust
pub fn create_schedule_with(
    &self,
    agent_id: &str,
    title: &str,
    prompt: &str,
    run_at: Option<i64>,
    every_seconds: Option<u64>,
    recurrence: Option<Recurrence>,
) -> Result<ScheduleRecord> {
    match recurrence {
        Some(recurrence) => self.create_recurring_schedule(agent_id, title, prompt, recurrence),
        None => self.create_schedule(agent_id, title, prompt, run_at, every_seconds),
    }
}
```

- [ ] **Step 5: Add `recurrence` to `ScheduleCreate` in `src/protocol.rs`**

```rust
ScheduleCreate {
    request_id: String,
    agent_id: String,
    title: String,
    prompt: String,
    run_at: Option<i64>,
    every_seconds: Option<u64>,
    recurrence: Option<Recurrence>,
},
```

Add `use crate::recurrence::Recurrence;` to the top of `protocol.rs` (or extend existing `use crate::{...}` block).

- [ ] **Step 6: Route in `src/desktop.rs` handler (`ScheduleCreate` arm at ~837)**

Change the body to call `self.runtime.create_schedule_with(&agent_id, &title, &prompt, run_at, every_seconds, recurrence)`.

- [ ] **Step 7: Run the runtime test and the broader core suite**

Run: `cargo test --locked --all-features`
Expected: all pass (the `{ .. }` match sites in `protocol.rs`/`desktop.rs` are unaffected by the new field).

- [ ] **Step 8: Commit**

```bash
git add src/runtime.rs src/protocol.rs src/desktop.rs
git commit -m "feat(core): accept calendar recurrence when creating schedules"
```

---

### Task 2: Shared protocol accepts calendar recurrence

**Files:**
- Modify: `shared/protocol.ts:690` (`schedule_create` client-message type)

**Interfaces:**
- Consumes: `Recurrence` wire shape `{ times: string[]; days: number[] }`.
- Produces: `schedule_create.data` now includes optional `recurrence: { times: string[]; days: number[] } | null`.

- [ ] **Step 1: Update the `schedule_create` message type**

Change line 690's `schedule_create` data to add `recurrence: { times: string[]; days: number[] } | null` after `every_seconds`. (This client message is not schema-validated further in `shared/protocol.ts`; the server routes it.)

- [ ] **Step 2: Verify the shared protocol typechecks across its consumers**

Run: `cd desktop && npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add shared/protocol.ts
git commit -m "feat(protocol): schedule_create carries optional recurrence"
```

---

### Task 3: Desktop bridge widens `createSchedule`

**Files:**
- Modify: `desktop/src/renderer.d.ts:94`
- Modify: `desktop/src/main.ts:1600-1606` (IPC handler)
- Modify: `desktop/src/preload.ts:111`
- Modify: `desktop/src/bridge/protocol.ts:168`

**Interfaces:**
- Consumes: `schedule_create` now accepts `recurrence`.
- Produces: `window.luma.createSchedule(input: { agentId: string; title: string; prompt: string; runAt?: number | null; everySeconds?: number | null; recurrence?: { times: string[]; days: number[] } | null })` → `Promise<ScheduleRecord>`.

- [ ] **Step 1: Widen the `createSchedule` type in `renderer.d.ts:94`**

Change the input type so `runAt` and `everySeconds` are optional, and add optional `recurrence: { times: string[]; days: number[] } | null`.

- [ ] **Step 2: Update `main.ts` IPC handler**

```ts
handleIpc("luma:create-schedule", async (_event, input: { agentId: string; title: string; prompt: string; runAt?: number | null; everySeconds?: number | null; recurrence?: { times: string[]; days: number[] } | null }) => {
  const response = await requestLuma("schedule_saved", (request_id) => ({ type: "schedule_create", data: {
    request_id, agent_id: input.agentId, title: input.title, prompt: input.prompt, run_at: input.runAt ?? null, every_seconds: input.everySeconds ?? null, recurrence: input.recurrence ?? null,
  } }));
  if (response.type !== "schedule_saved") throw new Error("Unexpected response to schedule_create.");
  return response.data.schedule;
});
```

- [ ] **Step 3: Update `preload.ts:111`** — pass the widened input through unchanged.

- [ ] **Step 4: Update `bridge/protocol.ts:168`**

```ts
createSchedule: async (input: any) => (await ask("schedule_saved", { type: "schedule_create", data: { request_id, agent_id: input.agentId, title: input.title, prompt: input.prompt, run_at: input.runAt ?? null, every_seconds: input.everySeconds ?? null, recurrence: input.recurrence ?? null } })).schedule,
```

- [ ] **Step 5: Verify both compile paths typecheck**

Run: `cd desktop && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add desktop/src/renderer.d.ts desktop/src/main.ts desktop/src/preload.ts desktop/src/bridge/protocol.ts
git commit -m "feat(desktop): bridge createSchedule accepts runAt and recurrence"
```

---

### Task 4: Create the `SchedulesPanel` component

**Files:**
- Create: `desktop/src/components/SchedulesPanel.tsx`
- Test: `desktop/src/components/SchedulesPanel.test.tsx` (if a test renderer is present; otherwise verify via typecheck — check `package.json`/existing component tests to match conventions)

**Interfaces:**
- Consumes: `window.luma.getSchedules()`, `window.luma.getAgents()`, `window.luma.createSchedule(...)`, `window.luma.setScheduleEnabled(id, enabled)`, `window.luma.deleteSchedule(id)`. Helpers: `describeSchedule` from `../utils/describeSchedule`.
- Produces: `<SchedulesPanel onOpenSettings=(section: string) => void />` — self-contained panel.

- [ ] **Step 1: Write the component** in `desktop/src/components/SchedulesPanel.tsx`

Behavior:
- Loads all schedules `window.luma.getSchedules()` and agents `window.luma.getAgents()` on mount; exposes a refresh after any mutation.
- Create form with a **kind selector** and owning-teammate dropdown (all non-`agent_global` agents), plus fields per kind:
  - **Interval**: title, prompt, "Repeat every (hours)" `1..8760` → `everySeconds = hours*3600`.
  - **One-time**: title, prompt, owning teammate, local datetime → `runAt` (unix seconds). Use `new Date(datetimeInput).getTime()/1000`.
  - **Calendar**: title, prompt, owning teammate, comma/space-separated `days` (mon..sun or weekdays/weekends) and one or more `"HH:MM"` times → `recurrence: { times, days }`. Map weekday names to 1..7 (mon=1). `weekdays` → `[1,2,3,4,5]`, `weekends` → `[6,7]`, empty/`daily` → `[]`.
- List groups all schedules by owning teammate; each row shows agent name (or "Unknown teammate" if the agent id is absent from `getAgents()`), title, `describeSchedule`, next run (or "Paused"), and Pause/Resume + Delete actions.
- Surface core failures (e.g. invalid time) via an inline error message; do not throw out of an event handler.
- Empty state: "No schedules yet — create one above."

Match the existing desktop UI idioms: reuse `describeSchedule`, the `luma-inspector-action is-ghost is-danger` button classes, `luma-input`, and the `perform`/`busy` pattern already used around `App.tsx` schedule state. The panel is self-contained: it must not require access to TeammatesPanel-internal state (no `setActiveTab`/`setSettingsSection`).

- [ ] **Step 2: Typecheck**

Run: `cd desktop && npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Add/adjust unit tests if the desktop has a component test harness** (check for an existing `*.test.tsx` and a test runner in `package.json`). If none, skip tests and rely on typecheck + manual — note this in the commit body.

- [ ] **Step 4: Commit**

```bash
git add desktop/src/components/SchedulesPanel.tsx
git commit -m "feat(desktop): add SchedulesPanel for all-teammate schedule management"
```

---

### Task 5: Wire Schedules into the app as a first-class mode

**Files:**
- Modify: `desktop/src/App.tsx` (AppMode type `:74`, switcher `:1633-1643`, sidebar guards, main-content render `:5941`, `data-workspace`/`workspaceMode` at `:5216`/`:5815`)
- Modify: `desktop/src/main.ts:45` (union member list for `runCommand`/capability gate if it enumerates modes — add `"schedules"` if present)

**Interfaces:**
- Consumes: `<SchedulesPanel>` from Task 4.
- Produces: `AppMode` includes `"schedules"`; switching to the Schedules tab renders `<SchedulesPanel>`, with a dedicated sidebar.

- [ ] **Step 1: Extend `AppMode`** at `App.tsx:74` to `"agent" | "ide" | "teammates" | "schedules"`.

- [ ] **Step 2: Add a `const isTeammatesFamily = mode === "teammates" || mode === "schedules";`** near the top of the component and replace the `mode === "teammates"` / `mode !== "teammates"` branches in the `Sidebar` render and the `data-workspace`/`workspaceMode` assignments (`:1623, :1625, :1628, :1633, :1645, :1670, :1684, :1834, :1836, :5216, :5815`) with `isTeammatesFamily` / `!isTeammatesFamily` so the Schedules mode gets the teammate-style (non-chat) sidebar and wordmark.

- [ ] **Step 3: Add a third switcher button** in `luma-primary-switcher` (`:1633-1643`), mirroring the Teammates button, labeled "Schedules", `aria-current`/`data-active` when `mode === "schedules"`, calling a new `onOpenSchedules` prop handler.

- [ ] **Step 4: Add the main-content render** near `:5941`

```tsx
{mode === "schedules" && <SchedulesPanel />}
```

(No props are required; the panel is self-contained via `window.luma`.)

- [ ] **Step 5: Wire the top-level `Sidebar` component** (`:5928`) — add an `onOpenSchedules={...}` prop that `setMode("schedules")`, and thread it through the `Sidebar` function signature (`:1426`). The Schedules mode reuses the teammates-style sidebar (`isTeammatesFamily`), so the existing teammate list nav and wordmark render there unchanged.

- [ ] **Step 6: Verify navigation state** — the `NavigationSnapshot` (`:76`) already carries `mode`; a `"schedules"` mode value flows through `localStorage` persistence without extra work. Confirm the `useEffect` at `~5311` persists it (it writes `mode`).

- [ ] **Step 7: Typecheck + lint**

Run: `cd desktop && npm run typecheck && npm run lint`
Expected: typecheck PASS, lint 0 errors.

- [ ] **Step 8: Commit**

```bash
git add desktop/src/App.tsx desktop/src/main.ts
git commit -m "feat(desktop): add first-class Schedules app mode"
```

---

### Task 6: Uniform "Schedules" naming + link from per-teammate Automation

**Files:**
- Modify: `desktop/src/App.tsx` (Automation section `:4869-4877`: the "Recurring schedule" subheading, empty-state copy, and the create button; the inspector "Scheduled" section `:4970-4973`)
- Modify: `docs/teammates.md` (schedule wording → the new Schedules panel)

**Interfaces:**
- Consumes: nothing new; purely copy/links.

- [ ] **Step 1: Rename copy in the per-teammate Automation section**

- `"Recurring schedule"` subheading → `"Schedules"`, description stays ("Run a task at a regular interval.").
- Empty state `"No recurring schedules configured."` → `"No schedules set up for this teammate yet."`
- Keep the existing per-teammate interval create form functional; add a small "Manage all schedules" button next to the heading that opens the Schedules mode. Thread an `onOpenSchedules` prop from `App` into `TeammatesPanel` (`:5985`, which calls `setMode("schedules")`) and pass it down to the Automation section render.

- [ ] **Step 2: Rename the inspector "Scheduled" heading (`:4970`) to "Schedules"** and make its rows open the Schedules mode (instead of just the Automation settings).

- [ ] **Step 3: Update `docs/teammates.md`** — where it says schedules are managed in "Teammate Settings → Schedules"/Automation or describes them, point to the top-level Schedules panel.

- [ ] **Step 4: Typecheck + lint**

Run: `cd desktop && npm run typecheck && npm run lint`
Expected: typecheck PASS, lint 0 errors.

- [ ] **Step 5: Commit**

```bash
git add desktop/src/App.tsx docs/teammates.md
git commit -m "feat(desktop): uniform Schedules naming and link from teammate Automation"
```

---

### Task 7: Full-build verification and end-to-end check

**Files:** none (verification only)

**Interfaces:** n/a

- [ ] **Step 1: Run the complete desktop CI gate**

Run: `cd desktop && npm run typecheck && npm run lint`
Expected: typecheck PASS, lint 0 errors (only pre-existing warnings).

- [ ] **Step 2: Run the core suite**

Run: `cd /Users/maniarasteh/projs/luma && cargo fmt --all -- --check && cargo test --locked --all-features && cargo clippy --locked --all-targets --all-features -- -D warnings`
Expected: all pass.

- [ ] **Step 3: Manual smoke (if a dev channel is available)**

Run `cd desktop && npm start` and confirm: the Schedules tab appears in the switcher; creating an interval, one-time, and calendar schedule each succeed; pause/resume and delete work; a schedule for a deleted agent shows "Unknown teammate"; invalid times surface an error, not a crash.

- [ ] **Step 4: Final review of the git log and push**

Run: `git log --oneline -9`
Expected: the seven feature commits present and clean. Then `git push origin main`.