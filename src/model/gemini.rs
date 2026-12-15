use anyhow::{Result, anyhow};
use futures_util::{StreamExt, stream::BoxStream};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

use crate::{
    config::ModelConfig,
    context::MessageRole,
    model::{CompletionRequest, Model, Usage},
};

pub struct GeminiModel {
    config: ModelConfig,
    usage: Arc<Mutex<Option<Usage>>>,
}

impl GeminiModel {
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
    let usage = &value["usageMetadata"];
    let prompt_tokens = usage["promptTokenCount"].as_u64().unwrap_or(0);
    let cache_read_tokens = usage["cachedContentTokenCount"].as_u64().unwrap_or(0);
    // Thinking tokens are billed as output but reported separately.
    let completion_tokens = usage["candidatesTokenCount"].as_u64().unwrap_or(0)
        + usage["thoughtsTokenCount"].as_u64().unwrap_or(0);
    let total_tokens = usage["totalTokenCount"]
        .as_u64()
        .unwrap_or(prompt_tokens + completion_tokens);
    (prompt_tokens > 0 || completion_tokens > 0 || total_tokens > 0).then_some(Usage {
        prompt_tokens,
        cache_read_tokens,
        cache_write_tokens: 0,
        completion_tokens,
        total_tokens,
    })
}

fn parse_content_event(event: &str) -> Option<String> {
    let data = event
        .lines()
        .find_map(|line| line.trim().strip_prefix("data:"))?
        .trim();
    let value: Value = serde_json::from_str(data).ok()?;
    let parts = value["candidates"][0]["content"]["parts"].as_array()?;
    for part in parts {
        if let Some(call) = part.get("functionCall") {
            let name = call["name"].as_str()?;
            let input = call.get("args").cloned().unwrap_or_else(|| json!({}));
            return Some(json!({"type":"tool", "name":name, "input":input}).to_string());
        }
    }
    let text = parts
        .iter()
        .filter_map(|part| part["text"].as_str())
        .collect::<String>();
    (!text.is_empty()).then_some(text)
}

#[async_trait::async_trait]
impl Model for GeminiModel {
    async fn stream(
        &self,
        request: CompletionRequest,
    ) -> Result<BoxStream<'static, Result<String>>> {
        if let Ok(mut usage) = self.usage.lock() {
            *usage = None;
        }
        let client = reqwest::Client::new();

        let mut contents = Vec::new();
        let mut system = Vec::new();

        for message in request.messages {
            if message.role == MessageRole::System {
                system.push(message.content);
                continue;
            }
            let role = match message.role {
                MessageRole::User | MessageRole::Observation => "user",

                MessageRole::Assistant => "model",

                MessageRole::System => continue,
            };

            contents.push(json!({
                "role": role,
                "parts": [
                    {
                        "text": message.content
                    }
                ]
            }));
        }

        let url = format!(
            "{}/models/{}:streamGenerateContent?key={}&alt=sse",
            self.config.endpoint,
            self.config.name,
            self.config
                .api_key
                .clone()
                .ok_or_else(|| anyhow!("Missing Gemini API key"))?
        );

        let tools = request
            .tools
            .into_iter()
            .map(|tool| {
                json!({
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.input_schema,
                })
            })
            .collect::<Vec<_>>();
        let mut body = json!({"contents": contents});
        if !system.is_empty() {
            body["systemInstruction"] = json!({"parts":[{"text":system.join("\n\n")}]});
        }
        if !tools.is_empty() {
            body["tools"] = json!([{"functionDeclarations":tools}]);
        }

        let response = client.post(url).json(&body).send().await?;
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
                            Some(Ok(chunk)) => buffer.push_str(&String::from_utf8_lossy(&chunk)),
                            Some(Err(error)) => return Some((Err(error.into()), (bytes, buffer))),
                            None => {
                                if buffer.is_empty() {
                                    return None;
                                }
                                let event = std::mem::take(&mut buffer);
                                if let Some(usage) = parse_usage_event(&event)
                                    && let Ok(mut guard) = usage_tracker.lock()
                                {
                                    *guard = Some(usage);
                                }
                                return parse_content_event(&event)
                                    .map(|text| (Ok(text), (bytes, buffer)));
                            }
                        }
                        let mut output = String::new();
                        while let Some(position) = buffer.find("\n\n") {
                            let event = buffer[..position].to_owned();
                            buffer.drain(..position + 2);
                            if let Some(usage) = parse_usage_event(&event)
                                && let Ok(mut guard) = usage_tracker.lock()
                            {
                                *guard = Some(usage);
                            }
                            if let Some(text) = parse_content_event(&event) {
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
    use super::{parse_content_event, parse_usage_event};
    use serde_json::Value;

    #[test]
    fn parses_gemini_usage_metadata() {
        let usage = parse_usage_event(
            "data: {\"usageMetadata\":{\"promptTokenCount\":80,\"candidatesTokenCount\":25,\"totalTokenCount\":105}}",
        )
        .unwrap();
        assert_eq!(usage.prompt_tokens, 80);
        assert_eq!(usage.completion_tokens, 25);
        assert_eq!(usage.total_tokens, 105);
    }

    #[test]
    fn counts_thinking_as_output_and_reports_cached_input() {
        let usage = parse_usage_event(
            "data: {\"usageMetadata\":{\"promptTokenCount\":80,\"cachedContentTokenCount\":60,\"candidatesTokenCount\":25,\"thoughtsTokenCount\":40,\"totalTokenCount\":145}}",
        )
        .unwrap();
        assert_eq!(usage.prompt_tokens, 80);
        assert_eq!(usage.cache_read_tokens, 60);
        assert_eq!(usage.completion_tokens, 65);
    }

    #[test]
    fn converts_gemini_function_calls_into_luma_actions() {
        let action: Value = serde_json::from_str(&parse_content_event(
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"functionCall\":{\"name\":\"read_file\",\"args\":{\"path\":\"src/main.rs\"}}}]}}]}",
        ).unwrap()).unwrap();
        assert_eq!(action["type"], "tool");
        assert_eq!(action["name"], "read_file");
        assert_eq!(action["input"]["path"], "src/main.rs");
    }
}
