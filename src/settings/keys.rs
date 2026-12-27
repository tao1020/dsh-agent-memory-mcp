use super::{invalid, model, nonempty, Checked, SECRETS};
use chrono::{SecondsFormat, Utc};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use std::{collections::HashSet, sync::LazyLock};
use uuid::Uuid;

const MAX_KEYS: usize = 20;
// Stable within this host only; reading a legacy key must not rewrite its file.
fn legacy_id(key: &str) -> String {
    static SALT: LazyLock<[u8; 32]> = LazyLock::new(rand::random);
    let mut mac = Hmac::<Sha256>::new_from_slice(&*SALT).expect("fixed HMAC key length");
    mac.update(key.as_bytes());
    format!("{:x}", mac.finalize().into_bytes())
}

fn normalized(rows: &[Value]) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut records = Vec::new();
    for row in rows.iter().take(MAX_KEYS) {
        let Some(key) = nonempty(&row["key"]).map(str::trim) else {
            continue;
        };
        if !seen.insert(key) {
            continue;
        }
        let field = |name: &str| {
            row[name]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        };
        records.push(json!({
            "id":field("id").unwrap_or_else(|| legacy_id(key)), "key":key,
            "label":field("label").unwrap_or_default(),
            "createdAt":field("createdAt").unwrap_or_else(||Utc::now().to_rfc3339_opts(SecondsFormat::Millis,true))
        }));
    }
    records
}

pub(super) fn checked(input: &Value, previous: &[Value]) -> Checked<Vec<Value>> {
    let fail = || invalid(SECRETS);
    if input
        .get("version")
        .is_some_and(|v| v.as_f64() != Some(1.0))
        || input.get("opencodeKey").is_some_and(|v| !v.is_string())
        || input.get("keys").is_some_and(|v| !v.is_array())
        || (input.get("keys").is_none()
            && input.get("opencodeKey").is_none()
            && input != &json!({}))
    {
        return Err(fail());
    }
    let rows = list(&input["keys"]);
    let mut records = normalized(rows);
    if records.len() != rows.len() {
        return Err(fail());
    }
    if let Some(key) = nonempty(&input["opencodeKey"]).map(str::trim) {
        if rows.is_empty() {
            records = normalized(&[json!({"key":key,"label":"OpenCode key"})]);
        } else if !records.iter().any(|r| r["key"] == key) {
            return Err(fail());
        }
    }
    let sensitive: Vec<_> = previous.iter().chain(&records).cloned().collect();
    let mut ids = HashSet::new();
    for row in &mut records {
        if !ids.insert(row["id"].clone()) || unsafe_metadata(row, &sensitive) {
            return Err(fail());
        }
        row["label"] = json!(model::safe_key_label(&row["label"], &sensitive));
    }
    Ok(records)
}

fn unsafe_metadata(row: &Value, records: &[Value]) -> bool {
    records
        .iter()
        .filter_map(|v| nonempty(&v["key"]))
        .any(|key| {
            ["id", "createdAt"]
                .iter()
                .any(|field| row[*field].as_str().is_some_and(|s| s.contains(key.trim())))
        })
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(super) fn validate_key(input: &Value) -> Checked<()> {
    let key = input["key"].as_str().unwrap_or_default().trim();
    match key.encode_utf16().count() {
        0..=7 => Err(json!({"message":"API Key 太短。"})),
        8001.. => Err(json!({"message":"API Key 太长。"})),
        _ if !key.bytes().all(|b| b.is_ascii_graphic()) => {
            Err(json!({"message":"API Key 不能包含空白或非 ASCII 字符。","status":400}))
        }
        _ => Ok(()),
    }
}

pub(super) fn change(op: &str, input: &Value, current: &[Value]) -> Checked<Vec<Value>> {
    let mut next = current.to_vec();
    match op {
        "addKey" => {
            let key = input["key"].as_str().unwrap_or_default().trim();
            if current.iter().any(|r| r["key"] == key) {
                return Err(json!({"message":"这个 API Key 已经存在。"}));
            }
            if next.len() >= MAX_KEYS {
                return Err(json!({"message":format!("最多保存 {MAX_KEYS} 个 API Key。" )}));
            }
            next.push(json!({"id":Uuid::new_v4().to_string(),"key":key,"label":input["label"]}));
        }
        "removeKey" => {
            next.retain(|r| r["id"] != input["id"]);
            if next.len() == current.len() {
                return Err(json!({"message":"找不到这个 API Key。","status":404}));
            }
        }
        "saveKeys" => return checked(&json!({"keys":input["keys"]}), current),
        _ => return Err(invalid(SECRETS)),
    }
    checked(&json!({"keys":next}), current)
}

pub(super) fn mask(key: &str) -> Value {
    let units: Vec<_> = key.encode_utf16().collect();
    if units.len() <= 8 {
        return json!("••••••••");
    }
    json!(format!(
        "{}…{}",
        String::from_utf16_lossy(&units[..4]),
        String::from_utf16_lossy(&units[units.len() - 4..])
    ))
}
pub(super) fn public(keys: &Value) -> Value {
    let rows = list(keys);
    let visible = normalized(rows)
        .iter()
        .filter(|row| !unsafe_metadata(row, rows))
        .map(|row| {
            json!({
                "id": row["id"], "createdAt": row["createdAt"],
                "label": model::safe_key_label(&row["label"], rows),
                "masked": mask(row["key"].as_str().unwrap_or_default())
            })
        })
        .collect();
    Value::Array(visible)
}
pub(super) fn summary(settings: &Value, keys: &Value) -> Value {
    let route = &settings["dshRoute"];
    if route.is_object() {
        return json!({"source":"dsh","provider":route["provider"],"model":route["model"],"sessionOnly":model::session_only(route["provider"].as_str().unwrap_or_default())});
    }
    let count = normalized(list(keys)).len();
    json!({"source":"plugin","baseUrl":settings["modelBaseUrl"],"model":settings["modelModel"],"keyCount":count,"hasKeys":count>0})
}
