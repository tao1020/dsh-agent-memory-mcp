use super::{Path, PathBuf, SETTINGS};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::{
    collections::HashMap,
    fs::{self, Metadata},
    io,
    sync::{Arc, LazyLock, Mutex, OnceLock},
};

fn file_info(path: PathBuf) -> Value {
    match path.metadata() {
        Ok(meta) => {
            json!({"exists":true,"bytes":meta.len(),"mtime":meta.modified().ok().map(|t|DateTime::<Utc>::from(t).to_rfc3339_opts(SecondsFormat::Millis,true))})
        }
        Err(_) => json!({"exists":false,"bytes":0,"mtime":null}),
    }
}
#[cfg(unix)]
fn executable_file(path: &Path) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    if !path.is_file() {
        return false;
    }
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` owns a nul-terminated byte string until access returns.
    unsafe { libc::access(path.as_ptr(), libc::X_OK) == 0 }
}
#[cfg(not(unix))]
fn executable_file(path: &Path) -> bool {
    path.is_file()
}
fn executable(command: &str, path: &str) -> bool {
    if command.contains(std::path::MAIN_SEPARATOR) {
        return executable_file(Path::new(command));
    }
    std::env::split_paths(path).any(|dir| executable_file(&dir.join(command)))
}

fn job_bucket(file: &Path) -> &'static str {
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let Some(job) = options
        .open(file)
        .ok()
        .and_then(|f| serde_json::from_reader::<_, Value>(io::BufReader::new(f)).ok())
    else {
        return "other";
    };
    match job["state"].as_str() {
        Some("succeeded") => "succeeded",
        Some("cancelled") => "cancelled",
        Some("dead" | "failed") => "failed",
        _ => "active",
    }
}

fn count(dir: &Path, mut visit: impl FnMut(PathBuf, Metadata)) -> io::Result<Value> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(json!({"files":0,"bytes":0})),
        Err(e) => return Err(e),
    };
    let (mut files, mut bytes) = (0u64, 0u64);
    // Stream entries on the blocking worker, without retaining a directory listing.
    for entry in entries {
        let path = entry?.path();
        let meta = match path.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            other => other?,
        };
        if !meta.is_file() {
            continue;
        }
        files += 1;
        bytes += meta.len();
        visit(path, meta);
    }
    Ok(json!({"files":files,"bytes":bytes}))
}

#[cfg(unix)]
fn signature(meta: &Metadata) -> (u64, u64, u64, i64, i64, i64, i64) {
    (
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
    )
}
fn jobs(dir: &Path) -> Value {
    // Retain only bounded metadata, never bodies or unreadable jobs. Avoid
    // reusing file identity on systems without the Unix inode/ctime tuple.
    #[cfg(unix)]
    type Cache = HashMap<PathBuf, (Metadata, &'static str)>;
    #[cfg(unix)]
    static CACHE: LazyLock<Mutex<Arc<Cache>>> = LazyLock::new(|| Mutex::new(Arc::default()));
    #[cfg(unix)]
    let previous = CACHE.lock().unwrap().clone();
    #[cfg(unix)]
    let mut next = Cache::new();
    let mut counts = json!({"active":0,"succeeded":0,"failed":0,"cancelled":0,"other":0});
    let total = count(dir, |path, _meta| {
        #[cfg(unix)]
        let bucket = previous
            .get(&path)
            .filter(|(m, _)| signature(m) == signature(&_meta))
            .map(|(_, b)| *b)
            .unwrap_or_else(|| job_bucket(&path));
        #[cfg(not(unix))]
        let bucket = job_bucket(&path);
        counts[bucket] = json!(counts[bucket].as_u64().unwrap() + 1);
        #[cfg(unix)]
        if bucket != "other" && next.len() < 16_384 {
            next.insert(path, (_meta, bucket));
        }
    });
    let Ok(mut total) = total else {
        return Value::Null;
    };
    #[cfg(unix)]
    {
        *CACHE.lock().unwrap() = Arc::new(next);
    }
    super::merge(&mut total, &counts);
    total
}
fn scan(store: &Path) -> Value {
    let pending = count(&store.join(".state/pending"), |_, _| {})
        .map(|mut v| {
            v["proposals"] = v["files"].clone();
            v
        })
        .unwrap_or_default();
    json!({"storeExists":store.is_dir(),"index":file_info(store.join(".index/index.db")),
        "memory":file_info(store.join("MEMORY.md")),"pending":pending,"jobs":jobs(&store.join(".state/write-jobs"))})
}

pub(super) fn build(input: &Value, dir: &Path) -> Value {
    type Scans = HashMap<PathBuf, Arc<OnceLock<Value>>>;
    static SCANS: LazyLock<Mutex<Scans>> = LazyLock::new(Mutex::default);
    let settings = &input["settings"];
    let store = Path::new(settings["store"].as_str().unwrap_or_default());
    let slot = SCANS
        .lock()
        .unwrap()
        .entry(store.to_owned())
        .or_default()
        .clone();
    let mut result = slot
        .get_or_init(|| {
            let data = scan(store);
            SCANS.lock().unwrap().remove(store);
            data
        })
        .clone();
    result["store"] = settings["store"].clone();
    result["command"] = settings["command"].clone();
    result["commandExists"] = json!(executable(
        settings["command"].as_str().unwrap_or_default(),
        input["path"].as_str().unwrap_or("/usr/bin:/bin")
    ));
    result["model"] = input["model"].clone();
    result["docsUrl"] = settings["docsUrl"].clone();
    result["settingsFile"] = json!(dir.join(SETTINGS));
    result
}
