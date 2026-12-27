use serde_json::{json, Value};
use url::Url;

pub fn local_peer(peer: &str) -> bool {
    matches!(peer, "127.0.0.1" | "::1" | "::ffff:127.0.0.1")
}

pub fn loopback_host(host: &str) -> bool {
    let (name, port) = if host.starts_with("[::1]") {
        host.split_at(5)
    } else {
        host.split_at(host.find(':').unwrap_or(host.len()))
    };
    (name.eq_ignore_ascii_case("localhost") || matches!(name, "127.0.0.1" | "[::1]"))
        && (port.is_empty()
            || port
                .strip_prefix(':')
                .is_some_and(|p| p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().is_ok()))
}

fn trusted(req: &Value) -> bool {
    let host = req["host"].as_str().unwrap_or_default();
    if !loopback_host(host)
        || req["peer"].as_str().is_some_and(|p| !local_peer(p))
        || req["site"] == "cross-site"
    {
        return false;
    }
    let Some(origin) = req["origin"].as_str().filter(|s| !s.is_empty()) else {
        return true;
    };
    let scheme = if req["encrypted"] == true {
        "https"
    } else {
        "http"
    };
    match (
        Url::parse(origin),
        Url::parse(&format!("{scheme}://{host}")),
    ) {
        (Ok(a), Ok(b)) => {
            a.origin() == b.origin()
                && a.username().is_empty()
                && a.password().is_none()
                && a.path() == "/"
                && a.query().is_none()
                && a.fragment().is_none()
        }
        _ => false,
    }
}

fn endpoint(req: &Value) -> Value {
    let fail = |status, code: &str, message: &str| json!({"error":{"status":status,"code":code,"message":message}});
    if !trusted(req) {
        return fail(
            403,
            "forbidden",
            "only same-origin loopback requests are allowed",
        );
    }
    if req["method"] != "POST" {
        return fail(405, "method_not_allowed", "POST required");
    }
    let path = req["url"]
        .as_str()
        .and_then(|s| s.split('?').next())
        .and_then(|p| p.strip_prefix("/agent-memory/rpc/"));
    let class = match path {
        Some("status" | "models" | "settings-get" | "keys-list") => "read",
        Some("key-add" | "key-remove" | "settings-set") => "write",
        Some("test-connection" | "test-model" | "recall") => "cancelable",
        Some("distill") => "distill",
        Some("health") => "health",
        _ => return fail(404, "not_found", "unknown endpoint"),
    };
    json!({"method":path,"kind":class})
}

fn rejected(status: u16, message: &str) -> Value {
    json!({"error":{"status":status,"message":message}})
}

// Check the host's live queue after reading the request body. The caller
// reserves the slot synchronously, before the next event-loop turn.
fn admit(input: &Value) -> Value {
    let distilling = input["distilling"] == true;
    match input["kind"].as_str() {
        Some("write") if distilling => rejected(409, "整理完成后再保存设置或修改密钥。"),
        Some("distill") if input["pendingWrites"].as_u64().unwrap_or_default() > 0 => {
            rejected(409, "设置正在保存，请稍后刷新并核对目标。")
        }
        Some("distill") if distilling => rejected(409, "已有整理任务在运行，请等待完成。"),
        _ => json!({"value": true}),
    }
}

fn target_matches(settings: &Value, payload: &Value) -> bool {
    settings["store"] == payload["expectedStore"]
        && settings["command"] == payload["expectedCommand"]
}

// Validate a fresh snapshot after waiting for queued writes and for every
// caller joining a health scan. Never send a query or a key to a stale target.
fn plan(input: &Value) -> Value {
    let settings = &input["settings"];
    let payload = &input["payload"];
    let method = input["method"].as_str().unwrap_or_default();
    if input["configError"] == true {
        return rejected(503, "配置读取失败。请检查设置和密钥文件后重启 DSH。");
    }
    if matches!(
        method,
        "settings-set" | "recall" | "test-connection" | "health"
    ) && (payload.get("expectedStore").is_some() || payload.get("expectedCommand").is_some())
        && !target_matches(settings, payload)
    {
        return rejected(409, "记忆库或命令已变更，请刷新后核对目标。");
    }
    let key_change = matches!(method, "key-add" | "key-remove");
    let route = &settings["dshRoute"];
    let expected = &payload["expectedRoute"];
    let configured = input["keyCount"].as_u64().unwrap_or_default() > 0;
    if key_change
        || matches!(method, "distill" | "test-model")
        || (method == "settings-set" && !expected.is_null())
    {
        let mismatch = if route.is_object() {
            key_change
                || expected["provider"] != route["provider"]
                || expected["model"] != route["model"]
        } else {
            !expected.is_null()
                && (expected["baseUrl"] != settings["modelBaseUrl"]
                    || expected["model"] != settings["modelModel"])
        };
        if mismatch {
            return rejected(409, "整理模型已变更，请刷新后确认。");
        }
    }
    let mut plan = json!({});
    match method {
        "health" => {
            plan["scan"] = json!([
                settings["command"],
                settings["store"],
                payload["quick"] == true
            ])
        }
        "settings-set" => {
            if !payload["settings"].is_object() {
                return rejected(400, "请提供要保存的设置。");
            }
            plan["verify"] = payload["settings"]["dshRoute"].clone();
        }
        "key-add" if payload["key"].as_str().is_none_or(|s| s.trim().is_empty()) => {
            return rejected(400, "API Key 不能为空。")
        }
        "distill" | "test-model" => {
            if method == "test-model" && input["hasClient"] != true {
                return rejected(503, "模型客户端没有初始化。");
            }
            if route.is_null() && !configured {
                return rejected(400, "请先在“模型”页添加至少一个 API Key。");
            }
            if method == "distill" {
                if !target_matches(settings, payload) {
                    return rejected(409, "记忆库或命令已变更，请刷新页面后重新确认。");
                }
                plan["verify"] = route.clone();
                plan["checkBridge"] = json!(true);
            } else {
                plan["request"] = json!({"messages":[{"role":"user","content":"Reply with exactly: OK"}],"maxTokens":if route.is_object(){1024}else{32}});
            }
        }
        "recall" => {
            let clean = crate::recall::clean_query(payload["query"].as_str().unwrap_or_default());
            let max = settings["maxQueryChars"].as_u64().unwrap_or(2000) as usize;
            let mut used = 0;
            let query: String = clean
                .chars()
                .take_while(|c| {
                    used += c.len_utf16();
                    used <= max
                })
                .collect();
            if query.is_empty() {
                return rejected(400, "请输入有效的检索词。");
            }
            plan["query"] = json!(query);
        }
        _ => {}
    }
    json!({"value":plan})
}

pub fn dispatch(op: &str, input: Value) -> Result<Value, String> {
    match op {
        "endpoint" => Ok(endpoint(&input)),
        "admit" => Ok(admit(&input)),
        "plan" => Ok(plan(&input)),
        "current" => Ok(
            if input["before"]["store"] == input["after"]["store"]
                && input["before"]["command"] == input["after"]["command"]
            {
                json!({"value":true})
            } else {
                rejected(409, "记忆库或命令已变更，请刷新后核对目标。")
            },
        ),
        "rebuild" => Ok(json!(["modelModel", "modelBaseUrl", "dshRoute"]
            .iter()
            .any(|k| input["before"][*k] != input["after"][*k]))),
        "tested" => Ok(
            json!({"text":if input["text"].as_str().is_some_and(|t|t.trim()=="OK"){"OK"}else{""},"attempts":input["attempts"]}),
        ),
        _ => Err("unknown rpc operation".into()),
    }
}
