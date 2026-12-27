mod bridge;
mod direct;
mod dsh;

use serde_json::{json, Value};
use url::Url;

pub use direct::complete;
pub use dsh::{session_only, valid_route};
pub const DEFAULT_MODEL_BASE_URL: &str = "https://opencode.ai/inference/go/openai/v1";
pub const DEFAULT_MODEL_NAME: &str = "deepseek-v4.1-flash";
const MAX_BYTES: usize = 4 * 1024 * 1024;
const TIMEOUT_MS: u64 = 300_000;

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn number(v: Option<&Value>) -> Option<f64> {
    let n = match v? {
        Value::Null | Value::Bool(false) => 0.,
        Value::Bool(true) => 1.,
        Value::String(s) if s.trim().is_empty() => 0.,
        Value::String(s) => s.trim().parse().ok()?,
        v => v.as_f64()?,
    };
    n.is_finite().then_some(n)
}
fn usage(v: &Value) -> Value {
    let field = |names: &[&str], default: f64| {
        names
            .iter()
            .map(|n| &v[*n])
            .find(|v| !v.is_null())
            .map_or(default, |v| number(Some(v)).unwrap_or(f64::NAN))
    };
    let input = field(&["inputTokens", "prompt_tokens", "input_tokens"], 0.);
    let output = field(&["outputTokens", "completion_tokens", "output_tokens"], 0.);
    let total = field(&["totalTokens", "total_tokens"], input + output);
    let safe = |n: f64| if n.is_finite() { n } else { 0. };
    json!({"inputTokens":safe(input),"outputTokens":safe(output),"totalTokens":safe(total)})
}
fn content(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        return s.trim().to_owned();
    }
    list(v)
        .iter()
        .filter(|p| p["type"] == "text")
        .filter_map(|p| p["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_owned()
}

// Only locally generated errors may cross the bridge or RPC boundary.
fn error(status: u16, code: &str, message: &str) -> Value {
    json!({"error":{"status":status,"code":code,"message":message}})
}

pub fn normalize_base_url(value: &Value, fallback: &str) -> Result<String, String> {
    let raw = text(value).trim();
    let raw = if raw.is_empty() { fallback } else { raw };
    let mut url = Url::parse(raw).map_err(|_| "模型 API Base URL 不是合法 URL。")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("模型 API Base URL 必须是 http(s)。".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some_and(|s| !s.is_empty())
        || url.fragment().is_some_and(|s| !s.is_empty())
    {
        return Err("模型 API Base URL 不能包含凭据、查询参数或片段。".into());
    }
    if raw.encode_utf16().count() > 2000 {
        return Err("模型 API Base URL 过长。".into());
    }
    url.set_query(None);
    url.set_fragment(None);
    let path = url.path().trim_end_matches('/');
    let path = path
        .strip_suffix("/chat/completions")
        .unwrap_or(path)
        .to_owned();
    url.set_path(&path);
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub fn safe_key_label(value: &Value, records: &[Value]) -> String {
    let label = text(value).trim();
    let units: Vec<_> = label.encode_utf16().take(81).collect();
    for record in records {
        let key = text(&record["key"]).trim();
        if key.is_empty() {
            continue;
        }
        if label.contains(key) {
            return String::new();
        }
        // Legacy labels could be truncated in the middle of another account's key.
        if units.len() == 80 {
            let prefix: Vec<_> = key.encode_utf16().take(80).collect();
            if (8..=prefix.len()).any(|n| units.ends_with(&prefix[..n])) {
                return String::new();
            }
        }
    }
    String::from_utf16_lossy(&units[..units.len().min(80)])
}

pub fn dispatch(op: &str, input: Value) -> Result<Value, String> {
    Ok(match op {
        "constants" => {
            json!({"DEFAULT_MODEL_BASE_URL":DEFAULT_MODEL_BASE_URL,"DEFAULT_MODEL_NAME":DEFAULT_MODEL_NAME,"DEFAULT_MODEL_TIMEOUT_MS":TIMEOUT_MS,"MAX_MODEL_BYTES":MAX_BYTES,"BRIDGE_PREFIX":bridge::PREFIX,"BRIDGE_ROUTE":bridge::ROUTE,"catalogMs":12000,"lookupMs":8000,"dshMs":110000})
        }
        "normalize" => json!(normalize_base_url(
            &input["value"],
            input["fallback"].as_str().unwrap_or(DEFAULT_MODEL_BASE_URL)
        )?),
        "label" => json!(safe_key_label(&input["value"], list(&input["records"]))),
        "client" => direct::client(&input)?,
        "start" => direct::start(&input)?,
        "advance" => direct::advance(&input),
        _ if op.starts_with("dsh.") => dsh::dispatch(&op[4..], input)?,
        _ if op.starts_with("bridge.") => bridge::dispatch(&op[7..], input)?,
        _ => return Err("unknown model operation".into()),
    })
}
