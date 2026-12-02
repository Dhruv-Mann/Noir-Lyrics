mod lrc;
mod lyrics_client;
mod media_linux;
mod media_macos;
mod media_windows;
mod models;
mod storage;

use models::{
    unix_timestamp_ms, AppSettings, LyricsCandidate, LyricsResult, PlatformCapabilities,
    PlaybackPlayState, PlaybackSource, PlaybackState,
};
use reqwest::Client;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Instant;
use storage::Storage;
use tauri::{Emitter, Manager, State};

const SESSION_DROPOUT_GRACE_MS: u128 = 1500;

fn stamp_sync_seq(mut pb: PlaybackState) -> PlaybackState {
    if pb.sync_seq == 0 {
        pb.sync_seq = models::next_sync_seq();
    }
    pb
}

pub struct LastExternalPlayback {
    pub state: PlaybackState,
    pub captured_at: Instant,
}

pub struct AppState {
    pub storage: Arc<Storage>,
    pub settings: RwLock<AppSettings>,
    http: OnceLock<Client>,
    pub app_data_dir: PathBuf,
    pub last_external: Mutex<Option<LastExternalPlayback>>,
}

impl AppState {
    /// Lazily initializes the shared pooled HTTP client on first network call so startup is instant.
    pub fn http(&self) -> Result<&Client, String> {
        if let Some(client) = self.http.get() {
            return Ok(client);
        }
        let built = Client::builder()
            .pool_max_idle_per_host(2)
            .tcp_keepalive(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
        let _ = self.http.set(built);
        Ok(self.http.get().expect("OnceLock initialized"))
    }
}

#[tauri::command]
async fn get_playback_state(state: State<'_, AppState>) -> Result<PlaybackState, String> {
    resolve_playback_state(&state).await
}

#[tauri::command]
async fn fetch_lyrics(
    state: State<'_, AppState>,
    title: String,
    artist: String,
    album: Option<String>,
    duration_ms: Option<u64>,
    force_refresh: Option<bool>,
) -> Result<LyricsResult, String> {
    Ok(lyrics_client::fetch_lyrics(
        state.http()?,
        &state.storage,
        &title,
        &artist,
        album.as_deref(),
        duration_ms,
        force_refresh.unwrap_or(false),
    )
    .await)
}

#[tauri::command]
async fn search_lyrics(
    state: State<'_, AppState>,
    query: String,
    duration_ms: Option<u64>,
) -> Result<Vec<LyricsCandidate>, String> {
    lyrics_client::search_lyrics_candidates(state.http()?, &query, duration_ms).await
}

#[tauri::command]
async fn apply_lyrics_candidate(
    state: State<'_, AppState>,
    track_title: String,
    track_artist: String,
    candidate: LyricsCandidate,
) -> Result<LyricsResult, String> {
    lyrics_client::apply_lyrics_candidate(
        state.http()?,
        &state.storage,
        &track_title,
        &track_artist,
        candidate,
    )
    .await
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state
        .settings
        .read()
        .map(|g| g.clone())
        .map_err(|_| "Settings lock poisoned".to_string())
}

#[tauri::command]
async fn save_settings(
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.visual_mode = storage::normalize_visual_mode(&settings.visual_mode);
    settings.animation_intensity = settings.animation_intensity.clamp(0.0, 2.0);
    settings.particle_intensity = settings.particle_intensity.clamp(0.0, 2.0);
    settings.font_scale = settings.font_scale.clamp(0.6, 2.0);
    settings.lyric_offset_ms = settings.lyric_offset_ms.clamp(-5000, 5000);
    settings.audio_latency_ms = settings.audio_latency_ms.clamp(-1000, 1500);

    state.storage.save_settings(&settings)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = settings.clone();
    }
    Ok(settings)
}

#[tauri::command]
async fn get_track_offset(
    state: State<'_, AppState>,
    source_name: String,
    title: String,
    artist: String,
    duration_ms: Option<u64>,
) -> Result<i64, String> {
    let key = storage::build_track_offset_key(&source_name, &title, &artist, duration_ms);
    state.storage.get_track_offset(&key)
}

#[tauri::command]
async fn save_track_offset(
    state: State<'_, AppState>,
    source_name: String,
    title: String,
    artist: String,
    duration_ms: Option<u64>,
    offset_ms: i64,
) -> Result<i64, String> {
    let key = storage::build_track_offset_key(&source_name, &title, &artist, duration_ms);
    state.storage.save_track_offset(&key, offset_ms)
}

#[tauri::command]
async fn export_sync_trace(state: State<'_, AppState>) -> Result<String, String> {
    let csv = media_windows::format_sync_trace_csv();
    let path = state.app_data_dir.join("sync-trace.csv");
    std::fs::create_dir_all(&state.app_data_dir)
        .map_err(|e| format!("Failed to prepare app_data_dir for sync trace: {e}"))?;
    std::fs::write(&path, csv)
        .map_err(|e| format!("Failed to write sync-trace.csv: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn get_platform_capabilities(
    state: State<'_, AppState>,
) -> Result<PlatformCapabilities, String> {
    let os = std::env::consts::OS.to_string();
    let apple_music_supported =
        cfg!(target_os = "windows") || cfg!(target_os = "macos") || cfg!(target_os = "linux");

    let mut limitations = vec![
        "Works with Apple Music for Windows. Not affiliated with or endorsed by Apple Inc.".to_string(),
        "Noir-Lyrics reads only Apple Music playback so background browser tabs or other players never steal sync focus.".to_string(),
        "LRCLIB, LyricsPlus, Karalyr, and NetEase are queried automatically with word-sync priority; use Search Lyrics to re-match manually.".to_string(),
    ];

    if cfg!(target_os = "windows") {
        limitations.push(
            "Windows detects Apple Music automatically via GSMTC + WASAPI hardware audio metering.".to_string(),
        );
    } else if cfg!(target_os = "macos") {
        limitations.push(
            "macOS queries Apple Music (Music.app) automatically via Automation; grant Automation permission when prompted.".to_string(),
        );
    } else if cfg!(target_os = "linux") {
        limitations.push(
            "Linux detects Apple Music / Cider automatically via MPRIS2 (playerctl or gdbus).".to_string(),
        );
    }

    Ok(PlatformCapabilities {
        os,
        apple_music_supported,
        app_data_dir: state.app_data_dir.to_string_lossy().into_owned(),
        limitations,
    })
}

async fn resolve_playback_state(state: &AppState) -> Result<PlaybackState, String> {
    if let Some(pb) = query_apple_music_platform().await {
        remember_external_playback(state, &pb);
        return Ok(stamp_sync_seq(pb));
    }
    if let Some(bridged) = try_bridge_external_dropout(state) {
        return Ok(stamp_sync_seq(bridged));
    }
    let hint = if cfg!(target_os = "windows") || cfg!(target_os = "macos") {
        "Play a song in Apple Music to visualize lyrics."
    } else {
        "Apple Music desktop detection is supported on Windows (GSMTC) and macOS (Music.app)."
    };
    Ok(stamp_sync_seq(idle_playback_state(
        PlaybackSource::AppleMusic,
        "Waiting for Apple Music",
        "Apple Music",
        Some("Apple Music"),
        Some(hint.to_string()),
    )))
}

fn remember_external_playback(state: &AppState, pb: &PlaybackState) {
    if pb.playback_status == PlaybackPlayState::Idle {
        return;
    }
    if let Ok(mut guard) = state.last_external.lock() {
        *guard = Some(LastExternalPlayback {
            state: pb.clone(),
            captured_at: Instant::now(),
        });
    }
}

fn try_bridge_external_dropout(state: &AppState) -> Option<PlaybackState> {
    let guard = state.last_external.lock().ok()?;
    let cached = guard.as_ref()?;
    let elapsed_ms = cached.captured_at.elapsed().as_millis();
    if elapsed_ms > SESSION_DROPOUT_GRACE_MS {
        return None;
    }

    let mut bridged = cached.state.clone();
    if bridged.is_playing {
        let adv = elapsed_ms as u64;
        bridged.position_ms = if bridged.duration_ms > 0 {
            bridged.position_ms.saturating_add(adv).min(bridged.duration_ms)
        } else {
            bridged.position_ms.saturating_add(adv)
        };
    }
    bridged.sample_age_ms = 0;
    bridged.timestamp_unix_ms = unix_timestamp_ms();
    Some(bridged)
}

async fn query_apple_music_platform() -> Option<PlaybackState> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(Some(pb)) = media_windows::get_apple_music_media().await {
            return Some(pb);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(Some(pb)) = media_macos::get_apple_music_media().await {
            return Some(pb);
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(Some(pb)) = media_linux::get_apple_music_media().await {
            return Some(pb);
        }
    }
    None
}

fn idle_playback_state(
    source: PlaybackSource,
    title: &str,
    artist: &str,
    source_app: Option<&str>,
    status_message: Option<String>,
) -> PlaybackState {
    PlaybackState {
        source,
        is_playing: false,
        playback_status: PlaybackPlayState::Idle,
        track_id: format!("idle:{source:?}"),
        title: title.to_string(),
        artist: artist.to_string(),
        album: None,
        duration_ms: 0,
        position_ms: 0,
        sample_age_ms: 0,
        artwork_url: None,
        artwork_base64: None,
        timestamp_unix_ms: unix_timestamp_ms(),
        source_app: source_app.map(str::to_string),
        status_message,
        sync_seq: 0,
        timeline_authoritative: false,
    }
}

fn current_install_stamp() -> String {
    let build_stamp = option_env!("NOIR_LYRICS_BUILD_STAMP").unwrap_or("dev");
    let (exe_size, exe_mtime_nanos) = std::env::current_exe()
        .ok()
        .and_then(|path| std::fs::metadata(path).ok())
        .map(|meta| {
            let size = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            (size, mtime)
        })
        .unwrap_or((0, 0));

    format!("{build_stamp}:{exe_size}:{exe_mtime_nanos}")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve Tauri app_data_dir: {e}"))?;
            storage::migrate_legacy_appdata_if_needed(&app_data_dir);
            let db_path = storage::db_path_in_dir(&app_data_dir);
            let storage = Arc::new(Storage::new(db_path)?);
            let install_stamp = current_install_stamp();
            if let Ok(true) = storage.sync_install_stamp(&install_stamp) {
                eprintln!(
                    "[NoirLyrics][STORAGE] New executable detected; cleared previous install lyrics cache & settings."
                );
            }
            let initial_settings = storage.load_settings()?;

            app.manage(AppState {
                storage,
                settings: RwLock::new(initial_settings),
                http: OnceLock::new(),
                app_data_dir,
                last_external: Mutex::new(None),
            });

            let app_emit = app.handle().clone();
            let last_idle_emitted = Arc::new(Mutex::new(false));
            media_windows::spawn_media_watcher(move |maybe_pb| {
                let state = app_emit.state::<AppState>();

                if let Some(pb) = maybe_pb {
                    remember_external_playback(&state, &pb);
                    if let Ok(mut guard) = last_idle_emitted.lock() {
                        *guard = false;
                    }
                    let _ = app_emit.emit("playback-state", stamp_sync_seq(pb));
                } else if let Some(bridged) = try_bridge_external_dropout(&state) {
                    let _ = app_emit.emit("playback-state", stamp_sync_seq(bridged));
                } else {
                    let should_emit = last_idle_emitted
                        .lock()
                        .map(|mut g| {
                            if *g {
                                false
                            } else {
                                *g = true;
                                true
                            }
                        })
                        .unwrap_or(true);
                    if should_emit {
                        let idle = idle_playback_state(
                            PlaybackSource::AppleMusic,
                            "Waiting for Apple Music",
                            "Apple Music",
                            Some("Apple Music"),
                            Some("Play a song in Apple Music to visualize lyrics.".to_string()),
                        );
                        let _ = app_emit.emit("playback-state", stamp_sync_seq(idle));
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_playback_state,
            fetch_lyrics,
            search_lyrics,
            apply_lyrics_candidate,
            get_settings,
            save_settings,
            get_track_offset,
            save_track_offset,
            export_sync_trace,
            get_platform_capabilities,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Noir-Lyrics Tauri application");
}
