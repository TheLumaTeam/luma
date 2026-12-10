# Models and providers

Luma supports multiple model providers behind one model abstraction.

## How models work

`src/provider.rs` and `src/model/` define `DynamicModel`: a single interface over
OpenAI-compatible, Anthropic and Gemini providers. Providers are **discovered at
runtime** — clients and agents must not hardcode a provider registry.

## Configuration

Model and provider configuration is stored under
`dirs::config_dir()/luma/config.toml` and supplied per agent/task. An agent that
needs to know which model/provider is configured should inspect the active
configuration rather than assume one is the default.

## Operational guidance

- Pick the configured model for the work; do not assume a specific provider is
  available.
- If a task requires capabilities a configured model/provider does not offer,
  report the limitation rather than pretending it does.
- For changing configuration, prefer Luma's settings interfaces (CLI/Desktop)
  over editing `config.toml` by hand unless you are doing that deliberately.

## Development note

When working on `src/model/` or `src/provider.rs`, keep `DynamicModel` as the
single entry point and let providers remain runtime-discoverable. Run the model
tests with `cargo test --all-features`.