use super::*;
use uuid::Uuid;

pub(super) fn client(input: &Value) -> Result<Value, String> {
    let base = normalize_base_url(&input["baseUrl"], DEFAULT_MODEL_BASE_URL)?;
    let records = list(&input["keys"]);
    let keys: Vec<_> = records
        .iter()
        .filter(|r| !text(&r["key"]).trim().is_empty())
        .enumerate()
        .map(|(i, r)| {
            let mut label = safe_key_label(&r["label"], records);
            if label.is_empty() {
                label = format!("Key {}", i + 1);
            }
            json!({"id":r["id"].as_str().unwrap_or(""),"key":text(&r["key"]).trim(),"label":label})
        })
        .collect();
    let per_key = TIMEOUT_MS / keys.len().clamp(1, 2) as u64;
    let timeout = number(input.get("timeoutMs")).unwrap_or(per_key as f64);
    Ok(json!({
        "endpoint": format!("{base}/chat/completions"),
        "model": input["model"].as_str().unwrap_or(DEFAULT_MODEL_NAME),
        "keyCount": keys.len(), "keys": keys,
        "timeoutMs": timeout.clamp(1., per_key as f64),
    }))
}

fn cancelled() -> Value {
    let mut result = error(499, "aborted", "模型调用已取消。");
    result["error"]["name"] = json!("AbortError");
    result
}
fn timeout() -> Value {
    error(504, "model_timeout", "模型请求超时。")
}

pub(super) fn start(input: &Value) -> Result<Value, String> {
    let client = &input["client"];
    let count = list(&client["keys"]).len();
    if count == 0 {
        return Ok(error(
            400,
            "no_keys",
            "请先在“模型”页添加至少一个 API Key。",
        ));
    }
    let request = &input["request"];
    let mut messages = Vec::new();
    let system = text(&request["system"]).trim();
    if !system.is_empty() {
        messages.push(json!({"role":"system","content":system}))
    }
    for message in list(&request["messages"]) {
        let value = content(&message["content"]);
        if !value.is_empty() {
            let role = if message["role"] == "assistant" {
                "assistant"
            } else {
                "user"
            };
            messages.push(json!({"role":role,"content":value}));
        }
    }
    if messages.len() == usize::from(!system.is_empty()) {
        return Ok(error(400, "empty_prompt", "模型请求没有可发送的用户文本。"));
    }
    if input["aborted"] == true {
        return Ok(cancelled());
    }
    let mut payload = json!({"model":client["model"],"messages":messages,"stream":false});
    if let Some(n) = number(request.get("maxTokens")) {
        payload["max_tokens"] = json!(n.trunc() as i64)
    }
    if let Some(n) = number(request.get("temperature")) {
        payload["temperature"] = json!(n)
    }
    let index = input["cursor"].as_u64().unwrap_or_default() as usize % count;
    let mut next = attempt(client, index, Vec::new(), TIMEOUT_MS as f64);
    next["cursor"] = json!((index + 1) % count);
    next["body"] = json!(payload.to_string());
    Ok(next)
}

fn attempt(client: &Value, index: usize, failures: Vec<Value>, remaining: f64) -> Value {
    let key = text(&client["keys"][index]["key"]);
    let timeout = remaining.min(client["timeoutMs"].as_f64().unwrap_or(remaining));
    json!({
        "state": {"index": index, "failures": failures},
        "plan": {
            "endpoint": client["endpoint"], "maxBytes": MAX_BYTES, "timeoutMs": timeout.ceil() as u64,
            "init": {"method": "POST", "redirect": "error", "headers": {
                "authorization": format!("Bearer {key}"), "content-type": "application/json",
                "accept": "application/json", "x-opencode-session": Uuid::new_v4().to_string()
            }}
        }
    })
}

fn response(
    raw: &str,
    client: &Value,
    key: &Value,
    attempts: usize,
) -> Result<Value, &'static str> {
    if raw.len() > MAX_BYTES {
        return Err("模型响应过大。");
    }
    let body: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))
        .map_err(|_| "模型返回了无效 JSON。")?;
    let choice = &body["choices"][0];
    let raw_content = &choice["message"]["content"];
    let output = raw_content
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| content(raw_content));
    if output.trim().is_empty() {
        return Err("模型返回了空文本。");
    }
    let model = body["model"]
        .as_str()
        .filter(|v| !v.is_empty())
        .unwrap_or(text(&client["model"]));
    let finish = choice["finish_reason"].as_str().unwrap_or("stop");
    if list(&client["keys"]).iter().any(|k| {
        [output.as_str(), model, finish]
            .iter()
            .any(|s| s.contains(text(&k["key"])))
    }) {
        return Ok(error(502, "unsafe_response", "模型响应包含密钥，已拦截。"));
    }
    Ok(
        json!({"result":{"text":output,"model":model,"usage":usage(&body["usage"]),"finishReason":finish,"keyId":key["id"],"keyLabel":key["label"],"attempts":attempts}}),
    )
}

pub(super) fn advance(input: &Value) -> Value {
    if input["aborted"] == true {
        return cancelled();
    }
    let remaining = TIMEOUT_MS as f64 - input["elapsed"].as_f64().unwrap_or_default();
    if remaining <= 0. {
        return timeout();
    }
    let client = &input["client"];
    let keys = list(&client["keys"]);
    let state = &input["state"];
    let index = state["index"].as_u64().unwrap_or_default() as usize;
    let Some(key) = keys.get(index) else {
        return error(400, "no_keys", "请先在“模型”页添加至少一个 API Key。");
    };
    let mut failures = list(&state["failures"]).to_vec();
    let reply = &input["reply"];
    let status = reply["status"].as_u64().and_then(|s| u16::try_from(s).ok());
    let message = if let Some(status) = status {
        let mut msg = format!("HTTP {status}");
        if let Some(reason) = reqwest::StatusCode::from_u16(status)
            .ok()
            .and_then(|code| code.canonical_reason())
        {
            msg += &format!(": {}", reason.to_ascii_lowercase());
        }
        if !matches!(status, 401 | 403 | 408 | 409 | 425 | 429 | 500..) {
            return error(status, &format!("http_{status}"), &msg);
        }
        msg
    } else {
        match text(&reply["failure"]) {
            "timeout" => "模型请求超时",
            "large" => "模型响应过大。",
            "network" => "模型网络请求失败",
            _ => match response(text(&reply["text"]), client, key, failures.len() + 1) {
                Ok(result) => return result,
                Err(msg) => msg,
            },
        }
        .to_owned()
    };
    failures
        .push(json!({"label":key["label"],"status":status.unwrap_or_default(),"message":message}));
    if failures.len() < keys.len() {
        return attempt(client, (index + 1) % keys.len(), failures, remaining);
    }
    let summary = failures
        .iter()
        .map(|v| format!("{}: {}", text(&v["label"]), text(&v["message"])))
        .collect::<Vec<_>>()
        .join("；");
    let mut result = error(
        502,
        "all_keys_failed",
        &format!("所有 API Key 都失败了：{summary}"),
    );
    result["error"]["failures"] = json!(failures);
    result
}

/// One monotonic deadline covers every key, including stalled response bodies.
pub async fn complete(
    mut input: Value,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Value, String> {
    let start = std::time::Instant::now();
    let mut step = input["step"].take();
    let body = step["body"].take();
    while step["plan"].is_object() {
        if cancel.is_cancelled() {
            return Ok(cancelled());
        }
        let mut plan = step["plan"].take();
        plan["init"]["body"] = body.clone();
        input["reply"] = crate::http::model(plan, cancel).await?;
        if cancel.is_cancelled() {
            return Ok(cancelled());
        }
        input["state"] = step["state"].take();
        input["elapsed"] = json!(start.elapsed().as_secs_f64() * 1000.);
        step = advance(&input);
    }
    Ok(step)
}
