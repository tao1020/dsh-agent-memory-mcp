use super::*;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use uuid::Uuid;

pub fn session_only(provider: &str) -> bool {
    provider.starts_with("loop-model-")
        || provider.strip_prefix("loop-").is_some_and(|id| {
            id.len() == 24 && id.bytes().all(|c| matches!(c,b'0'..=b'9'|b'a'..=b'f'))
        })
}
fn valid_id(v: &Value) -> bool {
    let s = text(v);
    !s.is_empty()
        && s.trim() == s
        && s.encode_utf16().count() <= 512
        && !s.bytes().any(|b| b.is_ascii_control())
}
pub fn valid_route(route: &Value) -> bool {
    route.as_object().is_some_and(|obj| obj.len() == 2)
        && valid_id(&route["provider"])
        && valid_id(&route["model"])
}
fn unavailable() -> Value {
    error(
        503,
        "model_unavailable",
        "所选 DSH 模型不可用，请刷新模型列表或检查登录状态。",
    )
}
fn failed() -> Value {
    error(
        502,
        "model_failed",
        "DSH 模型未返回完整文本，请检查模型授权或额度。",
    )
}
fn large() -> Value {
    error(502, "model_response_too_large", "DSH 模型响应过大。")
}
fn check(route: &Value) -> Value {
    if session_only(text(&route["provider"])) {
        error(
            422,
            "session_required",
            "此 Loop 模型仅限会话，不能用于后台记忆整理。请选择其他服务商。",
        )
    } else if !valid_route(route) {
        unavailable()
    } else {
        Value::Null
    }
}
fn catalog(input: &Value) -> Value {
    let mut groups = Vec::new();
    let named = |v: &Value| json!({"id":v["id"],"name":v["name"].as_str().filter(|n|!n.is_empty()).unwrap_or(text(&v["id"]))});
    for group in list(&input["groups"]) {
        if !valid_id(&group["id"]) || session_only(text(&group["id"])) {
            continue;
        }
        let models: Vec<_> = list(&group["models"])
            .iter()
            .filter(|m| valid_id(&m["id"]))
            .map(named)
            .collect();
        if !models.is_empty() {
            let mut row = named(group);
            row["models"] = Value::Array(models);
            groups.push(row)
        }
    }
    json!({"groups":groups,"partial":input["failureCount"].as_u64().unwrap_or_default()>0})
}

fn request(input: &Value) -> Value {
    let r = &input["request"];
    let mut config = input["route"].clone();
    for name in ["temperature", "maxTokens"] {
        if let Some(value) = r.get(name) {
            config[name] = value.clone()
        }
    }
    let messages: Vec<_> = list(&r["messages"])
        .iter()
        .map(|m| json!({"role":"user","content":[{"type":"text","text":m["content"]}]}))
        .collect();
    let mut options = json!({"purpose":"agent-memory","messages":messages});
    if let Some(s) = r.get("system") {
        options["system"] = s.clone()
    }
    json!({"config":config,"options":options})
}

// A JS finally releases each handle even when the provider never finishes.
// Cap concurrent handles and per-stream metadata independently of text bytes.
static STREAMS: LazyLock<Mutex<HashMap<String, Stream>>> = LazyLock::new(Default::default);
#[derive(Default)]
struct Stream {
    blocks: serde_json::Map<String, Value>,
    closed: HashSet<String>,
    bytes: usize,
    stopped: bool,
    usage: Option<Value>,
}
impl Stream {
    fn push(&mut self, p: &Value) -> Value {
        let kind = text(&p["type"]);
        if kind == "finish" {
            self.stopped = p["finish"] == "stop";
            return Value::Null;
        }
        if kind == "usage" {
            self.usage = Some(usage(&p["usage"]));
            return Value::Null;
        }
        if !matches!(kind, "block-start" | "block-end" | "text-delta") {
            return Value::Null;
        }
        let id = p["index"].to_string();
        if self.closed.contains(&id) {
            return Value::Null;
        }
        if id.len() > 128 || (!self.blocks.contains_key(&id) && self.blocks.len() >= 4096) {
            return large();
        }
        if kind == "block-start" {
            if p["blockType"] == "text" {
                self.blocks.entry(id).or_insert(json!(""));
            }
            return Value::Null;
        }
        if kind == "block-end" {
            if self.closed.len() >= 4096 {
                return large();
            }
            self.closed.insert(id.clone());
            self.bytes -= self.blocks.get(&id).map_or(0, |v| text(v).len());
            if p["blockType"] != "text" {
                self.blocks.shift_remove(&id);
                return Value::Null;
            }
        }
        let Some(value) = p["text"].as_str() else {
            return failed();
        };
        self.bytes += value.len();
        if self.bytes > MAX_BYTES {
            return large();
        }
        // Append in place: the full buffer never crosses N-API for each delta.
        let block = self.blocks.entry(id).or_insert(json!(""));
        if let Value::String(s) = block {
            if kind == "block-end" {
                s.clear()
            }
            s.push_str(value)
        }
        Value::Null
    }
    fn finish(self, route: &Value) -> Value {
        let output: String = self.blocks.values().map(text).collect();
        if !self.stopped || output.trim().is_empty() {
            return failed();
        }
        let mut result = json!({"text":output,"model":format!("{}/{}",text(&route["provider"]),text(&route["model"])),"finishReason":"stop","attempts":1});
        if let Some(v) = self.usage {
            result["usage"] = v
        }
        result
    }
}
pub(super) fn dispatch(op: &str, input: Value) -> Result<Value, String> {
    let route = &input["route"];
    Ok(match op {
        "sessionOnly" => json!(session_only(text(&input["provider"]))),
        "valid" => json!(valid_route(route)),
        "catalog" => catalog(&input),
        "check" => check(route),
        "available" => {
            if input["canPrepare"] == true && list(&input["ids"]).contains(&route["model"]) {
                Value::Null
            } else {
                unavailable()
            }
        }
        "request" => {
            let status = check(route);
            if status.is_null() {
                request(&input)
            } else {
                status
            }
        }
        "error" => {
            if input["timeout"] == true {
                error(504, "model_timeout", "DSH 模型请求超时。")
            } else if input["aborted"] == true {
                error(499, "cancelled", "请求已取消。")
            } else if input["unavailable"] == true || input["code"] == "model_unavailable" {
                unavailable()
            } else if input["code"] == "model_response_too_large" {
                large()
            } else {
                failed()
            }
        }
        "open" | "push" | "finish" | "drop" => {
            let mut streams = STREAMS.lock().map_err(|_| "model stream unavailable")?;
            let id = text(&input["id"]);
            match op {
                "open" => {
                    if streams.len() >= 128 {
                        return Ok(unavailable());
                    }
                    let id = Uuid::new_v4().to_string();
                    streams.insert(id.clone(), Stream::default());
                    json!(id)
                }
                "push" => streams.get_mut(id).map_or_else(failed, |s| s.push(&input)),
                "finish" => streams.remove(id).map_or_else(failed, |s| s.finish(route)),
                _ => {
                    streams.remove(id);
                    Value::Null
                }
            }
        }
        _ => return Err("unknown DSH operation".into()),
    })
}
