use anyhow::{Result, anyhow};
use futures_util::{StreamExt, stream::BoxStream};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

use crate::{
    config::ModelConfig,
    context::MessageRole,
    model::{CompletionRequest, Model, Usage},
};

pub struct AnthropicModel {
    config: ModelConfig,
    usage: Arc<Mutex<Option<Usage>>>,
}

impl AnthropicModel {
    pub fn new(config: ModelConfig) -> Self {
        Self {
            config,
            usage: Arc::new(Mutex::new(None)),
        }
    }
}

fn parse_usage_event(event: &str) -> Option<Usage> {
    let data = event
        .lines()
        .find_map(|line| line.trim().strip_prefix("data:"))?
        .trim();
    let value: Value = serde_json::from_str(data).ok()?;
    let kind = value["type"].as_str()?;
    let usage = match kind {
        "message_start" => &value["message"]["usage"],
        "message_delta" => &value["usage"],
        _ => return None,
    };
    // Anthropic's input_tokens excludes cached input.
    let cache_read_tokens = usage["cache_read_input_tokens"].as_u64().unwrap_or(0);
    let cache_write_tokens = usage["cache_creation_input_tokens"].as_u64().unwrap_or(0);
    let prompt_tokens =
        usage["input_tokens"].as_u64().unwrap_or(0) + cache_read_tokens + cache_write_tokens;
    let completion_tokens = usage["output_tokens"].as_u64().unwrap_or(0);
    Some(Usage {
        prompt_tokens,
        cache_read_tokens,
        cache_write_tokens,
        completion_tokens,
        total_tokens: prompt_tokens + completion_tokens,
    })
}

fn parse_text_event(event: &str) -> Option<String> {
    let data = event
        .lines()
        .find_map(|line| line.trim().strip_prefix("data:"))?
        .trim();
    let value: Value = serde_json::from_str(data).ok()?;
    if value["type"] == "content_block_delta" && value["delta"]["type"] == "text_delta" {
        return value["delta"]["text"].as_str().map(str::to_owned);
    }
    None
}

fn build_messages(request: Vec<crate::context::Message>) -> (String, Vec<Value>) {
    let mut system = Vec::new();
    let mut messages: Vec<(String, String)> = Vec::new();

    for message in request {
        match message.role {
            MessageRole::System => system.push(message.content),
            MessageRole::User | MessageRole::Observation => {
                push_message(&mut messages, "user", message.content);
            }
            MessageRole::Assistant => {
                push_message(&mut messages, "assistant", message.content);
            }
        }
    }

    (
        system.join("\n\n"),
        messages
            .into_iter()
            .map(|(role, content)| json!({ "role": role, "content": content }))
            .collect(),
    )
}

fn push_message(messages: &mut Vec<(String, String)>, role: &str, content: String) {
    if let Some((previous_role, previous_content)) = messages.last_mut()
        && previous_role == role
    {
        previous_content.push_str("\n\n");
        previous_content.push_str(&content);
    } else {
        messages.push((role.to_owned(), content));
    }
}

#[async_trait::async_trait]
impl Model for AnthropicModel {
    async fn stream(
        &self,
        request: CompletionRequest,
    ) -> Result<BoxStream<'static, Result<String>>> {
        if let Ok(mut usage) = self.usage.lock() {
            *usage = None;
        }
        let client = reqwest::Client::new();

        let (system, messages) = build_messages(request.messages);

        let body = json!({
            "model": self.config.name,
            "max_tokens": 4096,
            "stream": true,
            "system": system,
            "messages": messages
        });

        let response = client
            .post(&self.config.endpoint)
            .header(
                "x-api-key",
                self.config
                    .api_key
                    .clone()
                    .ok_or_else(|| anyhow!("Missing Anthropic API key"))?,
            )
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await?;

        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(anyhow!("Model provider returned HTTP {status}\n\n{body}"));
        }

        let usage_tracker = self.usage.clone();
        let stream = futures_util::stream::unfold(
            (response.bytes_stream(), String::new()),
            move |(mut bytes, mut buffer)| {
                let usage_tracker = usage_tracker.clone();
                async move {
                    loop {
                        match bytes.next().await {
                            Some(Ok(chunk)) => {
                                buffer.push_str(&String::from_utf8_lossy(&chunk));
                            }
                            Some(Err(error)) => return Some((Err(error.into()), (bytes, buffer))),
                            None => {
                                if !buffer.is_empty() {
                                    let event = std::mem::take(&mut buffer);
                                    if let Some(update) = parse_usage_event(&event)
                                        && let Ok(mut guard) = usage_tracker.lock()
                                    {
                                        let mut usage = guard.clone().unwrap_or_default();
                                        if update.prompt_tokens > 0 {
                                            usage.prompt_tokens = update.prompt_tokens;
                                            usage.cache_read_tokens = update.cache_read_tokens;
                                            usage.cache_write_tokens = update.cache_write_tokens;
                                        }
                                        if update.completion_tokens > 0 {
                                            usage.completion_tokens = update.completion_tokens;
                                        }
                                        usage.total_tokens =
                                            usage.prompt_tokens + usage.completion_tokens;
                                        *guard = Some(usage);
                                    }
                                    if let Some(text) =
                                        parse_text_event(&event).filter(|text| !text.is_empty())
                                    {
                                        return Some((Ok(text), (bytes, buffer)));
                                    }
                                }
                                return None;
                            }
                        }

                        let mut output = String::new();
                        while let Some(position) = buffer.find("\n\n") {
                            let event = buffer[..position].to_owned();
                            buffer.drain(..position + 2);
                            if let Some(update) = parse_usage_event(&event)
                                && let Ok(mut guard) = usage_tracker.lock()
                            {
                                let mut usage = guard.clone().unwrap_or_default();
                                if update.prompt_tokens > 0 {
                                    usage.prompt_tokens = update.prompt_tokens;
                                    usage.cache_read_tokens = update.cache_read_tokens;
                                    usage.cache_write_tokens = update.cache_write_tokens;
                                }
                                if update.completion_tokens > 0 {
                                    usage.completion_tokens = update.completion_tokens;
                                }
                                usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
                                *guard = Some(usage);
                            }
                            if let Some(text) = parse_text_event(&event) {
                                output.push_str(&text);
                            }
                        }
                        if !output.is_empty() {
                            return Some((Ok(output), (bytes, buffer)));
                        }
                    }
                }
            },
        );

        Ok(Box::pin(stream))
    }

    fn usage(&self) -> Option<Usage> {
        self.usage.lock().ok().and_then(|usage| usage.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::{build_messages, parse_text_event, parse_usage_event};
    use crate::context::{Message, MessageRole};

    #[test]
    fn includes_tool_observations_and_preserves_all_system_instructions() {
        let (system, messages) = build_messages(vec![
            Message {
                role: MessageRole::System,
                content: "base rules".into(),
            },
            Message {
                role: MessageRole::User,
                content: "inspect this".into(),
            },
            Message {
                role: MessageRole::Observation,
                content: "file contents".into(),
            },
            Message {
                role: MessageRole::System,
                content: "task rules".into(),
            },
        ]);
        assert_eq!(system, "base rules\n\ntask rules");
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[0]["content"], "inspect this\n\nfile contents");
    }

    #[test]
    fn extracts_only_anthropic_text_delta_content() {
        assert_eq!(
            parse_text_event(
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"hello\"}}"
            ),
            Some("hello".into())
        );
        assert_eq!(
            parse_text_event("event: message_start\ndata: {\"type\":\"message_start\"}"),
            None
        );
    }

    #[test]
    fn parses_anthropic_input_and_output_usage_events() {
        let start = parse_usage_event(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":120}}}",
        )
        .unwrap();
        let delta = parse_usage_event(
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":45}}",
        )
        .unwrap();
        assert_eq!(start.prompt_tokens, 120);
        assert_eq!(delta.completion_tokens, 45);
    }

    #[test]
    fn counts_cached_tokens_as_part_of_the_prompt() {
        let usage = parse_usage_event(
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10,\"cache_creation_input_tokens\":200,\"cache_read_input_tokens\":3000}}}",
        )
        .unwrap();
        assert_eq!(usage.prompt_tokens, 3210);
        assert_eq!(usage.cache_write_tokens, 200);
        assert_eq!(usage.cache_read_tokens, 3000);
    }
}
