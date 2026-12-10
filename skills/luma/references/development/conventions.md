# Coding conventions and compatibility

Follow these when modifying Luma. They keep the Rust core, the CLI, and Desktop
in sync and prevent breaking existing behavior.

## Compatibility rules (the most important part)

- **The protocol is the contract.** `src/protocol.rs` (Rust) and
  `shared/protocol.ts` (TypeScript) are two hand-maintained copies of the same
  wire format: `ClientMessage`/`ServerEvent` as `{type, data}` with a
  `request_id` on every request/response. **Change both together**, and bump
  `PROTOCOL_VERSION` (currently 4, in both files) for breaking changes. Clients
  refuse a mismatched core. Additive features are discovered via
  `runtime_capabilities` instead.
- **A failing request must not kill the server.** A request that carries a
  `request_id` is answered with a matching event or an `error` carrying the same
  ID. Produce that error event; never take the `desktop-server` process down.
- **Keep CLI and Desktop in sync.** Shared types come from `shared/`; both
  clients must accept the same protocol version. When adding a capability,
  update the Rust core, `shared/`, and the relevant client(s) together.

## Toolchain rules

- **Cargo runs npm.** `build.rs` builds `dashboard/` and `src/dashboard.rs`
  embeds `dashboard/dist` with `include_bytes!`. Node must be available; edits
  to the dashboard trigger a rebuild.
- **`tui` is an optional feature** (legacy Ratatui) and is *off* by default.
  Use `--all-features` so it compiles and is tested. Nothing in the core may
  depend on it. Release packaging uses `--no-default-features`.
- **Per-directory package managers.** `ui/` follows Bun conventions. `desktop/`
  and `dashboard/` use npm. Do not mix them.
- Rust edition 2024.

## Rust conventions

- Put tests in `src/tests/` plus inline `#[cfg(test)]` modules next to the code
  they test.
- Keep tool registration centralized in `src/tools/mod.rs`
  (`default_registry()` / `teammate_registry()`) so Code and Teammates do not
  silently gain different capabilities.
- Respect the `Tool` trait's capability declarations (`read_only`,
  `requires_network`, `luma_scoped`, `builtin`) in `src/tools/mod.rs`; do not
  keep permission logic in separate hardcoded tool-name lists.

## Behavioral rules

- Do not redesign Luma or rewrite the skill/plugin systems for a small change.
- Avoid unrelated changes and unnecessary refactoring.
- Preserve existing uncommitted work and existing behavior unless the change
  intentionally modifies it.
- Never fabricate APIs or commands; verify in source before documenting or using.