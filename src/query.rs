use regex::{Captures, Regex};
use serde_json::{json, Value};
use std::sync::LazyLock;

macro_rules! re {
    ($pattern:literal) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
        &*RE
    }};
}

// Keep inline redaction markers until folded fields have been consumed. Otherwise
// an already redacted credential would eat the following unrelated question.
fn assignments(text: &str) -> String {
    let text = re!(r"\r\n?|\u2028|\u2029").replace_all(text, "\n");
    let text = re!(r"\\[ \t]*\n[ \t]*").replace_all(&text, " ");
    let text = re!(r"\n([^\S\n]*[:=])").replace_all(&text, " $1");
    let mut lines = text.split('\n').peekable();
    let mut out = vec![];
    let key = re!(
        r#"(?i)(?-u:\b)(?:authorization|cookie|(?:[a-z0-9_-]{1,64}[_-])?(?:api[ _-]?key|secret_access_key|access_key_id|(?:access|refresh|id)?token|password|(?:client)?secret))['"]?\s*[:=]\s*(.*)$"#
    );
    let indent = |s: &str| len(&s[..s.len() - s.trim_start().len()]);
    while let Some(line) = lines.next() {
        let Some(field) = key.captures(line) else {
            out.push(line);
            continue;
        };
        out.push(&line[..field.get(0).unwrap().start()]);
        let value = &field[1];
        let block = re!(r"^[|>][1-9+-]{0,2}\s*(?:#.*)?$").is_match(value);
        if !block && !value.is_empty() && !re!(r"(?i)^(?:bearer|basic)\s*$").is_match(value) {
            continue;
        }
        let mut removed = false;
        while let Some(&next) = lines.peek() {
            if next.trim().is_empty() {
                lines.next();
                continue;
            }
            let nested = indent(next) > indent(line);
            if !nested && (block || removed) {
                break;
            }
            lines.next();
            removed = true;
            if !nested {
                break;
            }
        }
    }
    out.join("\n")
}

// Basic followed by an ordinary English word is not necessarily a credential.
fn basic_auth(value: &str) -> bool {
    if value.ends_with('=') {
        return true;
    }
    let (mut bits, mut n) = (0u16, 0);
    for b in value.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => break,
        };
        bits = (bits << 6) | v as u16;
        n += 6;
        if n >= 8 {
            n -= 8;
            if (bits >> n) as u8 == b':' {
                return true;
            }
        }
    }
    false
}

pub fn clean_query(text: &str) -> String {
    // ECMAScript treats BOM as whitespace. Normalize before credential rules,
    // not just when collapsing the redacted result.
    let text = re!(r"\uFEFF").replace_all(text, " ");
    let text =
        re!(r"(?is)<relevant-memories>.*?(?:</relevant-memories>|$)").replace_all(&text, "\0");
    let text = re!(r"(?s)```.*?(?:```|$)|~~~.*?(?:~~~|$)").replace_all(&text, "\0");
    let text =
        re!(r"(?is)-----BEGIN [^-\n]*PRIVATE KEY-----.*?(?:-----END [^-\n]*PRIVATE KEY-----|$)")
            .replace_all(&text, "\0");
    let text = assignments(&text);
    let text = re!(r"[a-zA-Z0-9_+.-]+://\S+").replace_all(&text, |c: &Captures| {
        let visible = c[0].split(['?', '#']).next().unwrap();
        if re!(r"://[^/?#]*@").is_match(visible) {
            " ".to_owned()
        } else {
            visible.to_owned()
        }
    });
    let text =
        re!(r"(?i)(?-u:\b)basic[ \t]+([a-z0-9+/]+={0,2})").replace_all(&text, |c: &Captures| {
            if basic_auth(&c[1]) {
                " ".to_owned()
            } else {
                c[0].to_owned()
            }
        });
    let text =
        re!(r"(?:^|\s)(?:(?:-u|--user)(?:[ \t]+|=)|-u[^\s:]+:)[^\n]*").replace_all(&text, " ");
    let text = re!(r"(?i)--(?:password|(?:(?:access|refresh|id)[-_]?)?token|api[-_]?key|(?:client[-_]?)?secret)(?:\s+|=)[^\n]*").replace_all(&text," ");
    let text = re!(r"(?i)(?-u:\b)(?:bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{8,})")
        .replace_all(&text, " ");
    re!(r"[\s\x00\uFEFF]+")
        .replace_all(&text, " ")
        .trim()
        .to_owned()
}

pub fn len(s: &str) -> usize {
    s.encode_utf16().count()
}
pub fn prefix(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(n).collect::<Vec<_>>())
}

pub fn terms(text: &str, segments: &Value) -> Vec<(String, u32)> {
    let filler = re!(
        r"(?i)^(这个|那个|什么|怎么|如何|一下|就是|之前|以前|可以|只要|帮我|很多|哪些|需要|the|and|how|what|with|this|that|for|can|you|please)$"
    );
    let mut terms: Vec<(String, u32)> = vec![];
    fn add(terms: &mut Vec<(String, u32)>, term: &str, score: u32) {
        if let Some(pair) = terms.iter_mut().find(|p| p.0 == term) {
            pair.1 = score
        } else {
            terms.push((term.to_owned(), score))
        }
    }
    for m in re!(r"(?i-u)[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+|[a-z]{3,}").find_iter(text) {
        let term = m.as_str();
        if !filler.is_match(term) && term.len() < 48 {
            add(&mut terms, term, 4)
        }
        if terms.len() >= 12 {
            break;
        }
    }
    let mut prev = "";
    for word in segments
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if terms.len() >= 40 {
            break;
        }
        if !re!(r"^\p{Script=Han}{2,}$").is_match(word) || filler.is_match(word) {
            prev = "";
            continue;
        }
        add(&mut terms, word, 1);
        if !prev.is_empty() {
            add(&mut terms, &format!("{prev}{word}"), 3)
        }
        prev = word;
    }
    terms
}

pub fn human(m: &Value) -> bool {
    m["role"] == "user" && m["kind"] == "user"
}
pub fn indices(input: &Value) -> Vec<usize> {
    let claims = input["claims"].as_array();
    input["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, m)| {
            human(m)
                && claims.is_none_or(|ids| {
                    super::truthy(&m["id"]) && ids.iter().any(|c| human(c) && c["id"] == m["id"])
                })
        })
        .map(|(i, _)| i)
        .collect()
}

pub fn question(parts: &Value) -> Value {
    let question = clean_query(
        &parts
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n"),
    );
    json!({"question": question, "topicPrefix": prefix(&question, 320)})
}

// Return only scoped terms for WeakMap storage, never the augmented query.
pub fn compose(input: &Value) -> Value {
    let q = input["question"].as_str().unwrap_or_default();
    if q.is_empty() || re!(r"(?i)^(?:好[的吧]?|行|收到|谢谢|ok|thanks)[!！。.,，\s]*$").is_match(q)
    {
        return json!({"query":""});
    }
    let opts = &input["options"];
    let prior = &input["prior"];
    let now = input["now"].as_i64().unwrap_or_default();
    let fresh = prior.is_object()
        && prior["store"] == opts["store"]
        && prior["command"] == opts["command"]
        && now.saturating_sub(prior["at"].as_i64().unwrap_or_default()) < 900000;
    let follow=re!(r"(?i)^(?:(?:帮我|查一下|看看|优化一下)\s*){0,2}(?:这[个些里次]|那[个些里]|继续|刚才|上面|之前|再帮|它|怎么改|what about(?-u:\b)|and(?-u:\b))").is_match(q);
    let mut out = json!({"query":q});
    if input["remember"] == true && (!follow || !fresh) {
        let topic = input["topicPrefix"].as_str().unwrap_or_default();
        let mut hint: Vec<_> = terms(topic, &input["segments"])
            .into_iter()
            .filter(|p| p.1 != 3)
            .take(12)
            .map(|p| p.0)
            .collect();
        if hint.concat() == q.replace(' ', "") {
            hint.pop();
        }
        out["topic"] = json!({"store":opts["store"],"command":opts["command"],"at":now,"text":prefix(&hint.join(" "),160)});
    }
    let max = opts["maxQueryChars"].as_u64().unwrap_or(2000) as usize;
    let size = len(q);
    if size > max {
        let head = max / 2;
        let tail = q
            .encode_utf16()
            .skip(size - max + head + 1)
            .collect::<Vec<_>>();
        out["query"] = json!(format!(
            "{} {}",
            prefix(q, head),
            String::from_utf16_lossy(&tail)
        ));
    } else if follow && max > size + 1 {
        let room = (max - size - 1).min(160);
        let mut hint = String::new();
        if fresh {
            hint = prior["text"].as_str().unwrap_or_default().to_owned();
        }
        if hint.is_empty() && input["live"] != true {
            for previous in input["history"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let clean = clean_query(previous);
                if !clean.is_empty() && clean != q {
                    hint = clean;
                    break;
                }
            }
        }
        if !hint.is_empty() {
            out["query"] = json!(format!("{} {q}", prefix(&hint, room)));
        }
    }
    out
}
