//! What model calls cost, using only prices the user has set.

use serde::{Deserialize, Serialize};

use crate::model::Usage;

/// A `[[pricing]]` entry in `config.toml`. Rates are USD per million tokens.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelPrice {
    /// Limits the price to one provider ID. Omit to match any provider.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    pub model: String,
    pub input_per_million: f64,
    pub output_per_million: f64,
    /// Defaults to the input rate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_per_million: Option<f64>,
    /// Defaults to the input rate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_per_million: Option<f64>,
}

impl ModelPrice {
    fn is_valid(&self) -> bool {
        [
            Some(self.input_per_million),
            Some(self.output_per_million),
            self.cache_read_per_million,
            self.cache_write_per_million,
        ]
        .into_iter()
        .flatten()
        .all(|rate| rate.is_finite() && rate >= 0.0)
    }
}

pub fn price_for<'a>(
    prices: &'a [ModelPrice],
    provider: &str,
    model: &str,
) -> Option<&'a ModelPrice> {
    let matching = || {
        prices
            .iter()
            .filter(|price| price.model == model && price.is_valid())
    };
    matching()
        .find(|price| {
            price
                .provider
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(provider))
        })
        .or_else(|| matching().find(|price| price.provider.is_none()))
}

/// The cost of one call in USD, or `None` when the model has no price.
pub fn cost(prices: &[ModelPrice], provider: &str, model: &str, usage: &Usage) -> Option<f64> {
    let price = price_for(prices, provider, model)?;
    let cached = usage.cache_read_tokens + usage.cache_write_tokens;
    let total = usage.prompt_tokens.saturating_sub(cached) as f64 * price.input_per_million
        + usage.cache_read_tokens as f64
            * price
                .cache_read_per_million
                .unwrap_or(price.input_per_million)
        + usage.cache_write_tokens as f64
            * price
                .cache_write_per_million
                .unwrap_or(price.input_per_million)
        + usage.completion_tokens as f64 * price.output_per_million;
    Some(total / 1_000_000.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Usage;

    fn price(provider: Option<&str>, model: &str, input: f64) -> ModelPrice {
        ModelPrice {
            provider: provider.map(str::to_owned),
            model: model.to_owned(),
            input_per_million: input,
            output_per_million: 10.0,
            cache_read_per_million: None,
            cache_write_per_million: None,
        }
    }

    fn usage() -> Usage {
        Usage {
            prompt_tokens: 1_000_000,
            cache_read_tokens: 600_000,
            cache_write_tokens: 100_000,
            completion_tokens: 500_000,
            total_tokens: 1_500_000,
        }
    }

    #[test]
    fn a_model_without_a_price_has_unknown_cost() {
        assert_eq!(
            cost(&[price(None, "other", 1.0)], "openai", "mine", &usage()),
            None
        );
    }

    #[test]
    fn cached_input_uses_its_own_rates() {
        let mut entry = price(None, "mine", 2.0);
        entry.cache_read_per_million = Some(0.5);
        entry.cache_write_per_million = Some(4.0);
        // 0.3M at 2 + 0.6M at 0.5 + 0.1M at 4 + 0.5M output at 10
        let total = cost(&[entry], "openai", "mine", &usage()).unwrap();
        assert!((total - 6.3).abs() < 1e-9, "{total}");
    }

    #[test]
    fn cached_input_costs_the_input_rate_by_default() {
        let total = cost(&[price(None, "mine", 2.0)], "openai", "mine", &usage()).unwrap();
        assert!((total - 7.0).abs() < 1e-9, "{total}");
    }

    #[test]
    fn a_provider_specific_price_wins_and_ignores_case() {
        let prices = [
            price(None, "mine", 1.0),
            price(Some("Anthropic"), "mine", 3.0),
        ];
        let find = |provider| {
            price_for(&prices, provider, "mine")
                .unwrap()
                .input_per_million
        };
        assert_eq!(find("anthropic"), 3.0);
        assert_eq!(find("openrouter"), 1.0);
    }

    #[test]
    fn nonsense_rates_are_ignored() {
        assert_eq!(
            cost(&[price(None, "mine", -1.0)], "openai", "mine", &usage()),
            None
        );
        assert_eq!(
            cost(&[price(None, "mine", f64::NAN)], "openai", "mine", &usage()),
            None
        );
    }

    #[test]
    fn prices_are_read_from_the_config_file() {
        let config: crate::config::Config = toml::from_str(
            "[model]\nprovider=\"ollama\"\nendpoint=\"\"\nname=\"local\"\n\n[[pricing]]\nmodel=\"local\"\ninput_per_million=0\noutput_per_million=0\n",
        )
        .unwrap();
        assert_eq!(
            cost(&config.pricing, "ollama", "local", &usage()),
            Some(0.0)
        );
    }
}
