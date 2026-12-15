use anyhow::{Result, anyhow};
use async_trait::async_trait;
use futures_util::StreamExt;
use reqwest::Client;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use tracing::{debug, error, info};

use std::sync::{Arc, Mutex};

use crate::{
    context::MessageRole,
    model::{CompletionRequest, Model, ModelStream, ToolDefinition, Usage},
};

#[derive(Clone)]
pub struct OpenAICompatibleModel {
    client: Client,
    endpoint: String,
    model: String,
    api_key: Option<String>,
    usage: Arc<Mutex<Option<Usage>>>,
    usage_option_rejected: Arc<AtomicBool>,
}

impl OpenAICompatibleModel {
    pub fn new(
        endpoint: impl Into<String>,
        model: impl Into<String>,
        api_key: Option<String>,
    ) -> Self {
        let endpoint = normalize_endpoint(&endpoint.into());

        Self {
            client: Client::new(),
            endpoint,
            model: model.into(),
            api_key,
            usage: Arc::new(Mutex::new(None)),
            usage_option_rejected: Arc::new(AtomicBool::new(false)),
        }
    }

    async fn send(&self, body: &ChatRequest) -> Result<reqwest::Response> {
        let mut request = self.client.post(&self.endpoint).json(body);

        if let Some(key) = &self.api_key
            && !key.trim().is_empty()
        {
            request = request.bearer_auth(key);
        }

        request
            .send()
            .await
            .map_err(|error| anyhow!("Failed to connect to model provider: {error}"))
    }
}

fn normalize_endpoint(endpoint: &str) -> String {
    let mut endpoint = endpoint.trim().trim_end_matches('/').to_string();

    if endpoint.ends_with("/chat/completions") {
        return endpoint;
    }

    if endpoint.ends_with("/models") {
        endpoint.truncate(endpoint.len() - "/models".len());
        endpoint = endpoint.trim_end_matches('/').to_string();
    }

    format!("{endpoint}/chat/completions")
}

#[derive(Serialize)]
struct ChatRequest {
    model: String,
    messages: Vec<ApiMessage>,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    stream_options: Option<StreamOptions>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tools: Vec<ApiTool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_choice: Option<&'static str>,
}

#[derive(Serialize)]
struct ApiTool {
    #[serde(rename = "type")]
    kind: &'static str,
    function: ApiFunction,
}

#[derive(Serialize)]
struct ApiFunction {
    name: String,
    description: String,
    parameters: Value,
}

fn api_tools(tools: Vec<ToolDefinition>) -> Vec<ApiTool> {
    tools
        .into_iter()
        .map(|tool| ApiTool {
            kind: "function",
            function: ApiFunction {
                name: tool.name,
                description: tool.description,
                parameters: tool.input_schema,
            },
        })
        .collect()
}

#[derive(Serialize, Clone, Copy)]
struct StreamOptions {
    include_usage: bool,
}

#[derive(Serialize)]
struct ApiMessage {
    role: String,
    content: String,
}

fn parse_sse_event(event: &str) -> Option<String> {
    for line in event.lines() {
        let line = line.trim();

        if !line.starts_with("data:") {
            continue;
        }

        let data = line.trim_start_matches("data:").trim();

        if data.is_empty() || data == "[DONE]" {
            continue;
        }

        let json: Value = match serde_json::from_str(data) {
            Ok(value) => value,
            Err(_) => continue,
        };

        // Standard OpenAI-compatible response:
        //
        // {
        //   "choices": [
        //     {
        //       "delta": {
        //         "content": "Hello"
        //       }
        //     }
        //   ]
        // }
        if let Some(text) = json["choices"]
            .get(0)
            .and_then(|choice| choice["delta"]["content"].as_str())
        {
            return Some(text.to_string());
        }

        // Some providers may return the complete message
        // in a streaming response.
        if let Some(text) = json["choices"]
            .get(0)
            .and_then(|choice| choice["message"]["content"].as_str())
        {
            return Some(text.to_string());
        }

        // Ollama's OpenAI-compatible streaming format.
        if let Some(text) = json["message"]["content"].as_str() {
            return Some(text.to_string());
        }

        // Some compatible APIs use:
        //
        // {
        //   "response": "Hello"
        // }
        if let Some(text) = json["response"].as_str() {
            return Some(text.to_string());
        }
    }

    None
}

fn collect_tool_call_deltas(event: &str, calls: &mut BTreeMap<usize, (String, String)>) {
    for line in event.lines().map(str::trim) {
        let Some(data) = line.strip_prefix("data:").map(str::trim) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        let Some(items) = value["choices"][0]["delta"]["tool_calls"]
            .as_array()
            .or_else(|| value["choices"][0]["message"]["tool_calls"].as_array())
        else {
            continue;
        };
        for item in items {
            let index = item["index"].as_u64().unwrap_or(0) as usize;
            let entry = calls.entry(index).or_default();
            if let Some(name) = item["function"]["name"].as_str() {
                entry.0.push_str(name);
            }
            if let Some(arguments) = item["function"]["arguments"].as_str() {
                entry.1.push_str(arguments);
            }
        }
    }
}

fn finish_tool_calls(calls: &mut BTreeMap<usize, (String, String)>) -> Option<String> {
    let (_, (name, arguments)) = calls.first_key_value()?;
    let input: Value =
        serde_json::from_str(arguments).unwrap_or_else(|_| Value::String(arguments.clone()));
    let response = json!({"type":"tool", "name":name, "input":input}).to_string();
    calls.clear();
    Some(response)
}

/// Extract token usage from an SSE event, if present.
fn parse_usage_event(event: &str) -> Option<Usage> {
    for line in event.lines() {
        let line = line.trim();

        if !line.starts_with("data:") {
            continue;
        }

        let data = line.trim_start_matches("data:").trim();

        if data.is_empty() || data == "[DONE]" {
            continue;
        }

        let json: Value = match serde_json::from_str(data) {
            Ok(value) => value,
            Err(_) => continue,
        };

        // OpenAI-style usage object:
        //
        // {
        //   "usage": {
        //     "prompt_tokens": 10,
        //     "completion_tokens": 20,
        //     "total_tokens": 30
        //   }
        // }
        if let Some(usage) = json.get("usage") {
            let prompt_tokens = usage["prompt_tokens"].as_u64().unwrap_or(0);
            let completion_tokens = usage["completion_tokens"].as_u64().unwrap_or(0);
            let total_tokens = usage["total_tokens"].as_u64().unwrap_or(0);

            if prompt_tokens > 0 || completion_tokens > 0 || total_tokens > 0 {
                return Some(Usage {
                    prompt_tokens,
                    cache_read_tokens: usage["prompt_tokens_details"]["cached_tokens"]
                        .as_u64()
                        .unwrap_or(0),
                    cache_write_tokens: usage["prompt_tokens_details"]["cache_write_tokens"]
                        .as_u64()
                        .unwrap_or(0),
                    completion_tokens,
                    total_tokens,
                });
            }
        }
    }

    None
}

#[async_trait]
impl Model for OpenAICompatibleModel {
    async fn stream(&self, request: CompletionRequest) -> Result<ModelStream> {
        // Usage belongs to one completion. Do not leak previous counters when
        // a compatible provider omits usage in the current response.
        if let Ok(mut usage) = self.usage.lock() {
            *usage = None;
        }
        let tools = api_tools(request.tools);
        let messages = request
            .messages
            .into_iter()
            .map(|message| ApiMessage {
                role: match message.role {
                    MessageRole::System => "system",
                    MessageRole::User => "user",
                    MessageRole::Assistant => "assistant",

                    // Observations are fed back to the model as user
                    // messages so the model can reason over tool results.
                    MessageRole::Observation => "user",
                }
                .to_string(),

                content: message.content,
            })
            .collect();

        let mut body = ChatRequest {
            model: self.model.clone(),
            messages,
            stream: true,
            stream_options: (!self.usage_option_rejected.load(Ordering::Relaxed)).then_some(
                StreamOptions {
                    include_usage: true,
                },
            ),
            tool_choice: (!tools.is_empty()).then_some("auto"),
            tools,
        };

        let mut response = self.send(&body).await?;

        // Some compatible servers reject unknown fields, not always by name.
        // Retry once without the option, and remember only if that fixes it.
        if body.stream_options.is_some() && matches!(response.status().as_u16(), 400 | 422) {
            body.stream_options = None;
            response = self.send(&body).await?;
            if response.status().is_success() {
                self.usage_option_rejected.store(true, Ordering::Relaxed);
            }
        }

        let status = response.status();

        debug!(
            status = %status,
            "Model provider responded"
        );

        if !status.is_success() {
            let body = response
                .text()
                .await
                .unwrap_or_else(|_| "<unable to read response>".to_string());

            error!(
                status = %status,
                body = %body,
                "Model provider returned an error"
            );

            return Err(anyhow!("Model provider returned HTTP {status}\n\n{body}"));
        }

        info!(
            status = %status,
            model = %self.model,
            "Model request successful"
        );

        let byte_stream = response.bytes_stream();

        let usage_tracker = self.usage.clone();

        // SSE events are separated by a blank line.
        //
        // Network chunks are NOT guaranteed to line up with SSE events,
        // so we keep a buffer between chunks.
        let stream = futures_util::stream::unfold(
            (
                byte_stream,
                String::new(),
                BTreeMap::<usize, (String, String)>::new(),
            ),
            move |(mut byte_stream, mut buffer, mut tool_calls)| {
                let usage_tracker = usage_tracker.clone();
                async move {
                    loop {
                        match byte_stream.next().await {
                            Some(Ok(bytes)) => {
                                buffer.push_str(&String::from_utf8_lossy(&bytes));

                                let mut output = String::new();

                                // Process complete SSE events.
                                while let Some(position) = buffer.find("\n\n") {
                                    let event = buffer[..position].to_string();

                                    buffer.drain(..position + 2);

                                    if let Some(usage) = parse_usage_event(&event)
                                        && let Ok(mut guard) = usage_tracker.lock()
                                    {
                                        *guard = Some(usage);
                                    }

                                    collect_tool_call_deltas(&event, &mut tool_calls);

                                    if let Some(text) = parse_sse_event(&event) {
                                        output.push_str(&text);
                                    }
                                }

                                if !output.is_empty() {
                                    return Some((Ok(output), (byte_stream, buffer, tool_calls)));
                                }

                                // We received only a partial event.
                                // Keep buffering.
                            }

                            Some(Err(error)) => {
                                return Some((
                                    Err(error.into()),
                                    (byte_stream, buffer, tool_calls),
                                ));
                            }

                            None => {
                                // Process a final event that may not have
                                // ended with \n\n.
                                if let Some(usage) = parse_usage_event(&buffer)
                                    && let Ok(mut guard) = usage_tracker.lock()
                                {
                                    *guard = Some(usage);
                                }

                                let mut output = parse_sse_event(&buffer).unwrap_or_default();
                                collect_tool_call_deltas(&buffer, &mut tool_calls);
                                if output.is_empty()
                                    && let Some(tool_action) = finish_tool_calls(&mut tool_calls)
                                {
                                    output = tool_action;
                                }

                                if !output.is_empty() {
                                    buffer.clear();

                                    return Some((Ok(output), (byte_stream, buffer, tool_calls)));
                                }

                                return None;
                            }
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
mod usage_tests {
    use super::*;
    use axum::{Router, http::StatusCode, routing::post};
    use futures_util::StreamExt;
    use std::sync::{Arc, Mutex};

    const REPLY: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}],\"usage\":null}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":90,\"completion_tokens\":7,\"total_tokens\":97,\"prompt_tokens_details\":{\"cached_tokens\":64,\"cache_write_tokens\":8}}}\n\ndata: [DONE]\n\n";

    /// Serve a provider that records each request body. A strict provider
    /// rejects `stream_options`.
    async fn provider(strict: bool) -> (OpenAICompatibleModel, Arc<Mutex<Vec<Value>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let record = seen.clone();
        let app = Router::new().route(
            "/v1/chat/completions",
            post(move |body: String| {
                let record = record.clone();
                async move {
                    let body: Value = serde_json::from_str(&body).unwrap();
                    let rejected = strict && body.get("stream_options").is_some();
                    record.lock().unwrap().push(body);
                    if rejected {
                        (StatusCode::BAD_REQUEST, "unknown field: stream_options")
                    } else {
                        (StatusCode::OK, REPLY)
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let model = OpenAICompatibleModel::new(
            format!("http://{address}/v1"),
            "test-model".to_string(),
            None,
        );
        (model, seen)
    }

    async fn run(model: &OpenAICompatibleModel) -> String {
        let mut stream = model
            .stream(CompletionRequest {
                messages: vec![],
                tools: vec![],
            })
            .await
            .unwrap();
        let mut text = String::new();
        while let Some(chunk) = stream.next().await {
            text.push_str(&chunk.unwrap());
        }
        text
    }

    #[tokio::test]
    async fn asks_for_usage_and_reads_cached_tokens() {
        let (model, seen) = provider(false).await;
        assert_eq!(run(&model).await, "hi");
        assert_eq!(
            seen.lock().unwrap()[0]["stream_options"]["include_usage"],
            true
        );
        let usage = model.usage().unwrap();
        assert_eq!(usage.prompt_tokens, 90);
        assert_eq!(usage.completion_tokens, 7);
        assert_eq!(usage.cache_read_tokens, 64);
        assert_eq!(usage.cache_write_tokens, 8);
    }

    #[tokio::test]
    async fn retries_without_usage_option_when_the_provider_rejects_it() {
        let (model, seen) = provider(true).await;
        assert_eq!(run(&model).await, "hi");
        assert_eq!(run(&model).await, "hi");
        let seen = seen.lock().unwrap();
        // Rejected once, then remembered for later calls.
        assert_eq!(seen.len(), 3);
        assert!(seen[2].get("stream_options").is_none());
    }
}

#[cfg(test)]
mod native_tool_tests {
    use super::{ToolDefinition, api_tools, collect_tool_call_deltas, finish_tool_calls};
    use serde_json::{Value, json};
    use std::collections::BTreeMap;

    #[test]
    fn maps_luma_tools_to_openai_function_definitions() {
        let tools = api_tools(vec![ToolDefinition {
            name: "read_file".into(),
            description: "Read a file".into(),
            input_schema: json!({"type":"object", "properties":{"path":{"type":"string"}}}),
        }]);
        let value = serde_json::to_value(&tools).unwrap();
        assert_eq!(value[0]["type"], "function");
        assert_eq!(value[0]["function"]["name"], "read_file");
        assert_eq!(
            value[0]["function"]["parameters"]["properties"]["path"]["type"],
            "string"
        );
    }

    #[test]
    fn assembles_fragmented_openai_tool_calls_into_luma_actions() {
        let mut calls = BTreeMap::new();
        collect_tool_call_deltas(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_","arguments":"{\"path\":\""}}]}}]}"#,
            &mut calls,
        );
        collect_tool_call_deltas(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"src/main.rs\"}"}}]}}]}"#,
            &mut calls,
        );
        let action: Value = serde_json::from_str(&finish_tool_calls(&mut calls).unwrap()).unwrap();
        assert_eq!(action["type"], "tool");
        assert_eq!(action["name"], "read_file");
        assert_eq!(action["input"]["path"], "src/main.rs");
    }
}
