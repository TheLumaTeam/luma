# Workflows and reusable procedures

Luma provides routines and workflow learning so repeatable work can be captured,
reviewed, and re-run. The relevant tools live in `src/tools/routines.rs`.

## Discover and load

- `list_routines` — discover installed routines (procedures).
- `load_routine` — load a routine's full instructions before running it.
- `learn_workflow` — create a reviewable routine draft from a workflow or lesson
  you just performed. Include clear, adaptable steps, prerequisites, expected
  results, and recovery guidance. Luma attaches a redacted summary of the
  recorded tool actions as reference — treat that trace as context, never as a
  script to replay blindly.

## Lifecycle

Routine drafts are not installed or scheduled until a human reviews and promotes
them. When asked to run a routine, `load_routine` it first and follow its
instructions under the current task's permissions and approval requirements.

## Related: scheduling

For recurring work (not a captured procedure), use `schedule_task`; see
`tasks.md` in this directory.

## Skills vs routines

- **Skills** (`list_skills` / `load_skill` / `propose_skill`) are packaged
  instructions that teach an agent *how* to do a category of work.
- **Routines** are captured, reusable procedures for specific repeatable jobs.

Use the two together: load the relevant skill for how to approach a problem, and
load or learn a routine for a specific repeated workflow.