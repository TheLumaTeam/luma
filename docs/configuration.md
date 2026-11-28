# Configuration and models

Luma connects to OpenAI-compatible chat-completion endpoints. Supported local
and hosted options include Ollama, LM Studio, llama.cpp servers, and other
compatible providers.

An Ollama endpoint commonly uses:

```text
http://localhost:11434/v1/chat/completions
```

For example, the Rust model client can be configured as:

```rust
let model = OpenAICompatibleModel::new(
    "http://localhost:11434/v1/chat/completions",
    "qwen2.5-coder:3b",
);
```

Run `luma setup` to configure a provider and model. Provider configuration is
stored separately from the agent runtime so the model endpoint can be changed
without changing the agent architecture.

Luma can run with smaller coding models, although model capability still has a
substantial effect on task quality. Tool access grounds model decisions in
actual workspace observations; it does not make all models equally capable.

## Model prices

Luma ships no price list. Add a `[[pricing]]` entry for each model whose cost
you want to see. Rates are USD per million tokens.

```toml
[[pricing]]
provider = "anthropic"          # optional; omit to match any provider
model = "your-model-name"       # exactly as configured
input_per_million = 3.0
output_per_million = 15.0
cache_read_per_million = 0.3    # optional; defaults to the input rate
cache_write_per_million = 3.75  # optional; defaults to the input rate
```

The numbers above only show the format. Use your provider's current rates, and
set both rates to `0` for local models. A model without an entry has an unknown
cost, which Luma reports as unknown rather than zero. Costs are estimates, not
your provider's bill. Restart Luma after changing prices.
