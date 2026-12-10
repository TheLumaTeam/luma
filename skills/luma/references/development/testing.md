# Testing

CI (`.github/workflows/validation.yml`) runs exactly the commands below. Run the
relevant ones before finishing a change.

## Core (repo root)

```sh
cargo fmt --all -- --check
cargo test --locked --all-features
cargo clippy --locked --all-targets --all-features -- -D warnings
```

Target a single test by name filter:

```sh
cargo test <name>
```

Tests live in `src/tests/` plus inline `#[cfg(test)]` modules (for example
`cargo test --lib tests::agent_loop`).

## Ink / CLI client

```sh
cd ui && bun install && bun run typecheck && bun run build
```

## Dashboard

```sh
cd dashboard && npm ci && npm run typecheck && npm run build
```

## Desktop

```sh
cd desktop && npm ci && npm run typecheck && npm run lint
```

Wire-format and behavior doubles of the protocol are tested in
`desktop/src/bridge/*.test.ts` and `shared/protocol-fixtures/`.

## Installer scripts

```sh
bash -n scripts/install.sh
bash scripts/test-install.sh
```

The install test also asserts the bundled skills are installed into the config
directory (`$CONFIG_DIR/skills/<skill>/SKILL.md`). If you add or rename a bundled
skill, update the corresponding assertions in `scripts/test-install.sh`.

## Guidance

- Before claiming a change works, actually run the relevant test and inspect its
  output. Distinguish *implementing* a change from *verifying* it.
- Do not remove, weaken, or rewrite unrelated tests just to make your change
  pass.
- Diagnostic workflow: reproduce the original problem, trace the execution path,
  fix the root cause, then re-run the test and check for regressions.