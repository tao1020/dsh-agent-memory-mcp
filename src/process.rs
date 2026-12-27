//! Bound both pipes independently. Never include argv, stdout, or stderr in errors.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{io, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
pub enum Failure {
    Missing,
    Io,
    Limit,
    Timeout,
    Cancelled,
    Exit(i32),
}

impl Failure {
    pub fn message(&self) -> String {
        match self {
            Self::Missing => {
                "找不到 mem 可执行文件；请在设置里填写 Python venv 的 mem 路径。".into()
            }
            Self::Io => "mem 命令失败，请检查命令路径、记忆库和版本。".into(),
            Self::Limit => "mem 输出过大，请检查记忆库和命令版本。".into(),
            Self::Timeout => "mem 命令超时被终止。".into(),
            Self::Cancelled => "mem 命令已取消。".into(),
            Self::Exit(code) => format!("mem 命令失败（退出码 {code}）。"),
        }
    }

    pub fn error(&self) -> Value {
        let code = match self {
            Self::Missing => json!("ENOENT"),
            Self::Limit => json!("ERR_CHILD_PROCESS_STDIO_MAXBUFFER"),
            Self::Timeout => json!("ETIMEDOUT"),
            Self::Cancelled => json!("ABORT_ERR"),
            Self::Exit(code) => json!(code),
            Self::Io => json!("EIO"),
        };
        json!({"message":self.message(), "code":code, "killed":matches!(self, Self::Timeout), "public":true})
    }
}

async fn read(pipe: impl tokio::io::AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut bytes = Vec::new();
    pipe.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| Failure::Io)?;
    if bytes.len() > limit {
        Err(Failure::Limit)
    } else {
        Ok(bytes)
    }
}

pub async fn run(
    settings: &Value,
    args: &[&str],
    timeout_ms: u64,
    limit: usize,
    cancel: &CancellationToken,
) -> Result<String, Failure> {
    if cancel.is_cancelled() {
        return Err(Failure::Cancelled);
    }
    let mut cmd = Command::new(settings["command"].as_str().ok_or(Failure::Missing)?);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(store) = settings["store"].as_str().filter(|s| !s.is_empty()) {
        cmd.env("AGENT_MEMORY_STORE", store);
    }
    if args.first() == Some(&"distill") {
        cmd.env("GEMINI_API_KEY", "local-agent-memory");
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => Failure::Missing,
        _ => Failure::Io,
    })?;
    let stdout = child.stdout.take().ok_or(Failure::Io)?;
    let stderr = child.stderr.take().ok_or(Failure::Io)?;
    let collect = async {
        let (out, _, status) = tokio::try_join!(read(stdout, limit), read(stderr, limit), async {
            child.wait().await.map_err(|_| Failure::Io)
        })?;
        if !status.success() {
            return Err(status.code().map_or(Failure::Io, Failure::Exit));
        }
        String::from_utf8(out).map_err(|_| Failure::Io)
    };
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Failure::Cancelled),
        result = timeout(Duration::from_millis(timeout_ms), collect) => result.unwrap_or(Err(Failure::Timeout)),
    };
    if result.is_err() && child.id().is_some() {
        // Also reap on timeout/overflow rather than waiting for the runtime's orphan queue.
        let _ = child.kill().await;
    }
    result
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Arguments {
    args: Vec<String>,
    max_buffer: usize,
    timeout_ms: u64,
}

pub async fn invoke(input: Value, cancel: &CancellationToken) -> Result<Value, String> {
    let options = Arguments::deserialize(&input).map_err(|_| "invalid process options")?;
    let args: Vec<_> = options.args.iter().map(String::as_str).collect();
    Ok(
        match run(
            &input,
            &args,
            options.timeout_ms.min(120_000),
            options.max_buffer.min(8 << 20),
            cancel,
        )
        .await
        {
            Ok(out) => json!({"value":out}),
            Err(error) => json!({"error":error.error()}),
        },
    )
}
