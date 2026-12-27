//! `mem inspect` rewrites the summary. Only open the existing SQLite index read-only.
use crate::process;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

type Section = Result<Value, String>;
const INDEX_ERROR: &str = "无法只读打开记忆索引。";
const FORMAT_ERROR: &str = "mem 返回的 JSON 格式不符合预期。";

async fn inspect(settings: &Value) -> Section {
    let path = Path::new(settings["store"].as_str().ok_or(INDEX_ERROR)?)
        .join(".index")
        .join("index.db");
    tokio::task::spawn_blocking(move || -> rusqlite::Result<Value> {
        let db = Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        db.busy_timeout(Duration::from_secs(2))?;
        db.query_row("SELECT count(*), count(invalid_at), (SELECT count(*) FROM files),
          (SELECT count(*) - count(DISTINCT name) FROM files) FROM records",[], |row| {
            let total:i64=row.get(0)?;
            let invalid:i64=row.get(1)?;
            Ok(json!({"total":total,"invalid":invalid,"active":total-invalid,"files":row.get::<_,i64>(2)?,
                "duplicates":row.get::<_,i64>(3)?,"dangling":null,"unreadable":null}))
        })
    }).await.map_err(|_|INDEX_ERROR)?.map_err(|_|INDEX_ERROR.to_owned())
}

fn string(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}
fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.trim().parse().ok())
        .filter(|n| n.is_finite())
}

fn dream(v: &Value) -> Section {
    let status = string(&v["status"]).ok_or(FORMAT_ERROR)?;
    let error = string(&v["last_error"]).map(|_| "上次运行失败，请检查本机记录。");
    Ok(
        json!({"status":status,"sessionsSince":number(&v["sessions_since"]),"completedSessions":number(&v["completed_sessions"]),
        "lastCompletedAt":string(&v["last_completed_at"]),"lastError":error,"writeSettled":v["write_settled"].as_bool()}),
    )
}

fn proposals(v: &Value) -> Section {
    let rows = v["proposals"].as_array().ok_or(FORMAT_ERROR)?;
    let mut counts = std::collections::BTreeMap::new();
    for row in rows {
        *counts
            .entry(string(&row["kind"]).unwrap_or("unknown"))
            .or_insert(0usize) += 1;
    }
    let sample:Vec<_>=rows.iter().take(20).map(|row|{
        let targets:Vec<_>=row["targets"].as_array().into_iter().flatten().map(|v|v.as_str().map_or_else(||v.to_string(),str::to_owned)).collect();
        json!({"id":string(&row["id"]),"kind":string(&row["kind"]),"reason":string(&row["reason"]),
            "targets":targets,"evidence":string(&row["evidence"])})
    }).collect();
    Ok(json!({"count":rows.len(),"byKind":counts,"sample":sample}))
}

async fn section(
    settings: &Value,
    cmd: &str,
    ms: u64,
    cancel: &CancellationToken,
    parse: fn(&Value) -> Section,
) -> Section {
    let raw = process::run(settings, &[cmd, "--json"], ms, 4 << 20, cancel)
        .await
        .map_err(|e| e.message())?;
    parse(&serde_json::from_str(&raw).map_err(|_| FORMAT_ERROR)?)
}

async fn health(settings: &Value, quick: bool, cancel: &CancellationToken) -> Value {
    let status = section(settings, "dream-status", 5000, cancel, dream);
    let (dream, index, suggestions) = if quick {
        (status.await, Ok(Value::Null), Ok(Value::Null))
    } else {
        tokio::join!(
            status,
            inspect(settings),
            section(settings, "proposals", 90_000, cancel, proposals)
        )
    };
    let mut errors = vec![];
    let mut keep = |cmd: &str, result: Section| {
        result.unwrap_or_else(|message| {
            errors.push(json!({"cmd":cmd,"message":message}));
            Value::Null
        })
    };
    let dream = keep("dream-status", dream);
    let inspect = keep("inspect", index);
    let proposals = keep("proposals", suggestions);
    json!({"quick":quick,"dream":dream,"inspect":inspect,"proposals":proposals,"errors":errors})
}

pub async fn execute(input: Value, cancel: &CancellationToken) -> Result<Value, String> {
    let settings = &input["settings"];
    let start = Instant::now();
    let mut value = match input["method"].as_str() {
        Some("health") => health(settings, input["quick"] == true, cancel).await,
        Some("test-connection") => {
            let (index, help) = tokio::join!(
                inspect(settings),
                process::run(settings, &["--help"], 5000, 4 << 20, cancel)
            );
            if let Err(e) = help {
                return Ok(json!({"error":e.error()}));
            }
            let row = match index {
                Ok(row) => row,
                Err(message) => return Ok(json!({"error":{"message":message}})),
            };
            json!({"summary":{"total":row["total"],"active":row["active"],"invalid":row["invalid"]},"preview":null})
        }
        Some("distill") => {
            if input["ownsBridge"] != true {
                return Ok(json!({"error": {
                    "status": 412, "message": "本机模型桥未就绪或已切换实例。"
                }}));
            }
            let max = (number(&input["max"]).unwrap_or(3.) as i64)
                .clamp(1, 10)
                .to_string();
            let out = process::run(
                settings,
                &["distill", "--drain", "--max", &max, "--json"],
                120_000,
                8 << 20,
                cancel,
            )
            .await;
            let raw = match out {
                Ok(raw) => raw,
                Err(e) => return Ok(json!({"error":e.error()})),
            };
            let parsed: Value = serde_json::from_str(&raw).unwrap_or_default();
            let Some(rows) = parsed["drained"].as_array() else {
                return Ok(
                    json!({"error":{"status":502,"message":"整理结果不明确，请先检查队列，不要重复提交。"}}),
                );
            };
            json!({"count":rows.len(),"preview":format!("本次处理了 {} 个任务。",rows.len())})
        }
        _ => return Err("unknown worker operation".into()),
    };
    value["elapsedMs"] = json!(start.elapsed().as_millis() as u64);
    Ok(json!({"value":value}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn count_all_suggestions_but_expose_at_most_twenty() {
        let rows = vec![json!({"kind":"__proto__", "id":"item", "private":"not public"}); 25];
        let out = proposals(&json!({"proposals":rows})).unwrap();
        assert_eq!(out["byKind"]["__proto__"], 25);
        assert_eq!(out["sample"].as_array().unwrap().len(), 20);
        assert!(!out.to_string().contains("not public"));
    }

    #[test]
    fn rejects_invalid_dream_and_sanitizes_diagnostics() {
        assert!(dream(&json!({"status":false})).is_err());
        let out =
            dream(&json!({"status":"idle","last_error":"private argv", "sessions_since":"NaN"}))
                .unwrap();
        assert!(!out.to_string().contains("private argv"));
        assert!(out["sessionsSince"].is_null());
    }
}
