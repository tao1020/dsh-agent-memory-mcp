mod keys;
mod status;
mod storage;

use crate::{model, recall};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use url::Url;

type Checked<T> = Result<T, Value>;
const DOCS: &str = "https://github.com/tao1020/dsh-agent-memory-mcp#readme";
const SETTINGS: &str = "settings.json";
const SECRETS: &str = "secrets.json";

fn invalid(file: &str) -> Value {
    json!({"message":format!("{file} 格式无效，请检查或恢复原文件。"),"code":"INVALID_CONFIG"})
}
fn nonempty(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.trim().is_empty())
}
fn home(env: &Value) -> PathBuf {
    nonempty(&env["dsh"])
        .or_else(|| nonempty(&env["initial"]))
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env["home"].as_str().unwrap_or_default()).join(".dsh"))
}
fn defaults(env: &Value) -> Value {
    let user = Path::new(env["home"].as_str().unwrap_or_default());
    let mut result = recall::defaults();
    let first = |v: &Value, a: PathBuf, b: PathBuf, fallback: PathBuf| {
        nonempty(v)
            .map(PathBuf::from)
            .into_iter()
            .chain([a, b])
            .find(|p| p.exists())
            .unwrap_or(fallback)
    };
    result["command"] = json!(first(
        &env["bin"],
        user.join("code/upstream/agent-memory/.venv/bin/mem"),
        user.join(".local/bin/mem"),
        "mem".into()
    ));
    let store = user.join("agent-memory-store");
    result["store"] = json!(first(
        &env["store"],
        store.clone(),
        home(env).join("agent-memory-store"),
        store
    ));
    result["modelBaseUrl"] = json!(model::DEFAULT_MODEL_BASE_URL);
    result["modelModel"] = json!(model::DEFAULT_MODEL_NAME);
    result["docsUrl"] = json!(DOCS);
    result["dshRoute"] = Value::Null;
    result
}
fn text(value: &Value, fallback: &str, max: usize) -> String {
    match nonempty(value) {
        Some(s) => String::from_utf16_lossy(&s.trim().encode_utf16().take(max).collect::<Vec<_>>()),
        None => fallback.to_string(),
    }
}
fn http(value: &Value, fallback: &str) -> String {
    let candidate = text(value, fallback, 2000);
    if Url::parse(&candidate).is_ok_and(|url| matches!(url.scheme(), "http" | "https")) {
        candidate
    } else {
        fallback.to_owned()
    }
}
fn merge(target: &mut Value, other: &Value) {
    if let (Some(dest), Some(src)) = (target.as_object_mut(), other.as_object()) {
        dest.extend(src.clone());
    }
}

pub fn normalize_settings(raw: &Value, defaults: &Value) -> Value {
    let mut input = defaults.clone();
    merge(&mut input, raw);
    // JavaScript Number() also accepts unsigned hexadecimal, binary and octal.
    for name in [
        "timeoutMs",
        "limit",
        "maxItems",
        "maxChars",
        "maxQueryChars",
        "dedupeTtlMs",
        "tailMessages",
        "minScore",
    ] {
        if let Some(n) = input[name].as_str().and_then(numeric) {
            input[name] = json!(n);
        }
    }
    let mut out = recall::normalize_config(&input);
    for key in ["command", "store"] {
        out[key] = json!(text(
            &raw[key],
            defaults[key].as_str().unwrap_or_default(),
            4096
        ));
    }
    out["modelBaseUrl"] = json!(http(
        &raw["modelBaseUrl"],
        nonempty(&defaults["modelBaseUrl"]).unwrap_or(model::DEFAULT_MODEL_BASE_URL)
    ));
    out["modelModel"] = json!(text(
        &raw["modelModel"],
        nonempty(&defaults["modelModel"]).unwrap_or(model::DEFAULT_MODEL_NAME),
        200
    ));
    out["docsUrl"] = json!(http(
        &raw["docsUrl"],
        nonempty(&defaults["docsUrl"]).unwrap_or(DOCS)
    ));
    out["dshRoute"] = input["dshRoute"].clone();
    // Recall supplies the same bounds, but invalid overrides revert to bundle values.
    for name in [
        "timeoutMs",
        "limit",
        "maxItems",
        "maxChars",
        "maxQueryChars",
        "dedupeTtlMs",
        "tailMessages",
    ] {
        if raw.get(name).is_none() || raw[name].is_object() || nonempty(&input[name]).is_some() {
            if let Some(value) = defaults.get(name) {
                out[name] = value.clone();
            } else {
                out.as_object_mut().unwrap().remove(name);
            }
        }
    }
    out
}
fn numeric(s: &str) -> Option<f64> {
    let s = s.trim();
    if let Ok(n) = s.parse::<f64>() {
        return n.is_finite().then_some(n);
    }
    let radix = match s.as_bytes() {
        [b'0', b'x' | b'X', _, ..] => 16,
        [b'0', b'b' | b'B', _, ..] => 2,
        [b'0', b'o' | b'O', _, ..] => 8,
        _ => return None,
    };
    let n = s[2..].chars().try_fold(0.0, |acc, digit| {
        Some(acc * f64::from(radix) + f64::from(digit.to_digit(radix)?))
    })?;
    n.is_finite().then_some(n)
}
fn known(input: &Value, base: &Value) -> Value {
    let mut result = json!({});
    if let Some(obj) = input.as_object() {
        for (key, value) in obj {
            if base.get(key).is_some() {
                result[key] = value.clone();
            }
        }
    }
    result
}
fn validate(input: &Value, base: &Value) -> Checked<()> {
    let fail = || invalid(SETTINGS);
    if !input.is_object()
        || (!input["dshRoute"].is_null() && !model::valid_route(&input["dshRoute"]))
    {
        return Err(fail());
    }
    for name in ["store", "command"] {
        if let Some(v) = input.get(name) {
            let s = nonempty(v).ok_or_else(fail)?;
            if s.contains('\0') || s.encode_utf16().count() > 4096 {
                return Err(fail());
            }
        }
    }
    if let Some(v) = input.get("modelBaseUrl") {
        let s = v.as_str().ok_or_else(fail)?;
        let url = Url::parse(s).map_err(|_| fail())?;
        if !matches!(url.scheme(), "https" | "http")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some_and(|s| !s.is_empty())
            || url.fragment().is_some_and(|s| !s.is_empty())
            || s.encode_utf16().count() > 2000
        {
            return Err(fail());
        }
    }
    let old = &input["opencodeKey"];
    if !(old.is_null() || old == "" || old == false || old == 0)
        || (!input["keys"].is_null() && !input["keys"].as_array().is_some_and(Vec::is_empty))
    {
        return Err(fail());
    }
    for (name, value) in input.as_object().unwrap() {
        let valid = match base.get(name) {
            Some(Value::Number(_)) => {
                value.is_number() || value.as_str().and_then(numeric).is_some()
            }
            Some(Value::String(_)) => value.is_string(),
            Some(Value::Bool(_)) => value.is_boolean(),
            _ => true,
        };
        if !valid {
            return Err(fail());
        }
    }
    Ok(())
}

pub fn dispatch(op: &str, input: Value) -> Result<Value, String> {
    let env = &input["env"];
    let dir = home(env).join("agent-memory");
    let settings = &input["settings"];
    let records = &input["keys"];
    Ok(match op {
        "defaults" => defaults(env),
        "files" => json!({"dir":dir,"settings":dir.join(SETTINGS),"secrets":dir.join(SECRETS)}),
        "normalize" => normalize_settings(settings, &input["defaults"]),
        "mask" => keys::mask(input["key"].as_str().unwrap_or_default()),
        "publicKeys" => keys::public(records),
        "publicSettings" => {
            let mut out = known(settings, &input["base"]);
            let visible = keys::public(records);
            out["keyCount"] = json!(visible.as_array().unwrap().len());
            out["keys"] = visible;
            out
        }
        "modelSummary" => keys::summary(settings, records),
        "status" => status::build(&input, &dir),
        "loadKeys" | "saveKeys" | "addKey" | "removeKey" | "loadSettings" | "saveSettings" => {
            match storage::run(op, &input, &dir) {
                Ok(value) => json!({"value":value}),
                Err(error) => json!({"error":error}),
            }
        }
        _ => return Err(format!("unknown settings operation: {op}")),
    })
}
