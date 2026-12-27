use super::{
    invalid, keys, known, merge, normalize_settings, validate, Checked, SECRETS, SETTINGS,
};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::Path,
};

fn io_error(e: io::Error) -> Value {
    let code = match e.kind() {
        io::ErrorKind::PermissionDenied => "EACCES",
        io::ErrorKind::NotFound => "ENOENT",
        io::ErrorKind::NotADirectory => "ENOTDIR",
        io::ErrorKind::AlreadyExists => "EEXIST",
        _ => "EIO",
    };
    json!({"message":"无法写入配置，请检查目录和文件权限。","code":code})
}
fn read(dir: &Path, name: &str) -> Checked<Value> {
    let path = dir.join(name);
    let read_error = |e| {
        let mut err = io_error(e);
        err["message"] = json!(format!("无法读取 {name}，请检查文件权限。"));
        err
    };
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(read_error(e)),
        Ok(info) if !info.is_file() => return Err(invalid(name)),
        _ => {}
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut file = options.open(path).map_err(read_error)?;
    let mut bytes = Vec::new();
    io::Read::read_to_end(&mut file, &mut bytes).map_err(read_error)?;
    // Never expose parse errors: they can include fragments of secrets.
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| invalid(name))
}
fn create(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    options.open(path)
}
fn write(dir: &Path, name: &str, data: &Value) -> Checked<()> {
    crate::private_file::write(&dir.join(name), data).map_err(io_error)
}

// Never remove an existing lock, including a possible stale crash lock.
fn locked(dir: &Path, operation: impl FnOnce() -> Checked<Value>) -> Checked<Value> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(dir).map_err(io_error)?;
    if !dir.symlink_metadata().map_err(io_error)?.is_dir() {
        return Err(json!({"message":"配置目录必须是普通目录。"}));
    }
    #[cfg(unix)]
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(io_error)?;
    let lock = dir.join(".write.lock");
    let mut handle = create(&lock).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            json!({"message":"配置正在写入，请刷新后重试。","status":409})
        } else {
            io_error(e)
        }
    })?;
    let result = write!(handle, "{}", std::process::id())
        .map_err(io_error)
        .and_then(|_| operation());
    drop(handle);
    fs::remove_file(lock).map_err(io_error)?;
    result
}

fn snapshot(stored: &Value, keys: &[Value], expected: &Value) -> Checked<()> {
    if expected.is_null() {
        return Ok(());
    }
    let settings = &expected["settings"];
    // A removed override must fall back to the bundle, not the stale live value.
    let defaults = expected
        .get("defaults")
        .filter(|v| !v.is_null())
        .unwrap_or(settings);
    let current = normalize_settings(stored, defaults);
    let previous = expected["keys"].as_array();
    if ["store", "command", "modelBaseUrl", "modelModel"]
        .iter()
        .any(|field| current[*field] != settings[*field])
        || ["provider", "model"]
            .iter()
            .any(|field| current["dshRoute"][*field] != settings["dshRoute"][*field])
        || !previous.is_some_and(|rows| {
            rows.len() == keys.len()
                && rows
                    .iter()
                    .zip(keys)
                    .all(|(a, b)| a["id"] == b["id"] && a["key"] == b["key"])
        })
    {
        return Err(
            json!({"message":"其他实例已更改路径、模型或密钥，请重启当前实例后重新确认。","status":409}),
        );
    }
    Ok(())
}
fn save(
    dir: &Path,
    input: &Value,
    patch: &Value,
    mut stored: Value,
    keys: &[Value],
) -> Checked<Value> {
    let expected = &input["expected"];
    let defaults = input.get("defaults").filter(|v| !v.is_null());
    let current = normalize_settings(&stored, defaults.unwrap_or(&input["base"]));
    if !keys.is_empty()
        && patch.get("modelBaseUrl").is_some()
        && patch["modelBaseUrl"] != current["modelBaseUrl"]
    {
        let confirmed = expected["expectedKeyIds"].as_array().is_some_and(|ids| {
            ids.len() == keys.len() && ids.iter().zip(keys).all(|(id, row)| id == &row["id"])
        });
        if !confirmed || expected["confirmKeyReuse"] != patch["modelBaseUrl"] {
            return Err(json!({"message":"更换地址前请刷新并重新确认要复用的密钥。","status":409}));
        }
    }
    for key in ["opencodeKey", "keys", "keyCount"] {
        stored.as_object_mut().unwrap().remove(key);
    }
    merge(&mut stored, patch);
    let next = defaults
        .map(|d| normalize_settings(&stored, d))
        .unwrap_or_default();
    merge(&mut stored, &next);
    write(dir, SETTINGS, &stored)?;
    Ok(next)
}

pub(super) fn run(op: &str, input: &Value, dir: &Path) -> Checked<Value> {
    let base = &input["base"];
    let read_settings = || -> Checked<Value> {
        let stored = read(dir, SETTINGS)?;
        validate(&stored, base)?;
        Ok(stored)
    };
    let read_keys = || keys::checked(&read(dir, SECRETS)?, &[]);
    let mut patch = Value::Null;
    match op {
        "loadKeys" => return read_keys().map(Value::Array),
        "loadSettings" => {
            validate(&input["config"], base)?;
            let defaults = normalize_settings(&input["config"], base);
            let settings = normalize_settings(&read_settings()?, &defaults);
            return Ok(json!({"settings":settings,"keys":read_keys()?,"defaults":defaults}));
        }
        "saveSettings" => {
            patch = known(&input["settings"], base);
            validate(&patch, base)?;
        }
        "addKey" => keys::validate_key(input)?,
        _ => {}
    }
    locked(dir, || {
        let current = read_keys()?;
        if op == "saveSettings" || !input["expected"].is_null() {
            let stored = read_settings()?;
            snapshot(&stored, &current, &input["expected"])?;
            if op == "saveSettings" {
                return save(dir, input, &patch, stored, &current);
            }
        }
        let next = keys::change(op, input, &current)?;
        write(dir, SECRETS, &json!({"version":1,"keys":next}))?;
        Ok(Value::Array(next))
    })
}
