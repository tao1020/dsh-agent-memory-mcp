use super::*;
use chrono::Utc;
use rand::{rngs::OsRng, RngCore};
use std::{fs, path::Path};

pub const PREFIX: &str = "/agent-memory/v1";
pub const ROUTE: &str = "/agent-memory/v1/chat/completions";

fn name(v: &Value) -> &str {
    let raw = text(v).trim();
    match raw.split_once('/') {
        Some(("opencode-go" | "dsh-opencode-go" | "opencode" | "dsh-opencode-free", suffix)) => {
            suffix
        }
        _ => raw,
    }
}

fn parse(body: &Value, settings: &Value) -> Value {
    if body["stream"] == true {
        return error(
            400,
            "streaming_not_supported",
            "streaming is not supported by this bridge",
        );
    }
    let messages = list(&body["messages"]);
    if messages.is_empty() {
        return error(
            400,
            "invalid_messages",
            "messages must be a non-empty array",
        );
    }
    let (mut system, mut turns) = (Vec::new(), Vec::new());
    for msg in messages {
        let value = content(&msg["content"]);
        if value.is_empty() {
            continue;
        }
        match text(&msg["role"]) {
            "system" | "developer" => system.push(value),
            "assistant" => turns.push(("assistant", value)),
            _ => turns.push(("user", value)),
        }
    }
    let prompt = match turns.as_slice() {
        [] => {
            return error(
                400,
                "empty_prompt",
                "messages contain no user or assistant text",
            )
        }
        [(_, s)] => s.clone(),
        _ => turns
            .iter()
            .map(|(role, t)| format!("[{role}]\n{t}"))
            .collect::<Vec<_>>()
            .join("\n\n"),
    };
    let route = &settings["dshRoute"];
    let model = if route.is_object() {
        format!("{}/{}", text(&route["provider"]), text(&route["model"]))
    } else {
        let configured = name(&settings["modelModel"]);
        if configured.is_empty() {
            name(&body["model"])
        } else {
            configured
        }
        .to_owned()
    };
    if model.is_empty() {
        return error(
            400,
            "no_model",
            "no model configured: set the model in the plugin settings",
        );
    }
    let mut request = json!({"model":model,"messages":[{"role":"user","content":prompt}]});
    if !system.is_empty() {
        request["system"] = json!(system.join("\n\n"));
    }
    if let Some(n) = number(
        body.get("max_tokens")
            .filter(|n| !n.is_null())
            .or_else(|| body.get("max_completion_tokens")),
    ) {
        request["maxTokens"] = json!(n.clamp(1., 32768.) as u32);
    }
    if let Some(n) = number(body.get("temperature")) {
        request["temperature"] = json!(n.clamp(0., 2.));
    }
    json!({"value": request})
}

fn payload(result: &Value) -> Value {
    let now = Utc::now();
    let counts = usage(&result["usage"]);
    json!({"object":"chat.completion", "model":result["model"],
        "id":result["id"].as_str().map(str::to_owned).unwrap_or_else(||format!("chatcmpl-agent-memory-{}",now.timestamp_millis())),
        "created":result["created"].as_i64().unwrap_or_else(||now.timestamp()),
        "choices":[{"index":0,"message":{"role":"assistant","content":result["text"]},"finish_reason":result["finishReason"].as_str().unwrap_or("stop")}],
        "usage":{"prompt_tokens":counts["inputTokens"],"completion_tokens":counts["outputTokens"],"total_tokens":counts["totalTokens"]}})
}

fn authorize(req: &Value) -> Value {
    if !crate::rpc::loopback_host(text(&req["host"])) || !crate::rpc::local_peer(text(&req["peer"]))
    {
        error(403, "forbidden", "bridge is loopback-only")
    } else if req["method"] != "POST" {
        error(405, "method_not_allowed", "POST required")
    } else if req["authorization"] != format!("Bearer {}", text(&req["token"]))
        || text(&req["token"]).is_empty()
    {
        error(401, "unauthorized", "invalid bridge token")
    } else if text(&req["url"]).split('?').next() != Some(ROUTE) {
        error(404, "not_found", "not found")
    } else {
        Value::Null
    }
}

// Lock the stable directory, not bridge.json: publication replaces its inode.
// On macOS and Linux close releases flock even if the host crashes.
#[cfg(unix)]
fn lock_parent(file: &Path, publish: bool) -> std::io::Result<fs::File> {
    use std::{
        io,
        os::{
            fd::AsRawFd,
            unix::fs::{DirBuilderExt, OpenOptionsExt},
        },
        time::{Duration, Instant},
    };
    let parent = file.parent().ok_or(io::ErrorKind::InvalidInput)?;
    if publish {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)?;
    }
    let dir = fs::File::options()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(parent)?;
    let start = Instant::now();
    loop {
        // SAFETY: dir owns this open directory descriptor for the lock lifetime.
        if unsafe { libc::flock(dir.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(dir);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::WouldBlock || start.elapsed() >= Duration::from_secs(1) {
            return Err(error);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn discovery(op: &str, input: &Value) -> Result<Value, String> {
    let file = Path::new(text(&input["file"]));
    let info = &input["info"];
    let failed = || "cannot update bridge info".to_string();
    #[cfg(unix)]
    let _directory_lock = match lock_parent(file, op == "publish") {
        Ok(lock) => lock,
        Err(e) if op != "publish" && e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!(false))
        }
        Err(_) => return Err(failed()),
    };
    if op == "publish" {
        crate::private_file::write(file, info).map_err(|_| failed())?;
        return Ok(Value::Null);
    }
    let data = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound || op == "owns" => {
            return Ok(json!(false))
        }
        Err(_) => return Err(failed()),
    };
    let current: Value = serde_json::from_slice(&data).unwrap_or_default();
    let owned = current["token"] == info["token"]
        && current["url"] == info["url"]
        && !text(&info["token"]).is_empty();
    if op == "remove" && owned {
        fs::remove_file(file).map_err(|_| failed())?;
    }
    Ok(json!(owned))
}

pub fn dispatch(op: &str, input: Value) -> Result<Value, String> {
    Ok(match op {
        "name" => json!(name(&input)),
        "parse" => parse(&input["body"], &input["settings"]),
        "payload" => payload(&input),
        "authorize" => authorize(&input),
        "create" => {
            let origin = text(&input).trim_end_matches('/');
            let url = Url::parse(origin).map_err(|_| "invalid bridge origin")?;
            if !matches!(url.scheme(), "http" | "https")
                || !crate::rpc::loopback_host(url.host_str().unwrap_or_default())
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
                || url.path() != "/"
            {
                return Err("invalid bridge origin".into());
            }
            let mut bytes = [0_u8; 32];
            OsRng
                .try_fill_bytes(&mut bytes)
                .map_err(|_| "could not generate bridge token")?;
            let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            json!({"token":token,"url":format!("{origin}{PREFIX}"),"updatedAt":Utc::now().to_rfc3339()})
        }
        "publish" | "remove" | "owns" => discovery(op, &input)?,
        _ => return Err("unknown bridge operation".into()),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn replacement_and_cleanup_share_the_stable_directory_lock() {
        let store = tempfile::tempdir().unwrap();
        let file = store.path().join("bridge.json");
        let old = json!({"file":file,"info":{"url":"local","token":"old"}});
        let replacement = json!({"file":file,"info":{"url":"local","token":"new"}});
        discovery("publish", &old).unwrap();
        let guard = lock_parent(&file, false).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            tx.send(discovery("remove", &old)).unwrap();
        });
        assert!(matches!(
            rx.recv_timeout(std::time::Duration::from_millis(40)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        crate::private_file::write(&file, &replacement["info"]).unwrap();
        drop(guard);
        assert_eq!(rx.recv().unwrap().unwrap(), false);
        worker.join().unwrap();
        assert_eq!(discovery("owns", &replacement).unwrap(), true);
    }
}
