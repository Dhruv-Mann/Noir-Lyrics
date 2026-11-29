use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_SYNC_SEQ: AtomicU64 = AtomicU64::new(1);

/// Returns a monotonically increasing global IPC sync sequence number.
pub fn next_sync_seq() -> u64 {
    NEXT_SYNC_SEQ.fetch_add(1, Ordering::Relaxed)
}

/// Cheaply cloneable UTF-8 string (`O(1)` refcount bump) that serializes transparently as a JSON string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedStr(pub Arc<str>);

impl From<String> for SharedStr {
    fn from(s: String) -> Self {
        Self(Arc::from(s))
    }
}

impl From<&str> for SharedStr {
    fn from(s: &str) -> Self {
        Self(Arc::from(s))
    }
}

impl Serialize for SharedStr {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for SharedStr {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        Ok(Self(Arc::from(s)))
    }
}

/// Current playback transport state reported by the audio source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackPlayState {
    Playing,
    Paused,
    Buffering,
    Idle,
}

impl Default for PlaybackPlayState {
    fn default() -> Self {
        Self::Idle
    }
}

/// Active playback source reported to the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackSource {
    SystemMedia,
    Spotify,
    AppleMusic,
}

/// Current playback snapshot returned by `get_playback_state`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    pub source: PlaybackSource,
    pub is_playing: bool,
    #[serde(default)]
    pub playback_status: PlaybackPlayState,
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_ms: u64,
    pub position_ms: u64,
    #[serde(default)]
    pub sample_age_ms: u64,
    pub artwork_url: Option<String>,
    pub artwork_base64: Option<SharedStr>,
    pub timestamp_unix_ms: u64,
    pub source_app: Option<String>,
    pub status_message: Option<String>,
    #[serde(default)]
    pub sync_seq: u64,
    #[serde(default)]
    pub timeline_authoritative: bool,
}

/// Word-level timing token inside a `LyricLine`.
/// `text` preserves trailing whitespace at word boundaries so concatenating words reconstructs the line text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWord {
    pub time_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub is_estimated: bool,
}

/// Single timed line in a synced lyric track.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub index: usize,
    pub time_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub words: Vec<LyricWord>,
}

/// Resolution status for a lyrics lookup.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LyricsStatus {
    Synced,
    Plain,
    Instrumental,
    NotFound,
    Error,
}

/// Structured lyrics payload returned by `fetch_lyrics`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    pub status: LyricsStatus,
    pub source_name: String,
    pub track_title: String,
    pub artist_name: String,
    pub synced_lines: Vec<LyricLine>,
    pub plain_lines: Vec<String>,
    pub message: Option<String>,
    pub from_cache: bool,
}

/// Candidate match returned by `search_lyrics` for Sonora-style manual lyric matching.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsCandidate {
    pub id: String,
    pub source_name: String,
    pub track_title: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub duration_ms: Option<u64>,
    pub has_synced: bool,
    pub is_word_synced: bool,
    pub preview: String,
    pub raw_synced: Option<String>,
    pub raw_plain: Option<String>,
    pub netease_id: Option<u64>,
}

/// Persisted user preferences.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    #[serde(default = "default_visual_mode")]
    pub visual_mode: String,
    pub theme: String,
    pub animation_intensity: f32,
    pub reduced_motion: bool,
    pub always_on_top: bool,
    pub compact_mode: bool,
    pub prefer_source: String,
    pub spotify_client_id: String,
    pub show_word_sync: bool,
    pub font_scale: f32,
    #[serde(default = "default_cinematic_intensity")]
    pub cinematic_intensity: String,
    #[serde(default = "default_particle_intensity")]
    pub particle_intensity: f32,
    #[serde(default = "default_visual_effects_enabled")]
    pub visual_effects_enabled: bool,
    #[serde(default)]
    pub lyric_offset_ms: i64,
}

fn default_visual_mode() -> String {
    "neural".to_string()
}

fn default_cinematic_intensity() -> String {
    "medium".to_string()
}

fn default_particle_intensity() -> f32 {
    0.75
}

fn default_visual_effects_enabled() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        let bundled_client_id = option_env!("VERSE_SPOTIFY_CLIENT_ID")
            .or(option_env!("SPOTIFY_CLIENT_ID"))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let env_client_id = std::env::var("VERSE_SPOTIFY_CLIENT_ID")
            .or_else(|_| std::env::var("SPOTIFY_CLIENT_ID"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or(bundled_client_id)
            .unwrap_or_default();

        Self {
            visual_mode: default_visual_mode(),
            theme: "dark".to_string(),
            animation_intensity: 1.0,
            reduced_motion: false,
            always_on_top: false,
            compact_mode: false,
            prefer_source: "auto".to_string(),
            spotify_client_id: env_client_id,
            show_word_sync: true,
            font_scale: 1.0,
            cinematic_intensity: default_cinematic_intensity(),
            particle_intensity: default_particle_intensity(),
            visual_effects_enabled: default_visual_effects_enabled(),
            lyric_offset_ms: 0,
        }
    }
}

/// Current Spotify PKCE OAuth connection status.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyStatus {
    pub configured: bool,
    pub connected: bool,
    pub expires_at_unix: Option<i64>,
    pub last_error: Option<String>,
    pub redirect_uri: String,
}

/// Runtime platform capabilities and known limitations reported to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilities {
    pub os: String,
    pub gsmtc_supported: bool,
    pub apple_music_supported: bool,
    pub spotify_pkce_supported: bool,
    pub app_data_dir: String,
    pub limitations: Vec<String>,
}

/// Current UNIX epoch timestamp in milliseconds.
pub fn unix_timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Current UNIX epoch timestamp in seconds.
pub fn unix_timestamp_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_str_serializes_as_plain_json_string() {
        let s = SharedStr::from("data:image/png;base64,AAA");
        let json = serde_json::to_string(&s).expect("serialize");
        assert_eq!(json, "\"data:image/png;base64,AAA\"");
        let back: SharedStr = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, s);
    }

    #[test]
    fn default_settings_use_neural_mode() {
        let defaults = AppSettings::default();
        assert_eq!(defaults.visual_mode, "neural");
        assert_eq!(defaults.cinematic_intensity, "medium");
        assert_eq!(defaults.particle_intensity, 0.75);
        assert!(defaults.visual_effects_enabled);
    }
}
