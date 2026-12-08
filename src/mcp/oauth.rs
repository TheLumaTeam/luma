//! OAuth sign-in for remote (HTTP) MCP servers, following the MCP
//! authorization spec: protected resource metadata (RFC 9728), authorization
//! server metadata (RFC 8414 and OpenID Connect discovery), dynamic client
//! registration (RFC 7591), the authorization code flow with PKCE (S256) on a
//! loopback redirect (RFC 8252), and resource indicators (RFC 8707).
//!
//! Grants are stored per server under `mcp/oauth/<id>.json`, readable only by
//! the user, and refreshed shortly before they expire.

use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::McpServerConfig;
use super::manager::{set_private_permissions, validate_server_id};

const CLIENT_NAME: &str = "Luma";
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
/// How long the browser sign-in may take before Luma gives up waiting.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// Refresh this long before the access token expires.
const REFRESH_MARGIN_SECONDS: i64 = 60;
const MAX_METADATA_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredGrant {
    resource: String,
    token_endpoint: String,
    client_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_secret: Option<String>,
    access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    /// Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    scope: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AuthServer {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
}

fn grants_dir() -> PathBuf {
    crate::config::config_dir().join("mcp").join("oauth")
}

fn grant_path(id: &str) -> Result<PathBuf> {
    validate_server_id(id)?;
    Ok(grants_dir().join(format!("{id}.json")))
}

fn load_grant(id: &str) -> Result<Option<StoredGrant>> {
    let path = grant_path(id)?;
    if !path.is_file() {
        return Ok(None);
    }
    let content =
        fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    Ok(Some(
        serde_json::from_str(&content).context("parsing the saved MCP sign-in")?,
    ))
}

fn save_grant(id: &str, grant: &StoredGrant) -> Result<()> {
    use std::io::Write;
    let dir = grants_dir();
    create_private_dir(&dir)?;
    let path = grant_path(id)?;
    let temporary = dir.join(format!("{id}.json.tmp"));
    // Left over from an interrupted save; it may have wider permissions.
    if temporary.exists() {
        fs::remove_file(&temporary)?;
    }
    // Created private, so the token is never readable by others, even briefly.
    let mut file = private_file_options()
        .open(&temporary)
        .with_context(|| format!("creating {}", temporary.display()))?;
    file.write_all(&serde_json::to_vec_pretty(grant)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, &path)?;
    set_private_permissions(&path)?;
    Ok(())
}

#[cfg(unix)]
fn create_private_dir(dir: &std::path::Path) -> Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn create_private_dir(dir: &std::path::Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    Ok(())
}

fn private_file_options() -> fs::OpenOptions {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}

pub fn is_signed_in(id: &str) -> bool {
    grant_path(id).is_ok_and(|path| path.is_file())
}

/// Forgets the saved sign-in. Returns whether there was one.
pub fn sign_out(id: &str) -> Result<bool> {
    let path = grant_path(id)?;
    if !path.is_file() {
        return Ok(false);
    }
    fs::remove_file(&path).with_context(|| format!("removing {}", path.display()))?;
    Ok(true)
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn is_loopback(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// Whether a server's URL is on this computer. Only then may its sign-in
/// metadata point at this computer too; a remote server must not be able to
/// steer Luma at local services.
fn is_local_server(server_url: &str) -> bool {
    Url::parse(server_url).is_ok_and(|url| is_loopback(&url))
}

/// Whether a URL from server metadata is safe to contact or open: HTTPS to
/// another computer, or anything on this computer when the MCP server itself
/// is local (`local`), with no credentials in it.
fn is_web_url(url: &Url, local: bool) -> bool {
    let allowed = if is_loopback(url) {
        local && matches!(url.scheme(), "http" | "https")
    } else {
        url.scheme() == "https"
    };
    allowed && url.username().is_empty() && url.password().is_none()
}

fn web_url(value: &str, what: &str, local: bool) -> Result<Url> {
    let url =
        Url::parse(value).with_context(|| format!("the server's {what} is not a valid URL"))?;
    if !is_web_url(&url, local) {
        bail!("the server's {what} must use HTTPS and must not point at this computer");
    }
    Ok(url)
}

/// For metadata: follows a few redirects, but only to safe URLs.
fn http(local: bool) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 5 {
                attempt.error("too many redirects")
            } else if is_web_url(attempt.url(), local) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?)
}

/// For requests that carry codes, secrets or tokens: never redirected.
fn http_direct() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

/// Compares URLs as identifiers, ignoring a trailing slash.
fn same_url(left: &str, right: &str) -> bool {
    left.trim_end_matches('/') == right.trim_end_matches('/')
}

/// The access token to send, refreshed first when it is about to expire.
/// `Ok(None)` means the server has no saved sign-in.
pub async fn access_token(server: &McpServerConfig) -> Result<Option<String>> {
    let Some(mut grant) = load_grant(&server.id)? else {
        return Ok(None);
    };
    // A sign-in belongs to the server it was made for. If the server's URL
    // has changed since, its token must not be sent to the new address.
    if !grant_is_for(&grant, server) {
        return Ok(None);
    }
    let local = is_local_server(&grant.resource);
    let expiring = grant
        .expires_at
        .is_some_and(|expires_at| expires_at - REFRESH_MARGIN_SECONDS <= now());
    if !expiring {
        return Ok(Some(grant.access_token));
    }
    let Some(refresh_token) = grant.refresh_token.clone() else {
        bail!(
            "Your sign-in to '{}' has expired. Sign in again.",
            server.name
        );
    };
    let mut form = vec![
        ("grant_type", "refresh_token".to_owned()),
        ("refresh_token", refresh_token),
        ("client_id", grant.client_id.clone()),
        ("resource", grant.resource.clone()),
    ];
    if let Some(secret) = &grant.client_secret {
        form.push(("client_secret", secret.clone()));
    }
    let tokens = request_tokens(&grant.token_endpoint, &form, local)
        .await
        .with_context(|| {
            format!(
                "Your sign-in to '{}' has expired. Sign in again.",
                server.name
            )
        })?;
    grant.access_token = tokens.access_token;
    if tokens.refresh_token.is_some() {
        grant.refresh_token = tokens.refresh_token;
    }
    grant.expires_at = tokens.expires_in.map(|seconds| now() + seconds);
    if tokens.scope.is_some() {
        grant.scope = tokens.scope;
    }
    save_grant(&server.id, &grant)?;
    Ok(Some(grant.access_token))
}

fn grant_is_for(grant: &StoredGrant, server: &McpServerConfig) -> bool {
    server.transport == super::McpTransport::Http
        && server
            .url
            .as_deref()
            .and_then(|url| canonical_resource(url).ok())
            .is_some_and(|url| same_url(&url, &grant.resource))
}

/// Runs the whole sign-in: discovers the authorization server, registers
/// Luma with it, opens the browser, waits for the redirect and saves the grant.
pub async fn sign_in(
    server: &McpServerConfig,
    open: impl FnOnce(&str) -> Result<()>,
) -> Result<()> {
    let grant = authorize(server, open).await?;
    // The user may have edited or removed the server while signing in.
    let now = super::McpManager.get(&server.id)?;
    if now.transport != server.transport || now.url != server.url {
        bail!(
            "'{}' changed while you were signing in. Sign in again.",
            server.name
        );
    }
    save_grant(&server.id, &grant)
}

async fn authorize(
    server: &McpServerConfig,
    open: impl FnOnce(&str) -> Result<()>,
) -> Result<StoredGrant> {
    let server_url = server
        .url
        .as_deref()
        .ok_or_else(|| anyhow!("Only remote MCP servers can be signed in to"))?;
    let resource = canonical_resource(server_url)?;
    let local = is_local_server(server_url);
    let client = http(local)?;

    let challenge = probe(&client, server_url).await?;
    let (issuer, scopes) =
        discover_resource(&client, server_url, &resource, challenge.as_ref(), local).await?;
    let metadata = discover_auth_server(&client, &issuer, local).await?;

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .context("opening a local port for the sign-in redirect")?;
    let redirect_uri = format!(
        "http://127.0.0.1:{}/callback",
        listener.local_addr()?.port()
    );

    let registration_endpoint = metadata.registration_endpoint.as_deref().ok_or_else(|| {
        anyhow!(
            "'{}' doesn't let new apps register, so Luma can't sign in to it. Add an access token as a header instead.",
            server.name
        )
    })?;
    let (client_id, client_secret) = register(registration_endpoint, &redirect_uri).await?;

    let verifier = random_token()?;
    let state = random_token()?;
    let mut authorize = Url::parse(&metadata.authorization_endpoint)
        .context("the authorization endpoint is not a valid URL")?;
    {
        let mut query = authorize.query_pairs_mut();
        query
            .append_pair("response_type", "code")
            .append_pair("client_id", &client_id)
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("code_challenge", &pkce_challenge(&verifier))
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", &state)
            .append_pair("resource", &resource);
        if let Some(scopes) = &scopes {
            query.append_pair("scope", scopes);
        }
    }
    open(authorize.as_str())?;

    let code = tokio::time::timeout(SIGN_IN_TIMEOUT, wait_for_code(listener, &state))
        .await
        .map_err(|_| anyhow!("Sign-in to '{}' timed out. Try again.", server.name))??;

    let mut form = vec![
        ("grant_type", "authorization_code".to_owned()),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", client_id.clone()),
        ("code_verifier", verifier),
        ("resource", resource.clone()),
    ];
    if let Some(secret) = &client_secret {
        form.push(("client_secret", secret.clone()));
    }
    let tokens = request_tokens(&metadata.token_endpoint, &form, local).await?;
    Ok(StoredGrant {
        resource,
        token_endpoint: metadata.token_endpoint,
        client_id,
        client_secret,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: tokens.expires_in.map(|seconds| now() + seconds),
        scope: tokens.scope.or(scopes),
    })
}

/// [`sign_in`] for callers without an async runtime, such as the CLI.
pub fn sign_in_blocking(
    server: McpServerConfig,
    open: impl FnOnce(&str) -> Result<()> + Send + 'static,
) -> Result<()> {
    super::client::run_async(async move { sign_in(&server, open).await })
}

/// The server URL as the token audience: no fragment, lowercase scheme and host.
fn canonical_resource(value: &str) -> Result<String> {
    let mut url = Url::parse(value).context("the MCP server URL is invalid")?;
    url.set_fragment(None);
    Ok(url.to_string())
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Challenge {
    resource_metadata: Option<String>,
    scope: Option<String>,
}

/// Parameters of a `WWW-Authenticate: Bearer ...` challenge.
fn parse_challenge(header: &str) -> Challenge {
    let mut challenge = Challenge::default();
    let rest = header.trim();
    let Some(rest) = rest
        .strip_prefix("Bearer")
        .or_else(|| rest.strip_prefix("bearer"))
    else {
        return challenge;
    };
    let mut chars = rest.chars().peekable();
    loop {
        while chars.peek().is_some_and(|c| c.is_whitespace() || *c == ',') {
            chars.next();
        }
        let name: String =
            std::iter::from_fn(|| chars.next_if(|c| *c != '=' && !c.is_whitespace())).collect();
        if name.is_empty() {
            break;
        }
        while chars.peek().is_some_and(|c| c.is_whitespace()) {
            chars.next();
        }
        if chars.next_if_eq(&'=').is_none() {
            continue;
        }
        while chars.peek().is_some_and(|c| c.is_whitespace()) {
            chars.next();
        }
        let value: String = if chars.next_if_eq(&'"').is_some() {
            let mut value = String::new();
            while let Some(c) = chars.next() {
                match c {
                    '\\' => value.extend(chars.next()),
                    '"' => break,
                    c => value.push(c),
                }
            }
            value
        } else {
            std::iter::from_fn(|| chars.next_if(|c| *c != ','))
                .collect::<String>()
                .trim()
                .to_owned()
        };
        match name.to_ascii_lowercase().as_str() {
            "resource_metadata" => challenge.resource_metadata = Some(value),
            "scope" => challenge.scope = Some(value),
            _ => {}
        }
    }
    challenge
}

/// Calls the server without a token to read its sign-in challenge.
async fn probe(client: &reqwest::Client, server_url: &str) -> Result<Option<Challenge>> {
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 0,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "luma", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let response = client
        .post(server_url)
        .header(
            reqwest::header::ACCEPT,
            "application/json, text/event-stream",
        )
        .json(&body)
        .send()
        .await
        .context("reaching the MCP server")?;
    if response.status() != reqwest::StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    Ok(response
        .headers()
        .get_all(reqwest::header::WWW_AUTHENTICATE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .map(parse_challenge)
        .find(|challenge| challenge.resource_metadata.is_some() || challenge.scope.is_some()))
}

/// Well-known protected resource metadata URLs, most specific first.
fn resource_metadata_urls(server_url: &str) -> Result<Vec<String>> {
    let url = Url::parse(server_url)?;
    let origin = url.origin().ascii_serialization();
    let path = url.path().trim_end_matches('/');
    let mut urls = Vec::new();
    if !path.is_empty() {
        urls.push(format!(
            "{origin}/.well-known/oauth-protected-resource{path}"
        ));
    }
    urls.push(format!("{origin}/.well-known/oauth-protected-resource"));
    Ok(urls)
}

/// Well-known authorization server metadata URLs, in the order the MCP spec gives.
fn auth_server_metadata_urls(issuer: &str) -> Result<Vec<String>> {
    let url = Url::parse(issuer).context("the authorization server URL is invalid")?;
    let origin = url.origin().ascii_serialization();
    let path = url.path().trim_end_matches('/');
    Ok(if path.is_empty() {
        vec![
            format!("{origin}/.well-known/oauth-authorization-server"),
            format!("{origin}/.well-known/openid-configuration"),
        ]
    } else {
        vec![
            format!("{origin}/.well-known/oauth-authorization-server{path}"),
            format!("{origin}/.well-known/openid-configuration{path}"),
            format!("{origin}{path}/.well-known/openid-configuration"),
        ]
    })
}

async fn get_json(client: &reqwest::Client, url: &str, local: bool) -> Result<Option<Value>> {
    web_url(url, "sign-in metadata URL", local)?;
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .with_context(|| format!("fetching {url}"))?;
    if !response.status().is_success() {
        return Ok(None);
    }
    let bytes = response.bytes().await?;
    if bytes.len() > MAX_METADATA_BYTES {
        bail!("{url} returned too much data");
    }
    Ok(serde_json::from_slice(&bytes).ok())
}

/// Finds the authorization server, and the scopes to ask for.
async fn discover_resource(
    client: &reqwest::Client,
    server_url: &str,
    resource: &str,
    challenge: Option<&Challenge>,
    local: bool,
) -> Result<(String, Option<String>)> {
    let mut candidates = Vec::new();
    if let Some(url) = challenge.and_then(|challenge| challenge.resource_metadata.clone()) {
        candidates.push(url);
    }
    candidates.extend(resource_metadata_urls(server_url)?);
    for url in candidates {
        let Some(metadata) = get_json(client, &url, local).await? else {
            continue;
        };
        let Some(issuer) = metadata
            .get("authorization_servers")
            .and_then(Value::as_array)
            .and_then(|servers| servers.iter().find_map(Value::as_str))
        else {
            continue;
        };
        // RFC 9728: metadata for another resource must not be used for this one.
        let described = metadata.get("resource").and_then(Value::as_str);
        if !described.is_some_and(|described| same_url(described, resource)) {
            bail!(
                "The server's sign-in metadata describes {}, not {resource}",
                described.unwrap_or("no resource")
            );
        }
        web_url(issuer, "authorization server", local)?;
        let scopes = challenge
            .and_then(|challenge| challenge.scope.clone())
            .or_else(|| {
                metadata
                    .get("scopes_supported")
                    .and_then(Value::as_array)
                    .map(|scopes| {
                        scopes
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .filter(|scopes| !scopes.is_empty())
            });
        return Ok((issuer.to_owned(), scopes));
    }
    // Servers built on the 2025-03-26 spec publish no resource metadata; their
    // own origin is the authorization server.
    let origin = Url::parse(server_url)?.origin().ascii_serialization();
    Ok((
        origin,
        challenge.and_then(|challenge| challenge.scope.clone()),
    ))
}

fn parse_auth_server(metadata: &Value, issuer: &str, local: bool) -> Result<AuthServer> {
    let text = |key: &str| metadata.get(key).and_then(Value::as_str).map(str::to_owned);
    // RFC 8414: the metadata must be for the server it was fetched for.
    if !text("issuer").is_some_and(|found| same_url(&found, issuer)) {
        bail!("The sign-in metadata at {issuer} is for a different server");
    }
    for key in [
        "authorization_endpoint",
        "token_endpoint",
        "registration_endpoint",
    ] {
        if let Some(url) = text(key) {
            web_url(&url, &key.replace('_', " "), local)?;
        }
    }
    let methods = metadata
        .get("code_challenge_methods_supported")
        .and_then(Value::as_array)
        .map(|methods| methods.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        .unwrap_or_default();
    if !methods.contains(&"S256") {
        bail!("The server's sign-in doesn't support PKCE, which Luma requires to sign in safely");
    }
    Ok(AuthServer {
        authorization_endpoint: text("authorization_endpoint").ok_or_else(|| {
            anyhow!("The server's sign-in metadata has no authorization endpoint")
        })?,
        token_endpoint: text("token_endpoint")
            .ok_or_else(|| anyhow!("The server's sign-in metadata has no token endpoint"))?,
        registration_endpoint: text("registration_endpoint"),
    })
}

async fn discover_auth_server(
    client: &reqwest::Client,
    issuer: &str,
    local: bool,
) -> Result<AuthServer> {
    for url in auth_server_metadata_urls(issuer)? {
        if let Some(metadata) = get_json(client, &url, local).await? {
            return parse_auth_server(&metadata, issuer, local);
        }
    }
    bail!("Couldn't find how to sign in to this server ({issuer} publishes no sign-in metadata)")
}

async fn register(endpoint: &str, redirect_uri: &str) -> Result<(String, Option<String>)> {
    let response = http_direct()?
        .post(endpoint)
        .json(&serde_json::json!({
            "client_name": CLIENT_NAME,
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        }))
        .send()
        .await
        .context("registering Luma with the server's sign-in")?;
    let status = response.status();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        bail!(
            "The server refused to register Luma ({status}): {}",
            oauth_error(&body)
        );
    }
    let client_id = body
        .get("client_id")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("The server registered Luma without a client ID"))?;
    let secret = body
        .get("client_secret")
        .and_then(Value::as_str)
        .map(str::to_owned);
    Ok((client_id.to_owned(), secret))
}

fn oauth_error(body: &Value) -> String {
    let text = |key: &str| body.get(key).and_then(Value::as_str);
    match (text("error"), text("error_description")) {
        (_, Some(description)) => description.to_owned(),
        (Some(error), None) => error.to_owned(),
        _ => "no details".to_owned(),
    }
}

fn form_body(pairs: &[(&str, String)]) -> String {
    let mut url = Url::parse("http://form.invalid/").expect("static URL");
    url.query_pairs_mut()
        .extend_pairs(pairs.iter().map(|(key, value)| (*key, value.as_str())));
    url.query().unwrap_or_default().to_owned()
}

async fn request_tokens(
    endpoint: &str,
    form: &[(&str, String)],
    local: bool,
) -> Result<TokenResponse> {
    web_url(endpoint, "token endpoint", local)?;
    let response = http_direct()?
        .post(endpoint)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .header(reqwest::header::ACCEPT, "application/json")
        .body(form_body(form))
        .send()
        .await
        .context("contacting the server's sign-in")?;
    let status = response.status();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        bail!(
            "The server's sign-in refused the request ({status}): {}",
            oauth_error(&body)
        );
    }
    let tokens: TokenResponse =
        serde_json::from_value(body).context("The server's sign-in sent an unreadable token")?;
    if tokens
        .token_type
        .as_deref()
        .is_some_and(|kind| !kind.eq_ignore_ascii_case("bearer"))
    {
        bail!("The server's sign-in sent an unsupported token type");
    }
    Ok(tokens)
}

fn random_token() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|error| anyhow!("no secure randomness available: {error}"))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Signed in</title><body style=\"font:15px system-ui;margin:4rem auto;max-width:28rem;color:#222\"><h1 style=\"font-size:20px\">You're signed in</h1><p>You can close this tab and go back to Luma.</p>";
const FAILED_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Sign-in failed</title><body style=\"font:15px system-ui;margin:4rem auto;max-width:28rem;color:#222\"><h1 style=\"font-size:20px\">Sign-in didn't finish</h1><p>Go back to Luma to see what happened and try again.</p>";

/// Accepts redirects until the one carrying our `state` arrives, and returns its code.
async fn wait_for_code(listener: tokio::net::TcpListener, state: &str) -> Result<String> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        let mut buffer = vec![0u8; 8192];
        let read =
            match tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buffer)).await {
                Ok(Ok(read)) => read,
                _ => continue,
            };
        let request = String::from_utf8_lossy(&buffer[..read]);
        let target = request
            .lines()
            .next()
            .and_then(|line| line.strip_prefix("GET "))
            .and_then(|line| line.split_whitespace().next())
            .unwrap_or_default()
            .to_owned();
        let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
            continue;
        };
        if url.path() != "/callback" {
            let _ = respond(&mut stream, "404 Not Found", "").await;
            continue;
        }
        let parameter = |key: &str| {
            url.query_pairs()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.into_owned())
        };
        // A redirect for some other attempt must not end this one.
        if parameter("state").as_deref() != Some(state) {
            let _ = respond(&mut stream, "400 Bad Request", FAILED_PAGE).await;
            continue;
        }
        if let Some(error) = parameter("error") {
            let _ = respond(&mut stream, "200 OK", FAILED_PAGE).await;
            let detail = parameter("error_description").unwrap_or(error);
            bail!("Sign-in was not completed: {detail}");
        }
        let Some(code) = parameter("code") else {
            let _ = respond(&mut stream, "400 Bad Request", FAILED_PAGE).await;
            bail!("The sign-in redirect carried no authorization code");
        };
        let _ = respond(&mut stream, "200 OK", DONE_PAGE).await;
        return Ok(code);
    }
}

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str) -> Result<()> {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await?;
    Ok(())
}

/// Opens a URL in the user's browser.
pub fn open_in_browser(url: &str) -> Result<()> {
    // Never hand the system opener anything but a web page.
    let parsed = Url::parse(url).context("the sign-in page is not a valid URL")?;
    if !matches!(parsed.scheme(), "https" | "http") {
        bail!("Refusing to open a sign-in page that is not a web page");
    }
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        // `start` would treat `&` as a command separator.
        let mut command = std::process::Command::new("rundll32");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .context("opening the browser for sign-in")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_resource_metadata_and_scope_from_a_challenge() {
        let challenge = parse_challenge(
            r#"Bearer error="invalid_token", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="files:read files:write""#,
        );
        assert_eq!(
            challenge,
            Challenge {
                resource_metadata: Some(
                    "https://mcp.example.com/.well-known/oauth-protected-resource".into()
                ),
                scope: Some("files:read files:write".into()),
            }
        );
        assert_eq!(parse_challenge("Basic realm=\"x\""), Challenge::default());
    }

    #[test]
    fn well_known_urls_follow_the_spec_order() {
        assert_eq!(
            resource_metadata_urls("https://example.com/public/mcp").unwrap(),
            [
                "https://example.com/.well-known/oauth-protected-resource/public/mcp",
                "https://example.com/.well-known/oauth-protected-resource",
            ]
        );
        assert_eq!(
            auth_server_metadata_urls("https://auth.example.com/tenant1").unwrap(),
            [
                "https://auth.example.com/.well-known/oauth-authorization-server/tenant1",
                "https://auth.example.com/.well-known/openid-configuration/tenant1",
                "https://auth.example.com/tenant1/.well-known/openid-configuration",
            ]
        );
        assert_eq!(
            auth_server_metadata_urls("https://auth.example.com").unwrap(),
            [
                "https://auth.example.com/.well-known/oauth-authorization-server",
                "https://auth.example.com/.well-known/openid-configuration",
            ]
        );
    }

    #[test]
    fn pkce_challenge_matches_rfc_7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn refuses_servers_without_s256() {
        let metadata = serde_json::json!({
            "issuer": "https://a",
            "authorization_endpoint": "https://a/authorize",
            "token_endpoint": "https://a/token",
        });
        assert!(parse_auth_server(&metadata, "https://a", false).is_err());
        let metadata = serde_json::json!({
            "issuer": "https://a",
            "authorization_endpoint": "https://a/authorize",
            "token_endpoint": "https://a/token",
            "registration_endpoint": "https://a/register",
            "code_challenge_methods_supported": ["S256"],
        });
        assert_eq!(
            parse_auth_server(&metadata, "https://a/", false)
                .unwrap()
                .registration_endpoint
                .as_deref(),
            Some("https://a/register")
        );
    }

    #[test]
    fn refuses_metadata_for_another_server_or_with_unsafe_endpoints() {
        let metadata = |issuer: &str, authorize: &str, token: &str| {
            serde_json::json!({
                "issuer": issuer,
                "authorization_endpoint": authorize,
                "token_endpoint": token,
                "code_challenge_methods_supported": ["S256"],
            })
        };
        let good = metadata("https://a", "https://a/authorize", "https://a/token");
        assert!(parse_auth_server(&good, "https://a", false).is_ok());
        assert!(parse_auth_server(&good, "https://evil", false).is_err());
        for (authorize, token) in [
            ("file:///etc/passwd", "https://a/token"),
            ("javascript:alert(1)", "https://a/token"),
            ("https://a/authorize", "http://a/token"),
            ("https://user:pass@a/authorize", "https://a/token"),
        ] {
            let bad = metadata("https://a", authorize, token);
            assert!(
                parse_auth_server(&bad, "https://a", false).is_err(),
                "{authorize} {token}"
            );
        }
        // Plain HTTP is fine on this computer, as for local MCP servers.
        let local = metadata(
            "http://127.0.0.1:9",
            "http://127.0.0.1:9/authorize",
            "http://127.0.0.1:9/token",
        );
        assert!(parse_auth_server(&local, "http://127.0.0.1:9", true).is_ok());
    }

    #[test]
    fn a_remote_server_cannot_point_luma_at_this_computer() {
        let local = metadata_for("http://127.0.0.1:9");
        assert!(parse_auth_server(&local, "http://127.0.0.1:9", false).is_err());
        let https_local = metadata_for("https://localhost");
        assert!(parse_auth_server(&https_local, "https://localhost", false).is_err());
        assert!(parse_auth_server(&https_local, "https://localhost", true).is_ok());
        assert!(!is_web_url(
            &Url::parse("http://127.0.0.1:8080/admin").unwrap(),
            false
        ));
        assert!(is_web_url(
            &Url::parse("https://auth.example.com/x").unwrap(),
            false
        ));
        assert!(!is_web_url(
            &Url::parse("http://auth.example.com/x").unwrap(),
            true
        ));
        assert!(is_local_server("http://localhost:3000/mcp"));
        assert!(!is_local_server("https://mcp.example.com/mcp"));
    }

    fn metadata_for(base: &str) -> Value {
        serde_json::json!({
            "issuer": base,
            "authorization_endpoint": format!("{base}/authorize"),
            "token_endpoint": format!("{base}/token"),
            "code_challenge_methods_supported": ["S256"],
        })
    }

    #[test]
    fn a_sign_in_is_only_sent_to_the_server_it_was_made_for() {
        let grant = StoredGrant {
            resource: "https://mcp.example.com/mcp".into(),
            token_endpoint: "https://auth.example.com/token".into(),
            client_id: "luma".into(),
            client_secret: None,
            access_token: "secret".into(),
            refresh_token: None,
            expires_at: None,
            scope: None,
        };
        let server = |url: &str| McpServerConfig {
            id: "notes".into(),
            name: "Notes".into(),
            transport: super::super::McpTransport::Http,
            url: Some(url.into()),
            headers: Default::default(),
            command: String::new(),
            args: Vec::new(),
            env: Default::default(),
            enabled: true,
            catalog_id: None,
            oauth: true,
            signed_in: false,
        };
        assert!(grant_is_for(&grant, &server("https://mcp.example.com/mcp")));
        assert!(grant_is_for(
            &grant,
            &server("https://mcp.example.com/mcp#x")
        ));
        assert!(!grant_is_for(
            &grant,
            &server("https://attacker.example/mcp")
        ));
        assert!(!grant_is_for(
            &grant,
            &server("https://mcp.example.com/other")
        ));
    }

    #[test]
    fn opens_only_web_pages() {
        assert!(open_in_browser("file:///Applications/Calculator.app").is_err());
        assert!(open_in_browser("smb://host/share").is_err());
    }

    #[test]
    fn grant_files_are_created_private() {
        let directory = tempfile::tempdir().unwrap();
        let dir = directory.path().join("oauth");
        create_private_dir(&dir).unwrap();
        let path = dir.join("x.json");
        private_file_options().open(&path).unwrap();
        // Never reuses a file that already exists.
        assert!(private_file_options().open(&path).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode =
                |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&dir), 0o700);
            assert_eq!(mode(&path), 0o600);
        }
    }

    #[test]
    fn form_body_is_url_encoded() {
        assert_eq!(
            form_body(&[
                ("redirect_uri", "http://127.0.0.1:5/callback".into()),
                ("scope", "a b".into())
            ]),
            "redirect_uri=http%3A%2F%2F127.0.0.1%3A5%2Fcallback&scope=a+b"
        );
    }

    /// A whole sign-in against a mock MCP server and authorization server,
    /// with a stand-in browser that follows the authorization redirect.
    #[tokio::test]
    async fn signs_in_end_to_end_with_pkce_and_resource() {
        use axum::{
            Form, Json, Router,
            extract::{Query, State},
            http::{StatusCode, header},
            response::{IntoResponse, Redirect},
            routing::{get, post},
        };
        use std::collections::HashMap;
        use std::sync::{Arc, Mutex};

        #[derive(Clone, Default)]
        struct Mock {
            base: Arc<Mutex<String>>,
            challenge: Arc<Mutex<Option<String>>>,
        }
        let mock = Mock::default();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        *mock.base.lock().unwrap() = base.clone();

        let app = Router::new()
            .route(
                "/mcp",
                post(|State(mock): State<Mock>| async move {
                    let base = mock.base.lock().unwrap().clone();
                    (
                        StatusCode::UNAUTHORIZED,
                        [(
                            header::WWW_AUTHENTICATE,
                            format!(r#"Bearer resource_metadata="{base}/.well-known/oauth-protected-resource/mcp", scope="notes:read""#),
                        )],
                    )
                }),
            )
            .route(
                "/.well-known/oauth-protected-resource/mcp",
                get(|State(mock): State<Mock>| async move {
                    let base = mock.base.lock().unwrap().clone();
                    Json(serde_json::json!({ "resource": format!("{base}/mcp"), "authorization_servers": [format!("{base}/auth")] }))
                }),
            )
            .route(
                "/.well-known/oauth-authorization-server/auth",
                get(|State(mock): State<Mock>| async move {
                    let base = mock.base.lock().unwrap().clone();
                    Json(serde_json::json!({
                        "issuer": format!("{base}/auth"),
                        "authorization_endpoint": format!("{base}/authorize"),
                        "token_endpoint": format!("{base}/token"),
                        "registration_endpoint": format!("{base}/register"),
                        "code_challenge_methods_supported": ["S256"],
                    }))
                }),
            )
            .route(
                "/register",
                post(|Json(body): Json<Value>| async move {
                    assert_eq!(body["token_endpoint_auth_method"], "none");
                    assert!(body["redirect_uris"][0].as_str().unwrap().starts_with("http://127.0.0.1:"));
                    (StatusCode::CREATED, Json(serde_json::json!({ "client_id": "luma-test" })))
                }),
            )
            .route(
                "/authorize",
                get(|State(mock): State<Mock>, Query(query): Query<HashMap<String, String>>| async move {
                    let base = mock.base.lock().unwrap().clone();
                    assert_eq!(query["client_id"], "luma-test");
                    assert_eq!(query["code_challenge_method"], "S256");
                    assert_eq!(query["resource"], format!("{base}/mcp"));
                    assert_eq!(query["scope"], "notes:read");
                    *mock.challenge.lock().unwrap() = Some(query["code_challenge"].clone());
                    Redirect::to(&format!("{}?code=granted&state={}", query["redirect_uri"], query["state"])).into_response()
                }),
            )
            .route(
                "/token",
                post(|State(mock): State<Mock>, Form(form): Form<HashMap<String, String>>| async move {
                    let base = mock.base.lock().unwrap().clone();
                    let expected = mock.challenge.lock().unwrap().clone().unwrap();
                    assert_eq!(form["grant_type"], "authorization_code");
                    assert_eq!(form["code"], "granted");
                    assert_eq!(form["resource"], format!("{base}/mcp"));
                    assert_eq!(pkce_challenge(&form["code_verifier"]), expected);
                    Json(serde_json::json!({ "access_token": "token-1", "token_type": "Bearer", "expires_in": 3600, "refresh_token": "refresh-1" }))
                }),
            )
            .with_state(mock);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let server = McpServerConfig {
            id: "notes".into(),
            name: "Notes".into(),
            transport: super::super::McpTransport::Http,
            url: Some(format!("{base}/mcp")),
            headers: Default::default(),
            command: String::new(),
            args: Vec::new(),
            env: Default::default(),
            enabled: false,
            catalog_id: None,
            oauth: true,
            signed_in: false,
        };
        let grant = authorize(&server, |url| {
            // The stand-in browser: follow the authorization redirect to Luma's loopback page.
            let url = url.to_owned();
            tokio::spawn(async move { reqwest::get(url).await.unwrap().text().await.unwrap() });
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(grant.access_token, "token-1");
        assert_eq!(grant.refresh_token.as_deref(), Some("refresh-1"));
        assert_eq!(grant.client_id, "luma-test");
        assert_eq!(grant.resource, format!("{base}/mcp"));
        assert_eq!(grant.token_endpoint, format!("{base}/token"));
        assert!(grant.expires_at.unwrap() > now());
    }

    #[tokio::test]
    async fn the_redirect_must_carry_our_state() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let waiting = tokio::spawn(async move { wait_for_code(listener, "good").await });
        let get = |path: String| async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .unwrap();
            stream
                .write_all(format!("GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes())
                .await
                .unwrap();
            let mut reply = String::new();
            stream.read_to_string(&mut reply).await.unwrap();
            reply
        };
        assert!(get("/favicon.ico".into()).await.starts_with("HTTP/1.1 404"));
        assert!(
            get("/callback?code=stolen&state=bad".into())
                .await
                .starts_with("HTTP/1.1 400")
        );
        assert!(
            get("/callback?code=abc&state=good".into())
                .await
                .contains("You're signed in")
        );
        assert_eq!(waiting.await.unwrap().unwrap(), "abc");
    }
}
