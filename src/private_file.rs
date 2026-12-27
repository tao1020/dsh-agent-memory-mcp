use serde_json::Value;
use std::{
    fs,
    io::{self, Write},
    path::Path,
};
use uuid::Uuid;

/// A failed publish must never truncate the previous settings or leave a token behind.
pub fn write(file: &Path, value: &Value) -> io::Result<()> {
    let dir = file.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut mkdir = fs::DirBuilder::new();
    let mut create = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        mkdir.mode(0o700);
        create.mode(0o600);
    }
    mkdir.recursive(true).create(dir)?;
    let tmp = dir.join(format!(".{}.tmp", Uuid::new_v4()));
    let mut writer = create.write(true).create_new(true).open(&tmp)?;
    let result = (|| {
        serde_json::to_writer_pretty(&mut writer, value)?;
        writer.write_all(b"\n")?;
        writer.sync_all()?;
        drop(writer);
        fs::rename(&tmp, file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
