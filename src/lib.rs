use napi_derive::napi;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

mod health;
mod http;
mod model;
mod private_file;
mod process;
mod recall;
mod rpc;
mod settings;

fn dispatch(name: &str, input: Value) -> Result<Value, String> {
    match name.split_once('.') {
        Some(("rpc", op)) => rpc::dispatch(op, input),
        Some(("model", op)) => model::dispatch(op, input),
        Some(("settings", op)) => settings::dispatch(op, input),
        Some(("recall", op)) => recall::dispatch(op, input),
        _ => Err("unknown operation".into()),
    }
}

fn decode(input: &str) -> napi::Result<Value> {
    serde_json::from_str(input).map_err(|_| napi::Error::from_reason("invalid native input"))
}

#[napi]
pub fn call(name: String, input: String) -> napi::Result<String> {
    dispatch(&name, decode(&input)?)
        .map(|value| value.to_string())
        .map_err(napi::Error::from_reason)
}

// Each installed listener owns its bounded history; disposal drops it with the handle.
#[napi]
#[derive(Default)]
pub struct RecallState {
    inner: recall::Handler,
}

#[napi]
impl RecallState {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[napi]
    pub fn call(&mut self, name: String, input: String) -> napi::Result<String> {
        self.inner
            .dispatch(&name, decode(&input)?)
            .map(|value| value.to_string())
            .map_err(napi::Error::from_reason)
    }
}

// A per-invocation handle avoids shared request IDs across multiple DSH hosts.
#[napi]
#[derive(Default)]
pub struct Request {
    cancel: CancellationToken,
}

#[napi]
impl Request {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[napi]
    pub fn abort(&self) {
        self.cancel.cancel();
    }

    #[napi]
    pub async fn run(&self, name: String, input: String) -> napi::Result<String> {
        let args = decode(&input)?;
        let result = match name.as_str() {
            "process.run" => process::invoke(args, &self.cancel).await,
            "recall.lookup" => recall::lookup(args, false, &self.cancel).await,
            "recall.preview" => recall::lookup(args, true, &self.cancel).await,
            "http.model" => http::model(args, &self.cancel).await,
            "model.complete" => model::complete(args, &self.cancel).await,
            "rpc.execute" => health::execute(args, &self.cancel).await,
            _ => tokio::task::spawn_blocking(move || dispatch(&name, args))
                .await
                .map_err(|_| napi::Error::from_reason("native worker failed"))?,
        };
        result
            .map(|value| value.to_string())
            .map_err(napi::Error::from_reason)
    }
}
