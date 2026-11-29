use crate::models::{unix_timestamp_secs, AppSettings, LyricsResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Stored Spotify OAuth tokens in SQLite.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpotifyTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: i64,
}

/// Thread-safe SQLite persistence layer for settings, lyrics cache, and Spotify tokens.
pub struct Storage {
    conn: Mutex<Connection>,
}

impl Storage {
    /// Opens or creates the SQLite database at `db_path` and initializes schema tables.
    pub fn new(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create app data directory {}: {e}", parent.display()))?;
        }

        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database {}: {e}", db_path.display()))?;
        Self::from_connection(conn)
    }

    /// Creates an in-memory SQLite database (used in unit tests).
    #[cfg(test)]
    pub fn in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory SQLite database: {e}"))?;
        Self::from_connection(conn)
    }

    fn from_connection(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -2000;
            PRAGMA busy_timeout = 2000;
            CREATE TABLE IF NOT EXISTS settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS lyrics_cache (
                cache_key TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_lyrics_cache_updated_at
                ON lyrics_cache(updated_at);
            CREATE TABLE IF NOT EXISTS spotify_tokens (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                access_token TEXT NOT NULL,
                refresh_token TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS app_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite tables: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Loads persisted `AppSettings`, returning `AppSettings::default()` if none saved yet.
    pub fn load_settings(&self) -> Result<AppSettings, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        let raw: Option<String> = conn
            .query_row("SELECT json FROM settings WHERE id = 1", [], |row| row.get(0))
            .optional()
            .map_err(|e| format!("Failed to query settings: {e}"))?;

        match raw {
            Some(json) => {
                let mut settings: AppSettings = serde_json::from_str(&json)
                    .map_err(|e| format!("Failed to parse stored settings: {e}"))?;
                settings.visual_mode = normalize_visual_mode(&settings.visual_mode);
                if settings.prefer_source.trim().eq_ignore_ascii_case("demo") {
                    settings.prefer_source = "auto".to_string();
                }
                if settings.spotify_client_id.trim().is_empty() {
                    if let Ok(env_id) = std::env::var("SPOTIFY_CLIENT_ID") {
                        let trimmed = env_id.trim().to_string();
                        if !trimmed.is_empty() {
                            settings.spotify_client_id = trimmed;
                        }
                    }
                }
                Ok(settings)
            }
            None => Ok(AppSettings::default()),
        }
    }

    /// Persists `AppSettings` to SQLite.
    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET json = excluded.json",
            params![json],
        )
        .map_err(|e| format!("Failed to save settings: {e}"))?;
        Ok(())
    }

    /// Looks up cached lyrics by normalized `cache_key`.
    pub fn get_cached_lyrics(&self, cache_key: &str) -> Result<Option<LyricsResult>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        let raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM lyrics_cache WHERE cache_key = ?1",
                params![cache_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to query lyrics cache: {e}"))?;

        match raw {
            Some(json) => {
                let mut result: LyricsResult = serde_json::from_str(&json)
                    .map_err(|e| format!("Failed to parse cached lyrics: {e}"))?;
                result.from_cache = true;
                Ok(Some(result))
            }
            None => Ok(None),
        }
    }

    /// Stores a `LyricsResult` in SQLite `lyrics_cache`.
    pub fn save_cached_lyrics(&self, cache_key: &str, result: &LyricsResult) -> Result<(), String> {
        let mut to_store = result.clone();
        to_store.from_cache = false;
        let json = serde_json::to_string(&to_store)
            .map_err(|e| format!("Failed to serialize cached lyrics: {e}"))?;
        let now = unix_timestamp_secs();

        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        conn.execute(
            "INSERT INTO lyrics_cache (cache_key, payload_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at",
            params![cache_key, json, now],
        )
        .map_err(|e| format!("Failed to store lyrics cache: {e}"))?;

        // Keep lyrics_cache bounded to 250 most-recent tracks to minimize disk/RAM footprint.
        let _ = conn.execute(
            "DELETE FROM lyrics_cache WHERE cache_key IN (
                SELECT cache_key FROM lyrics_cache ORDER BY updated_at DESC LIMIT -1 OFFSET 250
            )",
            [],
        );
        Ok(())
    }

    /// Loads stored Spotify tokens if present.
    pub fn load_spotify_tokens(&self) -> Result<Option<SpotifyTokens>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        conn.query_row(
            "SELECT access_token, refresh_token, expires_at FROM spotify_tokens WHERE id = 1",
            [],
            |row| {
                Ok(SpotifyTokens {
                    access_token: row.get(0)?,
                    refresh_token: row.get(1)?,
                    expires_at: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed to load Spotify tokens: {e}"))
    }

    /// Saves or updates Spotify tokens in SQLite.
    pub fn save_spotify_tokens(&self, tokens: &SpotifyTokens) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        conn.execute(
            "INSERT INTO spotify_tokens (id, access_token, refresh_token, expires_at)
             VALUES (1, ?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET
                access_token = excluded.access_token,
                refresh_token = excluded.refresh_token,
                expires_at = excluded.expires_at",
            params![tokens.access_token, tokens.refresh_token, tokens.expires_at],
        )
        .map_err(|e| format!("Failed to save Spotify tokens: {e}"))?;
        Ok(())
    }

    /// Deletes stored Spotify tokens.
    pub fn clear_spotify_tokens(&self) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        conn.execute("DELETE FROM spotify_tokens WHERE id = 1", [])
            .map_err(|e| format!("Failed to clear Spotify tokens: {e}"))?;
        Ok(())
    }

    /// Compares `stamp` against the persisted executable build/install stamp and clears stale
    /// `lyrics_cache` and `settings` whenever a different `.exe` build is launched.
    pub fn sync_install_stamp(&self, stamp: &str) -> Result<bool, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "Storage lock poisoned".to_string())?;

        let existing: Option<String> = conn
            .query_row(
                "SELECT value FROM app_meta WHERE key = 'install_stamp'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to query app_meta install_stamp: {e}"))?;

        if existing.as_deref() == Some(stamp) {
            return Ok(false);
        }

        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start install_stamp reset transaction: {e}"))?;
        tx.execute("DELETE FROM lyrics_cache", [])
            .map_err(|e| format!("Failed to clear lyrics_cache on new install: {e}"))?;
        tx.execute("DELETE FROM settings", [])
            .map_err(|e| format!("Failed to clear settings on new install: {e}"))?;
        tx.execute(
            "INSERT INTO app_meta (key, value) VALUES ('install_stamp', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![stamp],
        )
        .map_err(|e| format!("Failed to persist install_stamp: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit install_stamp reset: {e}"))?;

        Ok(true)
    }
}

/// Normalizes any persisted/incoming visual mode to the single supported Neural Constellation mode (`"neural"`).
pub fn normalize_visual_mode(_mode: &str) -> String {
    "neural".to_string()
}

/// Resolves the database path inside the app data directory (`verse.db`).
pub fn db_path_in_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("verse.db")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::LyricsStatus;

    #[test]
    fn settings_roundtrip_works() {
        let storage = Storage::in_memory().expect("in-memory db");
        let defaults = storage.load_settings().expect("load defaults");
        assert_eq!(defaults.visual_mode, "neural");
        assert_eq!(defaults.prefer_source, "auto");
        assert_eq!(defaults.cinematic_intensity, "medium");
        assert_eq!(defaults.particle_intensity, 0.75);
        assert!(defaults.visual_effects_enabled);

        let mut custom = defaults;
        custom.visual_mode = "neural".to_string();
        custom.font_scale = 1.25;
        custom.prefer_source = "apple_music".to_string();
        custom.cinematic_intensity = "insane".to_string();
        custom.particle_intensity = 1.0;
        custom.visual_effects_enabled = false;
        storage.save_settings(&custom).expect("save settings");

        let loaded = storage.load_settings().expect("reload settings");
        assert_eq!(loaded.visual_mode, "neural");
        assert_eq!(loaded.font_scale, 1.25);
        assert_eq!(loaded.prefer_source, "apple_music");
        assert_eq!(loaded.cinematic_intensity, "insane");
        assert_eq!(loaded.particle_intensity, 1.0);
        assert!(!loaded.visual_effects_enabled);
    }

    #[test]
    fn legacy_and_retro_settings_migrate_to_neural_with_new_defaults() {
        let storage = Storage::in_memory().expect("in-memory db");
        {
            let conn = storage.conn.lock().expect("lock");
            let legacy_json = r#"{"visualMode":"retro","theme":"dark","preferSource":"auto"}"#;
            conn.execute(
                "INSERT INTO settings (id, json) VALUES (1, ?1)",
                params![legacy_json],
            )
            .expect("insert legacy settings");
        }

        let loaded = storage.load_settings().expect("load legacy settings");
        assert_eq!(loaded.visual_mode, "neural");
        assert_eq!(loaded.cinematic_intensity, "medium");
        assert_eq!(loaded.particle_intensity, 0.75);
        assert!(loaded.visual_effects_enabled);

        for legacy_mode in [
            "retro",
            "cinematic",
            "minimal",
            "immersive",
            "kinetic",
            "constellation",
            "waveform",
            "prism",
            "saturn",
            "",
            "neural",
        ] {
            let mut s = loaded.clone();
            s.visual_mode = legacy_mode.to_string();
            storage.save_settings(&s).expect("save legacy mode");
            let migrated = storage.load_settings().expect("reload migrated");
            assert_eq!(migrated.visual_mode, "neural");
        }
    }

    #[test]
    fn lyrics_cache_and_spotify_tokens_roundtrip() {
        let storage = Storage::in_memory().expect("in-memory db");

        let result = LyricsResult {
            status: LyricsStatus::Plain,
            source_name: "LRCLIB".to_string(),
            track_title: "Test Track".to_string(),
            artist_name: "Test Artist".to_string(),
            synced_lines: vec![],
            plain_lines: vec!["Line one".to_string()],
            message: None,
            from_cache: false,
        };
        storage
            .save_cached_lyrics("test artist::test track", &result)
            .expect("cache lyrics");

        let cached = storage
            .get_cached_lyrics("test artist::test track")
            .expect("get cached")
            .expect("cached entry exists");
        assert!(cached.from_cache);
        assert_eq!(cached.plain_lines, vec!["Line one".to_string()]);

        let tokens = SpotifyTokens {
            access_token: "acc".to_string(),
            refresh_token: "ref".to_string(),
            expires_at: 1_900_000_000,
        };
        storage.save_spotify_tokens(&tokens).expect("save tokens");
        let loaded = storage
            .load_spotify_tokens()
            .expect("load tokens")
            .expect("tokens exist");
        assert_eq!(loaded.access_token, "acc");
        assert_eq!(loaded.refresh_token, "ref");

        storage.clear_spotify_tokens().expect("clear tokens");
        assert!(storage
            .load_spotify_tokens()
            .expect("load after clear")
            .is_none());
    }

    #[test]
    fn sync_install_stamp_clears_cache_only_when_stamp_changes() {
        let storage = Storage::in_memory().expect("in-memory db");

        // Seed pre-existing cached lyrics + custom settings (simulating an older install's verse.db).
        let old_lyrics = LyricsResult {
            status: LyricsStatus::Plain,
            source_name: "LRCLIB".to_string(),
            track_title: "Old Track".to_string(),
            artist_name: "Old Artist".to_string(),
            synced_lines: vec![],
            plain_lines: vec!["Old cached line".to_string()],
            message: None,
            from_cache: false,
        };
        storage
            .save_cached_lyrics("old artist::old track", &old_lyrics)
            .expect("seed old cache");

        let mut old_settings = AppSettings::default();
        old_settings.lyric_offset_ms = -750;
        old_settings.prefer_source = "apple_music".to_string();
        storage
            .save_settings(&old_settings)
            .expect("seed old settings");

        // First launch of "build-a": detects no prior stamp -> resets stale cache & settings.
        let reset_a = storage
            .sync_install_stamp("build-a")
            .expect("sync build-a first run");
        assert!(reset_a);
        assert!(storage
            .get_cached_lyrics("old artist::old track")
            .expect("query old cache after reset")
            .is_none());
        let reloaded_defaults = storage.load_settings().expect("load reset settings");
        assert_eq!(reloaded_defaults.lyric_offset_ms, 0);
        assert_eq!(reloaded_defaults.prefer_source, "auto");

        // User builds new cache + settings during "build-a".
        storage
            .save_cached_lyrics("new artist::new track", &old_lyrics)
            .expect("cache on build-a");
        storage
            .save_settings(&old_settings)
            .expect("save settings on build-a");

        // Relaunching the same "build-a" preserves cache & settings.
        let reset_a_again = storage
            .sync_install_stamp("build-a")
            .expect("sync build-a second run");
        assert!(!reset_a_again);
        assert!(storage
            .get_cached_lyrics("new artist::new track")
            .expect("query preserved cache")
            .is_some());
        let preserved_settings = storage.load_settings().expect("load preserved settings");
        assert_eq!(preserved_settings.lyric_offset_ms, -750);
        assert_eq!(preserved_settings.prefer_source, "apple_music");

        // Launching newly installed "build-b" clears previous build's cache & settings.
        let reset_b = storage
            .sync_install_stamp("build-b")
            .expect("sync build-b");
        assert!(reset_b);
        assert!(storage
            .get_cached_lyrics("new artist::new track")
            .expect("query cleared cache on build-b")
            .is_none());
        let reset_settings_b = storage.load_settings().expect("load settings on build-b");
        assert_eq!(reset_settings_b.lyric_offset_ms, 0);
        assert_eq!(reset_settings_b.prefer_source, "auto");
    }
}
