mod lrc;
mod lyrics_client;
mod media_linux;
mod media_macos;
mod media_windows;
mod models;
mod spotify;
mod storage;

use models::{
    unix_timestamp_ms, AppSettings, LyricsCandidate, LyricsResult, PlatformCapabilities,
    PlaybackPlayState, PlaybackSource, PlaybackState, SpotifyStatus,
};
use reqwest::Client;
use spotify::SpotifyService;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Instant;
use storage::Storage;
use tauri::{AppHandle, Emitter, Manager, State};

const SESSION_DROPOUT_GRACE_MS: u128 = 1500;

fn stamp_sync_seq(mut pb: PlaybackState) -> PlaybackState {
    if pb.sync_seq == 0 {
        pb.sync_seq = models::next_sync_seq();
    }
    pb
}

pub struct LastExternalPlayback {
    pub prefer_source: String,
    pub state: PlaybackState,
    pub captured_at: Instant,
}

pub struct AppState {
    pub storage: Arc<Storage>,
    pub settings: RwLock<AppSettings>,
    pub spotify: Arc<SpotifyService>,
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
async fn set_playback_source(
    state: State<'_, AppState>,
    source: String,
) -> Result<PlaybackState, String> {
    let normalized = normalize_source(&source)?;
    let updated = {
        let mut guard = state
            .settings
            .write()
            .map_err(|_| "Settings lock poisoned".to_string())?;
        guard.prefer_source = normalized.to_string();
        guard.clone()
    };
    state.storage.save_settings(&updated)?;
    if let Ok(mut guard) = state.last_external.lock() {
        *guard = None;
    }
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
    settings.prefer_source = normalize_source(&settings.prefer_source)?.to_string();
    settings.animation_intensity = settings.animation_intensity.clamp(0.0, 2.0);
    settings.particle_intensity = settings.particle_intensity.clamp(0.0, 2.0);
    settings.font_scale = settings.font_scale.clamp(0.6, 2.0);
    settings.spotify_client_id = settings.spotify_client_id.trim().to_string();
    settings.lyric_offset_ms = settings.lyric_offset_ms.clamp(-5000, 5000);

    state.storage.save_settings(&settings)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = settings.clone();
    }
    Ok(settings)
}

#[tauri::command]
async fn get_spotify_status(state: State<'_, AppState>) -> Result<SpotifyStatus, String> {
    let client_id = state
        .settings
        .read()
        .map(|g| g.spotify_client_id.clone())
        .map_err(|_| "Settings lock poisoned".to_string())?;
    Ok(state.spotify.status_for_client(&state.storage, &client_id))
}

#[tauri::command]
async fn start_spotify_auth(
    app: AppHandle,
    state: State<'_, AppState>,
    client_id: String,
) -> Result<SpotifyStatus, String> {
    let trimmed = client_id.trim().to_string();
    if !trimmed.is_empty() {
        if let Ok(mut guard) = state.settings.write() {
            guard.spotify_client_id = trimmed.clone();
        }
    }
    let http = state.http()?.clone();
    state
        .spotify
        .start_auth(app, http, Arc::clone(&state.storage), trimmed)
        .await
}

#[tauri::command]
async fn disconnect_spotify(state: State<'_, AppState>) -> Result<SpotifyStatus, String> {
    let client_id = state
        .settings
        .read()
        .map(|g| g.spotify_client_id.clone())
        .map_err(|_| "Settings lock poisoned".to_string())?;
    state.spotify.disconnect(&state.storage, &client_id)
}

#[tauri::command]
async fn get_platform_capabilities(
    state: State<'_, AppState>,
) -> Result<PlatformCapabilities, String> {
    let os = std::env::consts::OS.to_string();
    let gsmtc_supported = cfg!(target_os = "windows") || cfg!(target_os = "linux") || cfg!(target_os = "macos");
    let apple_music_supported =
        cfg!(target_os = "windows") || cfg!(target_os = "macos") || cfg!(target_os = "linux");

    let mut limitations = vec![
        "Auto mode detects local Spotify, Apple Music, and browser playback automatically with zero sign-in.".to_string(),
        "Spotify account login (PKCE OAuth) is optional and uses http://127.0.0.1:43821/callback.".to_string(),
        "LRCLIB, LyricsPlus, Karalyr, and NetEase are queried automatically with word-sync priority; use Search Lyrics to re-match manually.".to_string(),
    ];

    if cfg!(target_os = "windows") {
        limitations.push(
            "Windows GSMTC detects Spotify, Apple Music, TIDAL, Chrome, Edge, Firefox, and VLC automatically; position updates are smoothly interpolated between polls.".to_string(),
        );
    } else if cfg!(target_os = "macos") {
        limitations.push(
            "macOS queries Music.app and Spotify Desktop automatically via Automation; grant Automation permission when prompted.".to_string(),
        );
    } else if cfg!(target_os = "linux") {
        limitations.push(
            "Linux detects Spotify, Cider/Apple Music, VLC, Rhythmbox, and browsers via MPRIS2 (playerctl or gdbus).".to_string(),
        );
    }

    Ok(PlatformCapabilities {
        os,
        gsmtc_supported,
        apple_music_supported,
        spotify_pkce_supported: true,
        app_data_dir: state.app_data_dir.to_string_lossy().into_owned(),
        limitations,
    })
}

async fn resolve_playback_state(state: &AppState) -> Result<PlaybackState, String> {
    let (prefer_source, spotify_client_id) = {
        let guard = state
            .settings
            .read()
            .map_err(|_| "Settings lock poisoned".to_string())?;
        (guard.prefer_source.clone(), guard.spotify_client_id.clone())
    };

    match prefer_source.as_str() {
        "spotify" => {
            let status = state
                .spotify
                .status_for_client(&state.storage, &spotify_client_id);
            if !status.configured || !status.connected {
                return Ok(stamp_sync_seq(idle_playback_state(
                    PlaybackSource::Spotify,
                    "Spotify Not Connected",
                    "Connect Spotify PKCE in Settings",
                    Some("Spotify"),
                    Some(
                        status
                            .last_error
                            .unwrap_or_else(|| "Configure your Spotify Client ID and connect in Settings".to_string()),
                    ),
                )));
            }
            let http = state.http()?;
            match state
                .spotify
                .get_playback_with_client_id(http, &state.storage, &spotify_client_id)
                .await
            {
                Ok(Some(pb)) => return Ok(stamp_sync_seq(pb)),
                Ok(None) => Ok(stamp_sync_seq(idle_playback_state(
                    PlaybackSource::Spotify,
                    "Nothing Playing on Spotify",
                    "Spotify Connect",
                    Some("Spotify"),
                    Some("Start playing a track in Spotify to sync lyrics".to_string()),
                ))),
                Err(err) => Ok(stamp_sync_seq(idle_playback_state(
                    PlaybackSource::Spotify,
                    "Spotify Unavailable",
                    "Spotify Connect",
                    Some("Spotify"),
                    Some(err),
                ))),
            }
        }
        "apple_music" => {
            if let Some(pb) = query_apple_music_platform().await {
                remember_external_playback(state, "apple_music", &pb);
                return Ok(stamp_sync_seq(pb));
            }
            if let Some(bridged) = try_bridge_external_dropout(state, "apple_music") {
                return Ok(stamp_sync_seq(bridged));
            }
            let hint = if cfg!(target_os = "windows") || cfg!(target_os = "macos") {
                "Open Apple Music and play a track to sync lyrics"
            } else {
                "Apple Music desktop detection is supported on Windows (GSMTC) and macOS (Music.app)"
            };
            Ok(stamp_sync_seq(idle_playback_state(
                PlaybackSource::AppleMusic,
                "Apple Music Not Active",
                "Apple Music",
                Some("Apple Music"),
                Some(hint.to_string()),
            )))
        }
        "system" => {
            if let Some(pb) = query_system_media_platform().await {
                remember_external_playback(state, "system", &pb);
                return Ok(stamp_sync_seq(pb));
            }
            if let Some(bridged) = try_bridge_external_dropout(state, "system") {
                return Ok(stamp_sync_seq(bridged));
            }
            Ok(stamp_sync_seq(idle_playback_state(
                PlaybackSource::SystemMedia,
                "No Active Media Session",
                "System Media",
                None,
                Some("Play music in Spotify, Apple Music, or a browser to sync".to_string()),
            )))
        }
        // "auto": Prefer active local desktop media (<2ms WinRT/SMTC sync) before remote Spotify Web API.
        _ => {
            let local_pb = query_system_media_platform().await;
            if let Some(pb) = local_pb.as_ref() {
                if pb.is_playing || pb.playback_status == PlaybackPlayState::Buffering {
                    remember_external_playback(state, "auto", pb);
                    return Ok(stamp_sync_seq(pb.clone()));
                }
            }

            if !spotify_client_id.trim().is_empty() && state.spotify.has_tokens(&state.storage) {
                if let Ok(http) = state.http() {
                    if let Ok(Some(pb)) = state
                        .spotify
                        .get_playback_with_client_id(http, &state.storage, &spotify_client_id)
                        .await
                    {
                        if pb.is_playing {
                            remember_external_playback(state, "auto", &pb);
                            return Ok(stamp_sync_seq(pb));
                        }
                    }
                }
            }

            if let Some(pb) = local_pb {
                remember_external_playback(state, "auto", &pb);
                return Ok(stamp_sync_seq(pb));
            }

            if let Some(bridged) = try_bridge_external_dropout(state, "auto") {
                return Ok(stamp_sync_seq(bridged));
            }

            Ok(stamp_sync_seq(idle_playback_state(
                PlaybackSource::SystemMedia,
                "Waiting for Music",
                "System Media",
                None,
                Some("Play a song in Spotify, Apple Music, or any desktop player to visualize lyrics".to_string()),
            )))
        }
    }
}

fn remember_external_playback(state: &AppState, prefer_source: &str, pb: &PlaybackState) {
    if pb.playback_status == PlaybackPlayState::Idle {
        return;
    }
    if let Ok(mut guard) = state.last_external.lock() {
        *guard = Some(LastExternalPlayback {
            prefer_source: prefer_source.to_string(),
            state: pb.clone(),
            captured_at: Instant::now(),
        });
    }
}

fn try_bridge_external_dropout(state: &AppState, prefer_source: &str) -> Option<PlaybackState> {
    let guard = state.last_external.lock().ok()?;
    let cached = guard.as_ref()?;
    if cached.prefer_source != prefer_source {
        return None;
    }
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

async fn query_system_media_platform() -> Option<PlaybackState> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(Some(pb)) = media_windows::get_active_media().await {
            return Some(pb);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(Some(pb)) = media_macos::get_active_media().await {
            return Some(pb);
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(Some(pb)) = media_linux::get_active_media().await {
            return Some(pb);
        }
    }
    None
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

fn normalize_source(source: &str) -> Result<&'static str, String> {
    match source.trim().to_ascii_lowercase().as_str() {
        "auto" => Ok("auto"),
        "system" | "systemmedia" | "system_media" => Ok("system"),
        "spotify" => Ok("spotify"),
        "apple_music" | "applemusic" | "apple-music" => Ok("apple_music"),
        other => Err(format!(
            "Unsupported playback source '{other}'. Expected auto, system, spotify, or apple_music."
        )),
    }
}

fn current_install_stamp() -> String {
    let build_stamp = option_env!("VERSE_BUILD_STAMP").unwrap_or("dev");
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
            let db_path = storage::db_path_in_dir(&app_data_dir);
            let storage = Arc::new(Storage::new(db_path)?);
            let install_stamp = current_install_stamp();
            if let Ok(true) = storage.sync_install_stamp(&install_stamp) {
                eprintln!(
                    "[VERSE][STORAGE] New executable detected; cleared previous install lyrics cache & settings."
                );
            }
            let initial_settings = storage.load_settings()?;

            app.manage(AppState {
                storage,
                settings: RwLock::new(initial_settings),
                spotify: Arc::new(SpotifyService::new()),
                http: OnceLock::new(),
                app_data_dir,
                last_external: Mutex::new(None),
            });

            let app_query = app.handle().clone();
            let app_emit = app.handle().clone();
            let last_idle_sig = Arc::new(Mutex::new(Option::<String>::None));
            media_windows::spawn_media_watcher(
                move || {
                    let state = app_query.state::<AppState>();
                    let prefer = state
                        .settings
                        .read()
                        .map(|g| g.prefer_source.clone())
                        .unwrap_or_else(|_| "auto".to_string());
                    match prefer.as_str() {
                        "spotify" => None,
                        "apple_music" => Some(true),
                        _ => Some(false),
                    }
                },
                move |maybe_pb| {
                    let state = app_emit.state::<AppState>();
                    let (prefer, has_spotify) = match state.settings.read() {
                        Ok(g) => (
                            g.prefer_source.clone(),
                            !g.spotify_client_id.trim().is_empty() && state.spotify.has_tokens(&state.storage),
                        ),
                        Err(_) => ("auto".to_string(), false),
                    };
                    if prefer == "spotify" {
                        return;
                    }

                    if let Some(pb) = maybe_pb {
                        if prefer == "auto"
                            && has_spotify
                            && !pb.is_playing
                            && pb.playback_status != PlaybackPlayState::Buffering
                        {
                            // In auto mode with Spotify PKCE connected, don't let a paused local session clobber remote Spotify Connect.
                            return;
                        }
                        remember_external_playback(&state, &prefer, &pb);
                        if let Ok(mut guard) = last_idle_sig.lock() {
                            *guard = None;
                        }
                        let _ = app_emit.emit("playback-state", stamp_sync_seq(pb));
                    } else if prefer != "auto" || !has_spotify {
                        if let Some(bridged) = try_bridge_external_dropout(&state, &prefer) {
                            let _ = app_emit.emit("playback-state", stamp_sync_seq(bridged));
                        } else {
                            let idle_key = format!("idle:{prefer}");
                            let should_emit = last_idle_sig
                                .lock()
                                .map(|mut g| {
                                    if g.as_deref() == Some(&idle_key) {
                                        false
                                    } else {
                                        *g = Some(idle_key.clone());
                                        true
                                    }
                                })
                                .unwrap_or(true);
                            if should_emit {
                                let idle = match prefer.as_str() {
                                    "apple_music" => idle_playback_state(
                                        PlaybackSource::AppleMusic,
                                        "Apple Music Not Active",
                                        "Apple Music",
                                        Some("Apple Music"),
                                        Some("Open Apple Music and play a track to sync lyrics".to_string()),
                                    ),
                                    "system" => idle_playback_state(
                                        PlaybackSource::SystemMedia,
                                        "No Active Media Session",
                                        "System Media",
                                        None,
                                        Some("Play music in Spotify, Apple Music, or a browser to sync".to_string()),
                                    ),
                                    _ => idle_playback_state(
                                        PlaybackSource::SystemMedia,
                                        "Waiting for Music",
                                        "System Media",
                                        None,
                                        Some("Play a song in Spotify, Apple Music, or any desktop player to visualize lyrics".to_string()),
                                    ),
                                };
                                let _ = app_emit.emit("playback-state", stamp_sync_seq(idle));
                            }
                        }
                    }
                },
            );

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_playback_state,
            set_playback_source,
            fetch_lyrics,
            search_lyrics,
            apply_lyrics_candidate,
            get_settings,
            save_settings,
            get_spotify_status,
            start_spotify_auth,
            disconnect_spotify,
            get_platform_capabilities,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VERSE Tauri application");
}
