//! Fixed POST transport. Never follow a redirect with the configured bearer key,
//! pass upstream error bodies through to callers, or trust compressed lengths.
use reqwest::{redirect::Policy, Certificate, Client, Url};
use serde_json::{json, Value};
use std::{env, fs, sync::OnceLock, time::Duration};
use tokio_util::sync::CancellationToken;

fn client() -> Option<&'static Client> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Some(client);
    }
    let mut builder = Client::builder().redirect(Policy::none()).referer(false);
    if let Some(path) = env::var_os("NODE_EXTRA_CA_CERTS").filter(|p| !p.is_empty()) {
        let pem = fs::read(path).ok()?;
        for cert in Certificate::from_pem_bundle(&pem).ok()? {
            builder = builder.add_root_certificate(cert);
        }
    }
    let client = builder.build().ok()?;
    Some(CLIENT.get_or_init(|| client))
}

async fn post(plan: &Value) -> Option<Value> {
    let url = Url::parse(plan["endpoint"].as_str()?).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let init = &plan["init"];
    let limit = plan["maxBytes"].as_u64()?.min(4 << 20) as usize;
    let mut req = client()?
        .post(url)
        .bearer_auth(
            init["headers"]["authorization"]
                .as_str()?
                .strip_prefix("Bearer ")?,
        )
        .header("content-type", "application/json")
        .header("accept", "application/json");
    if let Some(session) = init["headers"]["x-opencode-session"].as_str() {
        req = req.header("x-opencode-session", session);
    }
    let mut res = req
        .body(init["body"].as_str()?.to_owned())
        .send()
        .await
        .ok()?;
    if res.status().is_redirection() {
        return None;
    }
    if !res.status().is_success() {
        return Some(json!({"status":res.status().as_u16()}));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if bytes.len() + chunk.len() > limit {
            return Some(json!({"failure":"large"}));
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(json!({"text":String::from_utf8(bytes).ok()?}))
}

pub async fn model(plan: Value, cancel: &CancellationToken) -> Result<Value, String> {
    let ms = plan["timeoutMs"]
        .as_f64()
        .unwrap_or_default()
        .clamp(1., 300_000.) as u64;
    Ok(tokio::select! {
        biased;
        _ = cancel.cancelled() => json!({"failure":"network"}),
        _ = tokio::time::sleep(Duration::from_millis(ms)) => json!({"failure":"timeout"}),
        result = post(&plan) => result.unwrap_or_else(|| json!({"failure":"network"})),
    })
}
