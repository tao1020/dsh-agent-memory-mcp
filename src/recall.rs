#[path = "query.rs"]
mod query;
pub use query::clean_query;
use serde_json::{json, Value};
use std::time::Instant;
use tokio_util::sync::CancellationToken;
mod hits;
mod state;
pub use state::Handler;

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Null => Some(0.),
        Value::Bool(b) => Some(u8::from(*b) as f64),
        Value::String(s) if s.trim().is_empty() => Some(0.),
        Value::String(s) => s.trim().parse().ok(),
        Value::Array(a) if a.is_empty() => Some(0.),
        Value::Array(a) if a.len() == 1 && !a[0].is_boolean() => number(&a[0]),
        _ => v.as_f64(),
    }
    .filter(|n| n.is_finite())
}

pub fn defaults() -> Value {
    normalize_config(&Value::Null)
}

pub fn normalize_config(input: &Value) -> Value {
    let int = |key: &str, default: i64, min: i64, max: i64| {
        input
            .get(key)
            .and_then(number)
            .map_or(default, |n| (n as i64).clamp(min, max))
    };
    let kind = input["sourceKind"].as_str().filter(|s| {
        s.strip_prefix("plugin:").is_some_and(|tail| {
            !tail.is_empty()
                && tail
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
    });
    json!({
        "enabled": input["enabled"] != false,
        "command": input["command"].as_str().filter(|s|!s.trim().is_empty()).unwrap_or("mem"),
        "store": input["store"].as_str().unwrap_or_default().trim(),
        "timeoutMs": int("timeoutMs",1500,200,10000),
        "limit": int("limit",5,1,10),
        "maxItems": int("maxItems",3,1,5),
        "maxChars": int("maxChars",1200,200,4000),
        "maxQueryChars": int("maxQueryChars",2000,200,8000),
        "minScore": input.get("minScore").and_then(number).unwrap_or(1.).max(0.),
        "dedupeTtlMs": int("dedupeTtlMs",900000,0,86400000),
        "skipSubagents": input["skipSubagents"] != false,
        "deprioritizeEvents": input["deprioritizeEvents"] != false,
        "relativeTime": input["relativeTime"] != false,
        "tailMessages": int("tailMessages",8,2,20),
        "sourceKind": kind.unwrap_or("plugin:agent-memory")
    })
}

fn format(input: &Value) -> Option<Value> {
    let seen: std::collections::HashSet<_> = input["seen"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let packed = hits::pack(input, |name, _| seen.contains(name))?;
    let ids: Vec<_> = packed.selected.into_iter().map(|(name, _)| name).collect();
    Some(json!({"text": packed.text, "ids": ids}))
}

// Parse on the worker, never round-trip raw command output through the host.
// Only the automatic hook needs candidates for session-specific deduplication.
pub async fn lookup(
    mut input: Value,
    preview: bool,
    cancel: &CancellationToken,
) -> Result<Value, String> {
    let started = Instant::now();
    let options = &input["options"];
    let limit = options["limit"].as_u64().unwrap_or(5).clamp(1, 10);
    let timeout = options["timeoutMs"]
        .as_u64()
        .unwrap_or(1500)
        .min(if preview { 10_000 } else { 1500 });
    let query = input["query"].as_str().ok_or("missing recall query")?;
    let output = crate::process::run(
        options,
        &[
            "recall",
            "--json",
            "--limit",
            &limit.to_string(),
            "--",
            query,
        ],
        timeout,
        2 << 20,
        cancel,
    )
    .await;
    let raw = match output {
        Ok(raw) => raw,
        Err(error) => return Ok(json!({"error": error.error()})),
    };
    let invalid = "mem recall 返回格式异常。";
    let mut parsed: Value = serde_json::from_str(&raw).map_err(|_| invalid)?;
    if !parsed.is_array() {
        parsed = parsed.get_mut("hits").ok_or(invalid)?.take();
    }
    let hits = parsed.as_array_mut().ok_or(invalid)?;
    hits.truncate(limit as usize);
    if !preview {
        return Ok(json!({"value": parsed}));
    }
    let count = hits.len();
    input["hits"] = parsed;
    input["now"] = json!(chrono::Utc::now().timestamp_millis());
    let mut value =
        format(&input).unwrap_or_else(|| json!({"text": "没有命中可注入的记忆。", "ids": []}));
    value["count"] = json!(count);
    value["elapsedMs"] = json!(started.elapsed().as_millis() as u64);
    Ok(json!({"value": value}))
}

pub fn dispatch(op: &str, input: Value) -> Result<Value, String> {
    Ok(match op {
        "defaults" => defaults(),
        "normalize" => normalize_config(&input),
        "human" => json!(query::human(&input)),
        "indices" => json!(query::indices(&input)),
        "clean" => json!(clean_query(input.as_str().unwrap_or_default())),
        "question" => query::question(&input),
        "terms" => json!(query::terms(
            input["query"].as_str().unwrap_or_default(),
            &input["segments"]
        )),
        "compose" => query::compose(&input),
        "age" => json!(hits::age(&input["iso"], &input["now"])),
        "sort" => json!(hits::rank(
            input["hits"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default(),
            &input["options"],
            &[]
        )),
        "format" => format(&input).unwrap_or_default(),
        _ => return Err("unknown recall operation".into()),
    })
}
