# Extending Luma

How to add or change a capability without breaking Luma.

## Adding a tool

1. Create the implementation in `src/tools/<area>/` (or a new module).
2. Implement `src/tools/mod.rs::Tool` and declare its capabilities via
   `is_read_only`, `requires_network`, `is_luma_scoped`, and `is_builtin` so
   permission and path logic derives from the trait rather than new hardcoded
   lists.
3. Register it in `src/tools/mod.rs` in `default_registry()` and/or
   `teammate_registry()`. This is the single place availability is decided.
4. Keep names consistent with the registry (`tools::mod.rs`).

## Adding a bundled skill

1. Create `skills/<name>/SKILL.md` with YAML frontmatter (`name`, `description`).
2. Register it in `BUILT_IN_SKILLS` in `src/tools/skills.rs` so it is embedded
   into the binary as a fallback and available even when the on-disk copy is
   missing. Reference documents go under `skills/<name>/references/` and ship
   with the rest of the skill directory.
3. Update `scripts/test-install.sh` if the install test asserts the set of
   bundled skills.
4. Collision policy: workspace skills override user skills, and user/local
   skills named the same as a built-in take precedence over the embedded copy
   (see `src/tools/skills.rs::discover_skills`). A user skill named `luma`
   therefore overrides the built-in `luma` skill.

## Changing the protocol

1. Update `src/protocol.rs` **and** `shared/protocol.ts` together.
2. For breaking changes, bump `PROTOCOL_VERSION` in both. For additive,
   non-breaking features, use `runtime_capabilities` instead.
3. Update the relevant client(s) (`ui/`, `desktop/`, `dashboard/`) to accept the
   new messages/events.

## Working across core, CLI and Desktop

- Shared wire types live in `shared/`; import them in CLI and Desktop rather than
  duplicating.
- Respect each client's package manager (Bun in `ui/`, npm in `desktop/` and
  `dashboard/`).
- Never let a failing protocol request take the `desktop-server` process down;
  return an error event carrying the matching `request_id`.

## Constraints

- Do not redesign Luma or rewrite the existing skill system.
- Follow existing architecture and conventions; prefer small, targeted,
  maintainable changes.
- Preserve existing functionality and uncommitted work.