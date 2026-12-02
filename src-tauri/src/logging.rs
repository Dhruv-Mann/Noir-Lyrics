use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const MAX_LOG_FILE_BYTES: u64 = 1_024 * 1024; // 1 MB active + 1 MB backup = 2 MB ceiling

static LOG_FILE_PATH: OnceLock<PathBuf> = OnceLock::new();
static LOG_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Returns `true` when verbose sync timeline logs should print to stderr / file.
#[inline]
pub fn sync_debug_enabled() -> bool {
    cfg!(debug_assertions) || std::env::var_os("NOIR_LYRICS_DEBUG_SYNC").is_some()
}

/// Initializes `<app_data_dir>/logs`, stores rotating log path, and installs a panic hook
/// that writes crash details to `noir-lyrics.log` and `crash-last.log`.
pub fn init_logging(app_data_dir: &Path) -> PathBuf {
    let logs_dir = app_data_dir.join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    let log_path = logs_dir.join("noir-lyrics.log");
    let _ = LOG_FILE_PATH.set(log_path.clone());

    let crash_dir = logs_dir.clone();
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        let entry = format!("PANIC at {loc}: {payload}");
        write_log_line("PANIC", &entry);
        let crash_file = crash_dir.join("crash-last.log");
        let _ = fs::write(&crash_file, format!("{entry}\n"));
        prev_hook(info);
    }));

    write_log_line("INFO", "Noir-Lyrics logging initialized");
    log_path
}

pub fn write_log_line(level: &str, message: &str) {
    let Some(path) = LOG_FILE_PATH.get() else {
        return;
    };
    let Ok(_guard) = LOG_WRITE_LOCK.lock() else {
        return;
    };

    append_rotating_log_to(path, level, message, MAX_LOG_FILE_BYTES);
}

pub fn logs_dir_for_app(app_data_dir: &Path) -> PathBuf {
    let dir = app_data_dir.join("logs");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn append_rotating_log_to(path: &Path, level: &str, message: &str, max_bytes: u64) {
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() >= max_bytes {
            let backup = path.with_extension("log.1");
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(path, &backup);
        }
    }

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let ts = crate::models::unix_timestamp_secs();
        let _ = writeln!(file, "[{ts}][NoirLyrics][{level}] {message}");
    }
}

#[cfg(test)]
mod tests {
    use super::append_rotating_log_to;

    #[test]
    fn rotates_log_file_when_max_bytes_exceeded() {
        let dir = std::env::temp_dir().join(format!(
            "noir-lyrics-log-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = std::fs::create_dir_all(&dir);
        let log_path = dir.join("noir-lyrics.log");
        let backup_path = dir.join("noir-lyrics.log.1");

        append_rotating_log_to(&log_path, "INFO", &"x".repeat(120), 64);
        assert!(log_path.exists());
        assert!(!backup_path.exists());

        append_rotating_log_to(&log_path, "INFO", "rotated-entry", 64);
        assert!(backup_path.exists());
        let active_text = std::fs::read_to_string(&log_path).unwrap_or_default();
        assert!(active_text.contains("rotated-entry"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
