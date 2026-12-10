//! Runs event sources inside the gateway: one file watcher per enabled
//! workspace source, and a loopback listener while any webhook source is
//! enabled. Sources are re-read from the runtime every few seconds, so ones
//! added in any client start without restarting the gateway.

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use notify_debouncer_full::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{Config, DebounceEventResult, Debouncer, NoCache, new_debouncer_opt};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::event_sources::{
    EventSourceRecord, MAX_WEBHOOK_BYTES, Observed, SourceKind, WebhookOutcome, scan_workspace,
    webhook_port,
};
use crate::runtime::RuntimeStore;

const RECONCILE_EVERY: Duration = Duration::from_secs(5);
/// Changes are recorded once a folder has been quiet this long…
const QUIET: Duration = Duration::from_secs(3);
/// …and no more often than this per source.
const MIN_INTERVAL: Duration = Duration::from_secs(10);
const WEBHOOKS_PER_MINUTE: usize = 60;

type Changes = mpsc::UnboundedSender<(String, Vec<PathBuf>)>;

struct Watch {
    _debouncer: Debouncer<RecommendedWatcher, NoCache>,
    pending: BTreeSet<PathBuf>,
    last_change: Option<Instant>,
    last_flush: Option<Instant>,
}

pub async fn run(store: RuntimeStore, shutdown: CancellationToken) {
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let mut watches: HashMap<String, Watch> = HashMap::new();
    let mut webhooks: Option<CancellationToken> = None;
    let mut bind_error: Option<String> = None;
    let mut reconcile = tokio::time::interval(RECONCILE_EVERY);
    let mut flush = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            _ = shutdown.cancelled() => break,
            _ = reconcile.tick() => {
                if let Err(error) = reconcile_watches(&store, &mut watches, &sender).await {
                    tracing::warn!(%error, "could not update workspace watchers");
                }
                reconcile_webhooks(&store, &mut webhooks, &mut bind_error, &shutdown).await;
            }
            Some((id, paths)) = receiver.recv() => {
                if let Some(watch) = watches.get_mut(&id) {
                    watch.pending.extend(paths);
                    watch.last_change = Some(Instant::now());
                }
            }
            _ = flush.tick() => flush_due(&store, &mut watches).await,
        }
    }
    if let Some(stop) = webhooks {
        stop.cancel();
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work).await?
}

async fn reconcile_watches(
    store: &RuntimeStore,
    watches: &mut HashMap<String, Watch>,
    sender: &Changes,
) -> Result<()> {
    let wanted = {
        let store = store.clone();
        blocking(move || store.list_event_sources(None)).await?
    }
    .into_iter()
    .filter(|source| {
        source.kind == SourceKind::Workspace && source.enabled && source.error.is_none()
    })
    .collect::<Vec<_>>();
    watches.retain(|id, _| wanted.iter().any(|source| &source.id == id));
    for source in wanted {
        if watches.contains_key(&source.id) {
            continue;
        }
        match start_watch(store, &source, sender).await {
            Ok(watch) => {
                watches.insert(source.id.clone(), watch);
            }
            Err(error) => {
                tracing::warn!(source = %source.id, %error, "could not watch workspace");
                let store = store.clone();
                let message = error.to_string();
                blocking(move || store.set_event_source_error(&source.id, Some(&message))).await?;
            }
        }
    }
    Ok(())
}

/// Watch first, then scan: a change made during the scan is then seen by
/// both, which is harmless, rather than by neither.
async fn start_watch(
    store: &RuntimeStore,
    source: &EventSourceRecord,
    sender: &Changes,
) -> Result<Watch> {
    let root = PathBuf::from(source.workspace.clone().unwrap_or_default());
    let id = source.id.clone();
    let sender = sender.clone();
    let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
        Config::default().with_timeout(Duration::from_secs(2)),
        move |result: DebounceEventResult| {
            if let Ok(events) = result {
                let paths = events
                    .into_iter()
                    .flat_map(|event| event.event.paths)
                    .collect::<Vec<_>>();
                if !paths.is_empty() {
                    let _ = sender.send((id.clone(), paths));
                }
            }
        },
        NoCache,
    )?;
    debouncer.watch(&root, RecursiveMode::Recursive)?;
    let store = store.clone();
    let source = source.clone();
    blocking(move || {
        let files = scan_workspace(&root)?;
        if let Some(event) = store.apply_workspace_changes(&source, Observed::Scan(files))? {
            tracing::info!(source = %source.id, sequence = event.sequence, "recorded changes made while not watching");
        }
        Ok(())
    })
    .await?;
    Ok(Watch {
        _debouncer: debouncer,
        pending: BTreeSet::new(),
        last_change: None,
        last_flush: None,
    })
}

async fn flush_due(store: &RuntimeStore, watches: &mut HashMap<String, Watch>) {
    let now = Instant::now();
    let due = watches
        .iter_mut()
        .filter(|(_, watch)| {
            !watch.pending.is_empty()
                && watch
                    .last_change
                    .is_some_and(|at| now.duration_since(at) >= QUIET)
                && watch
                    .last_flush
                    .is_none_or(|at| now.duration_since(at) >= MIN_INTERVAL)
        })
        .map(|(id, watch)| {
            watch.last_flush = Some(now);
            (id.clone(), std::mem::take(&mut watch.pending))
        })
        .collect::<Vec<_>>();
    for (id, paths) in due {
        let store = store.clone();
        let source_id = id.clone();
        let result = blocking(move || {
            let Some(source) = store.get_event_source(&source_id)? else {
                return Ok(());
            };
            if let Err(error) =
                store.apply_workspace_changes(&source, Observed::Paths(paths.into_iter().collect()))
            {
                store.set_event_source_error(&source_id, Some(&error.to_string()))?;
                return Err(error);
            }
            Ok(())
        })
        .await;
        if let Err(error) = result {
            tracing::warn!(source = %id, %error, "stopped watching workspace");
            watches.remove(&id);
        }
    }
}

async fn reconcile_webhooks(
    store: &RuntimeStore,
    running: &mut Option<CancellationToken>,
    bind_error: &mut Option<String>,
    shutdown: &CancellationToken,
) {
    let wanted = {
        let store = store.clone();
        blocking(move || store.list_event_sources(None))
            .await
            .map(|sources| {
                sources
                    .iter()
                    .any(|source| source.kind == SourceKind::Webhook && source.enabled)
            })
            .unwrap_or(false)
    };
    match (wanted, running.as_ref()) {
        (true, None) => {
            let port = webhook_port();
            match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                Ok(listener) => {
                    let stop = shutdown.child_token();
                    tokio::spawn(serve_webhooks(listener, store.clone(), port, stop.clone()));
                    tracing::info!(port, "webhook listener started");
                    *running = Some(stop);
                    *bind_error = None;
                }
                Err(error) => {
                    let message = error.to_string();
                    if bind_error.as_deref() != Some(&message) {
                        tracing::warn!(port, %message, "could not start the webhook listener");
                        *bind_error = Some(message);
                    }
                }
            }
        }
        (false, Some(stop)) => {
            stop.cancel();
            *running = None;
        }
        _ => {}
    }
}

#[derive(Clone)]
struct Hooks {
    store: RuntimeStore,
    port: u16,
    recent: Arc<Mutex<HashMap<String, Vec<Instant>>>>,
}

pub(crate) async fn serve_webhooks(
    listener: tokio::net::TcpListener,
    store: RuntimeStore,
    port: u16,
    stop: CancellationToken,
) {
    let app = Router::new()
        .route("/hooks/{id}", post(receive))
        .layer(DefaultBodyLimit::max(MAX_WEBHOOK_BYTES))
        .with_state(Hooks {
            store,
            port,
            recent: Arc::default(),
        });
    if let Err(error) = axum::serve(listener, app)
        .with_graceful_shutdown(stop.cancelled_owned())
        .await
    {
        tracing::warn!(%error, "webhook listener stopped");
    }
}

fn reply(status: StatusCode, body: serde_json::Value) -> Response {
    (status, Json(body)).into_response()
}

fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

async fn receive(
    State(hooks): State<Hooks>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    // Only local senders: a page in a browser could otherwise reach this
    // port, and DNS rebinding could make it look same-origin.
    let host = header_text(&headers, header::HOST.as_str()).unwrap_or_default();
    if host != format!("127.0.0.1:{}", hooks.port) && host != format!("localhost:{}", hooks.port) {
        return reply(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "send webhooks to 127.0.0.1" }),
        );
    }
    if headers.contains_key(header::ORIGIN) {
        return reply(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "browsers can't deliver webhooks" }),
        );
    }
    let token = header_text(&headers, header::AUTHORIZATION.as_str())
        .and_then(|value| value.strip_prefix("Bearer "))
        .or_else(|| header_text(&headers, "x-luma-token"))
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    if token.is_empty() {
        return reply(
            StatusCode::UNAUTHORIZED,
            serde_json::json!({ "error": "missing token" }),
        );
    }
    {
        let mut recent = hooks
            .recent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if recent.len() > 1_000 {
            recent.clear();
        }
        let now = Instant::now();
        let times = recent.entry(id.clone()).or_default();
        times.retain(|at| now.duration_since(*at) < Duration::from_secs(60));
        if times.len() >= WEBHOOKS_PER_MINUTE {
            return reply(
                StatusCode::TOO_MANY_REQUESTS,
                serde_json::json!({ "error": "too many deliveries; try again in a minute" }),
            );
        }
        times.push(now);
    }
    let content_type = header_text(&headers, header::CONTENT_TYPE.as_str()).map(str::to_owned);
    let delivery_key = header_text(&headers, "idempotency-key")
        .or_else(|| header_text(&headers, "x-github-delivery"))
        .map(str::to_owned);
    let store = hooks.store.clone();
    let outcome = blocking(move || {
        store.record_webhook(
            &id,
            &token,
            content_type.as_deref(),
            &body,
            delivery_key.as_deref(),
        )
    })
    .await;
    match outcome {
        Ok(WebhookOutcome::Accepted { .. }) => reply(
            StatusCode::ACCEPTED,
            serde_json::json!({ "accepted": true }),
        ),
        Ok(WebhookOutcome::Duplicate) => reply(
            StatusCode::OK,
            serde_json::json!({ "accepted": true, "duplicate": true }),
        ),
        Ok(WebhookOutcome::Unauthorized) => reply(
            StatusCode::UNAUTHORIZED,
            serde_json::json!({ "error": "unknown source or wrong token" }),
        ),
        Ok(WebhookOutcome::Disabled) => reply(
            StatusCode::CONFLICT,
            serde_json::json!({ "error": "this source is turned off" }),
        ),
        Ok(WebhookOutcome::Unsupported) => reply(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            serde_json::json!({ "error": "the body must be UTF-8 text or JSON" }),
        ),
        Ok(WebhookOutcome::TooLarge) => reply(
            StatusCode::PAYLOAD_TOO_LARGE,
            serde_json::json!({ "error": "the body is larger than 256 KB" }),
        ),
        Err(error) => {
            tracing::warn!(%error, "could not record webhook");
            reply(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "could not record the delivery" }),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{AgentConfiguration, AgentKind};

    #[tokio::test]
    async fn the_webhook_listener_accepts_only_authenticated_local_deliveries() {
        let store = RuntimeStore::open_in_memory_for_tests();
        let agent = store
            .create_agent(
                "Hooks",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        let created = store
            .create_event_source(&agent.id, SourceKind::Webhook, "CI", None)
            .unwrap();
        let token = created.token.unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let stop = CancellationToken::new();
        tokio::spawn(serve_webhooks(listener, store.clone(), port, stop.clone()));
        let client = reqwest::Client::new();
        let url = format!("http://127.0.0.1:{port}/hooks/{}", created.source.id);
        let send = |builder: reqwest::RequestBuilder| async move {
            builder.send().await.unwrap().status().as_u16()
        };

        assert_eq!(send(client.post(&url).body("{}")).await, 401);
        assert_eq!(
            send(client.post(&url).bearer_auth("nope").body("{}")).await,
            401
        );
        assert_eq!(
            send(
                client
                    .post(&url)
                    .bearer_auth(&token)
                    .header("origin", "https://evil.example")
                    .body("{}")
            )
            .await,
            403
        );
        assert_eq!(
            send(
                client
                    .post(&url)
                    .bearer_auth(&token)
                    .header("host", "attacker.example")
                    .body("{}")
            )
            .await,
            403
        );
        assert_eq!(
            send(
                client
                    .post(&url)
                    .bearer_auth(&token)
                    .body(vec![b'x'; MAX_WEBHOOK_BYTES + 1])
            )
            .await,
            413
        );
        let delivered = |key: &'static str| {
            client
                .post(&url)
                .bearer_auth(&token)
                .header("content-type", "application/json")
                .header("idempotency-key", key)
                .body(r#"{"build":"red"}"#)
        };
        assert_eq!(send(delivered("k1")).await, 202);
        assert_eq!(send(delivered("k1")).await, 200);
        let events = store
            .events_since(0, 100)
            .unwrap()
            .into_iter()
            .filter(|event| event.event_type == crate::event_sources::WEBHOOK_RECEIVED)
            .collect::<Vec<_>>();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].payload["body"]["build"], "red");
        stop.cancel();
    }
}
