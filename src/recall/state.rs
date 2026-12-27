use super::{hits, number, query, truthy};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};

// Only fingerprints and injection metadata survive a lookup, not questions or abstracts.
type Key = [u8; 32];
fn digest(v: Value) -> Key {
    Sha256::digest(v.to_string()).into()
}
fn version(hit: &Value) -> Key {
    let body = if truthy(&hit["abstract"]) {
        &hit["abstract"]
    } else {
        &hit["content"]
    };
    digest(json!([hit["updated"], body]))
}
struct Entry {
    name: String,
    version: Key,
    at: i64,
    anchor: u64,
}
struct Active {
    agent: Key,
    fingerprint: Option<Key>,
    started: i64,
    scope: Key,
}
fn scope(opts: &Value) -> Key {
    digest(json!([opts["store"], opts["command"]]))
}

#[derive(Default)]
struct Session {
    pending: Option<(Value, Value, u64)>,
    anchors: VecDeque<(u64, u64)>,
    summary: Option<(u64, Value, HashSet<u64>)>,
}
impl Session {
    fn observe(&mut self, e: &Value) -> Option<HashSet<u64>> {
        // Only the next event can commit a summary. Ignore citation ranges.
        let summary = self.summary.take();
        let seq = e["seq"].as_u64().filter(|n| *n <= 9_007_199_254_740_991)?;
        if e["type"] == "compaction/summary"
            && truthy(&e["compactionId"])
            && !self.anchors.is_empty()
        {
            let removed: HashSet<_> = e["shadowedSeqs"]
                .as_array()?
                .iter()
                .filter_map(Value::as_u64)
                .filter(|n| self.anchors.iter().any(|(s, _)| s == n))
                .collect();
            if !removed.is_empty() {
                self.summary = Some((seq, e["compactionId"].clone(), removed))
            }
        } else if e["type"] == "user/message" {
            if let Some((prev, id, removed)) = summary {
                if seq == prev + 1
                    && e["op"] == "replace"
                    && e["kind"] == "compact-checkpoint"
                    && e["sourceId"] == id
                {
                    let mut released = HashSet::new();
                    self.anchors.retain(|(n, anchor)| {
                        if removed.contains(n) {
                            released.insert(*anchor);
                            false
                        } else {
                            true
                        }
                    });
                    return Some(released);
                }
            }
            if let Some((id, kind, anchor)) = &self.pending {
                if e["id"] == *id && e["kind"] == *kind {
                    self.anchors.retain(|(n, _)| *n != seq);
                    self.anchors.push_back((seq, *anchor));
                    self.pending = None;
                    if self.anchors.len() > 128 {
                        self.anchors.pop_front();
                    }
                }
            }
        }
        None
    }
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    requests: u64,
    injected: u64,
    items: usize,
    empty: u64,
    skipped: u64,
    failed: u64,
    timed_out: u64,
    last_ms: i64,
}
#[derive(Default)]
pub struct Handler {
    active: HashMap<u64, Active>,
    recent: VecDeque<(Key, VecDeque<Entry>)>,
    completed: VecDeque<(Key, i64)>,
    sessions: VecDeque<(u64, Session)>,
    stats: Stats,
}
impl Handler {
    fn begin(&mut self, input: &Value) -> Value {
        let opts = &input["options"];
        let header = &input["header"];
        let child = header["origin"] == "subagent"
            || number(&header["depth"]).is_some_and(|n| n > 0.)
            || (truthy(&header["parent"])
                && header["origin"] != "side"
                && header["origin"] != "rewind");
        if !truthy(&opts["enabled"]) || (truthy(&opts["skipSubagents"]) && child) {
            return Value::Null;
        }
        let now = input["now"].as_i64().unwrap_or_default();
        let agent = digest(json!([opts["store"], opts["command"], input["agent"]]));
        if !truthy(&input["question"])
            || self.active.len() >= 4
            || self.active.values().any(|a| a.agent == agent)
        {
            self.stats.skipped += 1;
            return Value::Null;
        }
        let window = opts["dedupeTtlMs"].as_i64().unwrap_or_default().min(30000);
        let fingerprint = (window > 0
            && truthy(&input["sessionId"])
            && input["ids"]
                .as_array()
                .is_some_and(|ids| ids.iter().all(truthy)))
        .then(|| digest(json!([agent, input["ids"], input["question"]])));
        if fingerprint.is_some_and(|key| {
            self.completed
                .iter()
                .any(|(k, t)| *k == key && now.saturating_sub(*t) < window)
        }) {
            self.stats.skipped += 1;
            return Value::Null;
        }
        let mut plan = query::compose(input);
        if !truthy(&plan["query"]) {
            self.stats.skipped += 1;
            return Value::Null;
        }
        self.stats.requests += 1;
        let id = self.stats.requests;
        self.active.insert(
            id,
            Active {
                agent,
                fingerprint,
                started: now,
                scope: scope(opts),
            },
        );
        plan["id"] = json!(id);
        plan["timeoutMs"] = json!(opts["timeoutMs"].as_u64().unwrap_or(1500).min(1500));
        plan
    }

    fn finish(&mut self, input: &Value) -> Option<Value> {
        let id = input["id"].as_u64()?;
        let active = self.active.remove(&id)?;
        let now = input["now"].as_i64().unwrap_or_default();
        self.stats.last_ms = now.saturating_sub(active.started).max(0);
        let opts = &input["options"];
        if input["aborted"] == true {
            self.stats.skipped += 1;
            return None;
        }
        if input["failed"] == true {
            self.stats.failed += 1;
            if input["name"] == "TimeoutError"
                || input["code"] == "ETIMEDOUT"
                || (input["killed"] == true && input["signal"] == "SIGKILL")
            {
                self.stats.timed_out += 1
            }
            return None;
        }
        if !truthy(&opts["enabled"]) || scope(opts) != active.scope {
            self.stats.skipped += 1;
            return None;
        }
        if let Some(key) = active.fingerprint {
            self.completed.retain(|(k, _)| *k != key);
            self.completed.push_back((key, now));
            if self.completed.len() > 256 {
                self.completed.pop_front();
            }
        }
        let ttl = opts["dedupeTtlMs"].as_i64().unwrap_or_default();
        if ttl == 0 {
            self.recent.retain(|(k, _)| *k != active.agent)
        }
        let mut recent = self.recent.iter_mut().find(|(k, _)| *k == active.agent);
        if let Some((_, rows)) = recent.as_deref_mut() {
            rows.retain(|r| now.saturating_sub(r.at) < ttl)
        }
        let Some(packed) = hits::pack(input, |name, hit| {
            recent.as_ref().is_some_and(|(_, rows)| {
                rows.iter()
                    .any(|r| r.name == name && r.version == version(hit))
            })
        }) else {
            self.stats.empty += 1;
            return None;
        };
        let uuid = input["uuid"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        if ttl > 0 {
            if let Some(session) = input["session"].as_u64() {
                let mut state = self
                    .sessions
                    .iter()
                    .position(|(k, _)| *k == session)
                    .and_then(|i| self.sessions.remove(i))
                    .map(|(_, s)| s)
                    .unwrap_or_default();
                state.pending = Some((json!(uuid), opts["sourceKind"].clone(), id));
                self.sessions.push_back((session, state));
                if self.sessions.len() > 256 {
                    self.sessions.pop_front();
                }
            }
            let mut entries = self
                .recent
                .iter()
                .position(|(k, _)| *k == active.agent)
                .and_then(|i| self.recent.remove(i))
                .map(|(_, rows)| rows)
                .unwrap_or_default();
            for (name, hit) in &packed.selected {
                entries.retain(|r| r.name != *name);
                entries.push_back(Entry {
                    name: name.clone(),
                    version: version(hit),
                    at: now,
                    anchor: id,
                });
                if entries.len() > 128 {
                    entries.pop_front();
                }
            }
            self.recent.push_back((active.agent, entries));
            if self.recent.len() > 256 {
                self.recent.pop_front();
            }
        }
        self.stats.injected += 1;
        self.stats.items += packed.selected.len();
        Some(
            json!({"id":uuid,"role":"user","content":[{"type":"text","text":packed.text}],"source":{"kind":opts["sourceKind"],"form":"recall"}}),
        )
    }

    pub fn dispatch(&mut self, op: &str, input: Value) -> Result<Value, String> {
        Ok(match op {
            "begin" => self.begin(&input),
            "finish" => self.finish(&input).unwrap_or_default(),
            "stats" => json!(self.stats),
            "event" => {
                if let Some(removed) = self
                    .sessions
                    .iter_mut()
                    .find(|(k, _)| Some(*k) == input["session"].as_u64())
                    .and_then(|(_, s)| s.observe(&input))
                {
                    for (_, entries) in &mut self.recent {
                        entries.retain(|r| !removed.contains(&r.anchor));
                    }
                }
                Value::Null
            }
            _ => return Err("unknown recall state operation".into()),
        })
    }
}
