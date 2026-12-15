pub mod anthropic;
pub mod gemini;
pub mod openai;

use anyhow::{Result, anyhow};
use async_trait::async_trait;
use futures_util::{StreamExt, stream::BoxStream};
use std::sync::{Arc, Mutex, RwLock};

use crate::{
    config::ModelConfig,
    context::Message,
    pricing::{self, ModelPrice},
};

pub use openai::OpenAICompatibleModel;

pub type ModelStream = BoxStream<'static, Result<String>>;

/// One completion that reached a provider, and what it reported.
#[derive(Debug, Clone)]
pub struct CallUsage {
    pub provider: String,
    pub model: String,
    /// `None` when the provider reported no usage.
    pub usage: Option<Usage>,
    /// `None` when usage is missing or the model has no price.
    pub cost_usd: Option<f64>,
}

type Meter = Arc<Mutex<Vec<CallUsage>>>;

#[derive(Clone)]
struct Active {
    model: Arc<dyn Model>,
    provider: String,
    name: String,
}

/// Records a call when its stream ends or is abandoned.
struct Recorder {
    active: Active,
    meter: Meter,
    prices: Arc<[ModelPrice]>,
}

impl Drop for Recorder {
    fn drop(&mut self) {
        let usage = self.active.model.usage();
        let cost_usd = usage.as_ref().and_then(|usage| {
            pricing::cost(
                &self.prices,
                &self.active.provider,
                &self.active.name,
                usage,
            )
        });
        self.meter
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(CallUsage {
                provider: self.active.provider.clone(),
                model: self.active.name.clone(),
                usage,
                cost_usd,
            });
    }
}

/// A model handle whose implementation can be replaced while the core stays alive.
///
/// Every clone shares one meter, so no caller can make an uncounted call.
#[derive(Clone)]
pub struct DynamicModel {
    current: Arc<RwLock<Active>>,
    meter: Meter,
    prices: Arc<[ModelPrice]>,
}

impl DynamicModel {
    /// Price each call from the user's `[[pricing]]` entries.
    fn with_prices(mut self, prices: &[ModelPrice]) -> Self {
        self.prices = prices.into();
        self
    }

    /// Prices are required so that no caller can leave its calls unpriced.
    pub fn new(config: &ModelConfig, prices: &[ModelPrice]) -> Self {
        Self::wrap(create_model(config), &config.provider, &config.name).with_prices(prices)
    }

    fn wrap(model: Box<dyn Model>, provider: &str, name: &str) -> Self {
        Self {
            current: Arc::new(RwLock::new(Active {
                model: Arc::from(model),
                provider: provider.to_owned(),
                name: name.to_owned(),
            })),
            meter: Meter::default(),
            prices: Arc::new([]),
        }
    }

    pub async fn replace(&self, config: &ModelConfig) {
        *self
            .current
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Active {
            model: Arc::from(create_model(config)),
            provider: config.provider.clone(),
            name: config.name.clone(),
        };
    }
}

#[async_trait]
impl Model for DynamicModel {
    async fn stream(&self, request: CompletionRequest) -> Result<ModelStream> {
        // Clone the active implementation before awaiting so switching models
        // never waits for an in-flight response stream to finish.
        let active = self
            .current
            .read()
            .map_err(|_| anyhow!("active model lock is poisoned"))?
            .clone();
        let model = active.model.clone();
        const MAX_ATTEMPTS: usize = 3;
        let messages = request.messages;
        let tools = request.tools;
        let (stream, attempt) =
            open_with_retries(model.clone(), messages.clone(), tools.clone(), 1).await?;

        // A failed stream can be restarted only before any text has escaped
        // to the caller. Once output is emitted, retrying would duplicate it.
        let recorder = Recorder {
            active,
            meter: self.meter.clone(),
            prices: self.prices.clone(),
        };
        let output = futures_util::stream::unfold(
            (stream, model, messages, tools, attempt, false, recorder),
            |(mut stream, model, messages, tools, mut attempt, emitted, recorder)| async move {
                loop {
                    match stream.next().await {
                        Some(Ok(chunk)) => {
                            return Some((
                                Ok(chunk),
                                (stream, model, messages, tools, attempt, true, recorder),
                            ));
                        }
                        Some(Err(error))
                            if !emitted
                                && attempt < MAX_ATTEMPTS
                                && is_retryable_provider_error(&error.to_string()) =>
                        {
                            // The failed attempt may already have been billed.
                            if model.usage().is_some() {
                                drop(Recorder {
                                    active: recorder.active.clone(),
                                    meter: recorder.meter.clone(),
                                    prices: recorder.prices.clone(),
                                });
                            }
                            match open_with_retries(
                                model.clone(),
                                messages.clone(),
                                tools.clone(),
                                attempt + 1,
                            )
                            .await
                            {
                                Ok((retry_stream, retry_attempt)) => {
                                    stream = retry_stream;
                                    attempt = retry_attempt;
                                }
                                Err(retry_error) => {
                                    return Some((
                                        Err(retry_error),
                                        (
                                            stream,
                                            model,
                                            messages,
                                            tools,
                                            MAX_ATTEMPTS,
                                            true,
                                            recorder,
                                        ),
                                    ));
                                }
                            }
                        }
                        Some(Err(error)) => {
                            return Some((
                                Err(error),
                                (stream, model, messages, tools, attempt, true, recorder),
                            ));
                        }
                        None => return None,
                    }
                }
            },
        );
        Ok(Box::pin(output))
    }

    fn usage(&self) -> Option<Usage> {
        self.current.read().ok()?.model.usage()
    }

    fn take_calls(&self) -> Vec<CallUsage> {
        std::mem::take(
            &mut *self
                .meter
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        )
    }
}

async fn open_with_retries(
    model: Arc<dyn Model>,
    messages: Vec<Message>,
    tools: Vec<ToolDefinition>,
    mut attempt: usize,
) -> Result<(ModelStream, usize)> {
    const MAX_ATTEMPTS: usize = 3;
    loop {
        match model
            .stream(CompletionRequest {
                messages: messages.clone(),
                tools: tools.clone(),
            })
            .await
        {
            Ok(stream) => return Ok((stream, attempt)),
            Err(error)
                if attempt < MAX_ATTEMPTS && is_retryable_provider_error(&error.to_string()) =>
            {
                retry_provider(attempt, &error).await;
                attempt += 1;
            }
            Err(error) => return Err(error),
        }
    }
}

async fn retry_provider(attempt: usize, error: &anyhow::Error) {
    let delay = std::time::Duration::from_millis(400 * (1 << (attempt - 1)));
    tracing::warn!(
        attempt,
        max_attempts = 3,
        delay_ms = delay.as_millis(),
        error = %error,
        "Transient model provider failure; retrying"
    );
    tokio::time::sleep(delay).await;
}

fn is_retryable_provider_error(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    [
        "http 408",
        "http 425",
        "http 429",
        "http 500",
        "http 502",
        "http 503",
        "http 504",
        "failed to connect",
        "error sending request",
        "connection reset",
        "connection refused",
        "connection closed",
        "timed out",
        "timeout",
        "temporarily unavailable",
    ]
    .iter()
    .any(|needle| message.contains(needle))
}

pub struct CompletionRequest {
    pub messages: Vec<Message>,
    /// Luma-owned tools available to the model for this step.
    pub tools: Vec<ToolDefinition>,
}

#[derive(Debug, Clone)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

/// Token counts for one completion, normalized across providers.
#[derive(Debug, Clone, Default)]
pub struct Usage {
    /// All input tokens, including the cached ones counted below.
    pub prompt_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    /// All output tokens, including any reasoning tokens.
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

#[async_trait]
pub trait Model: Send + Sync {
    async fn stream(&self, request: CompletionRequest) -> Result<ModelStream>;

    fn usage(&self) -> Option<Usage> {
        None
    }

    /// Calls finished since the last time they were taken.
    fn take_calls(&self) -> Vec<CallUsage> {
        Vec::new()
    }
}

pub fn create_model(config: &ModelConfig) -> Box<dyn Model> {
    match config.provider.as_str() {
        "anthropic" | "Anthropic" => Box::new(anthropic::AnthropicModel::new(config.clone())),

        "gemini" | "Google Gemini" => Box::new(gemini::GeminiModel::new(config.clone())),

        _ => Box::new(OpenAICompatibleModel::new(
            config.endpoint.clone(),
            config.name.clone(),
            config.api_key.clone(),
        )),
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;
    use futures_util::stream;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct RetryModel {
        attempts: AtomicUsize,
    }

    #[async_trait]
    impl Model for RetryModel {
        async fn stream(&self, _request: CompletionRequest) -> Result<ModelStream> {
            if self.attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                return Ok(Box::pin(stream::iter([Err(anyhow!("connection reset"))])));
            }
            Ok(Box::pin(stream::iter([Ok("recovered".to_string())])))
        }
    }

    #[tokio::test]
    async fn retries_a_transient_stream_failure_before_emitting_output() {
        let provider = Arc::new(RetryModel {
            attempts: AtomicUsize::new(0),
        });
        let model = DynamicModel {
            current: Arc::new(RwLock::new(Active {
                model: provider.clone(),
                provider: String::new(),
                name: String::new(),
            })),
            meter: Meter::default(),
            prices: Arc::new([]),
        };

        let mut output = model
            .stream(CompletionRequest {
                messages: vec![],
                tools: vec![],
            })
            .await
            .unwrap();
        assert_eq!(output.next().await.unwrap().unwrap(), "recovered");
        assert_eq!(provider.attempts.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn retries_transient_provider_failures() {
        for message in [
            "Model provider returned HTTP 429",
            "Model provider returned HTTP 503",
            "Failed to connect to model provider: connection reset",
            "request timed out",
        ] {
            assert!(is_retryable_provider_error(message), "{message}");
        }
    }

    #[test]
    fn does_not_retry_permanent_provider_failures() {
        for message in [
            "Model provider returned HTTP 400",
            "Model provider returned HTTP 401",
            "Model provider returned HTTP 403",
        ] {
            assert!(!is_retryable_provider_error(message), "{message}");
        }
    }
}

#[async_trait]
impl<T> Model for Box<T>
where
    T: Model + ?Sized,
{
    async fn stream(&self, request: CompletionRequest) -> Result<ModelStream> {
        (**self).stream(request).await
    }

    fn usage(&self) -> Option<Usage> {
        (**self).usage()
    }

    fn take_calls(&self) -> Vec<CallUsage> {
        (**self).take_calls()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::stream;

    struct UsageModel;

    #[async_trait]
    impl Model for UsageModel {
        async fn stream(&self, _request: CompletionRequest) -> Result<ModelStream> {
            Ok(Box::pin(stream::empty()))
        }

        fn usage(&self) -> Option<Usage> {
            Some(Usage {
                prompt_tokens: 12,
                completion_tokens: 8,
                total_tokens: 20,
                ..Usage::default()
            })
        }
    }

    #[test]
    fn dynamic_model_forwards_usage_from_the_active_provider() {
        let model = DynamicModel {
            current: Arc::new(RwLock::new(Active {
                model: Arc::new(UsageModel),
                provider: String::new(),
                name: String::new(),
            })),
            meter: Meter::default(),
            prices: Arc::new([]),
        };
        let usage = model.usage().unwrap();
        assert_eq!(usage.prompt_tokens, 12);
        assert_eq!(usage.completion_tokens, 8);
        assert_eq!(usage.total_tokens, 20);
    }
}

#[cfg(test)]
mod meter_tests {
    use super::*;
    use futures_util::stream;

    /// Reports `reply` tokens for each call, or nothing when `reply` is 0.
    struct Counted {
        reply: u64,
        usage: Mutex<Option<Usage>>,
    }

    #[async_trait]
    impl Model for Counted {
        async fn stream(&self, _request: CompletionRequest) -> Result<ModelStream> {
            *self.usage.lock().unwrap() = (self.reply > 0).then(|| Usage {
                completion_tokens: self.reply,
                ..Usage::default()
            });
            Ok(Box::pin(stream::iter([Ok("a".into()), Ok("b".into())])))
        }

        fn usage(&self) -> Option<Usage> {
            self.usage.lock().unwrap().clone()
        }
    }

    fn metered(reply: u64) -> DynamicModel {
        DynamicModel::wrap(
            Box::new(Counted {
                reply,
                usage: Mutex::new(None),
            }),
            "test-provider",
            "test-model",
        )
    }

    async fn open(model: &DynamicModel) -> ModelStream {
        model
            .stream(CompletionRequest {
                messages: vec![],
                tools: vec![],
            })
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn every_call_is_recorded_once_across_clones() {
        let model = metered(5);
        let clone = model.clone();
        for handle in [&model, &clone] {
            let mut output = open(handle).await;
            while output.next().await.is_some() {}
        }
        let calls = model.take_calls();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].provider, "test-provider");
        assert_eq!(calls[0].model, "test-model");
        assert_eq!(calls[0].usage.as_ref().unwrap().completion_tokens, 5);
        assert!(model.take_calls().is_empty());
        assert_eq!(calls[0].cost_usd, None, "no price was configured");
    }

    #[tokio::test]
    async fn calls_are_priced_from_the_configured_rates() {
        let model = metered(1_000_000).with_prices(&[ModelPrice {
            provider: None,
            model: "test-model".into(),
            input_per_million: 1.0,
            output_per_million: 2.0,
            cache_read_per_million: None,
            cache_write_per_million: None,
        }]);
        drop(open(&model).await);
        assert_eq!(model.take_calls()[0].cost_usd, Some(2.0));
    }

    #[tokio::test]
    async fn an_abandoned_call_is_still_recorded() {
        let model = metered(5);
        let mut output = open(&model).await;
        output.next().await;
        assert!(model.take_calls().is_empty(), "still in flight");
        drop(output);
        assert_eq!(model.take_calls().len(), 1);
    }

    #[tokio::test]
    async fn a_call_without_provider_usage_is_marked_missing() {
        let model = metered(0);
        drop(open(&model).await);
        assert!(model.take_calls()[0].usage.is_none());
    }
}
