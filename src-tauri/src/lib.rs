mod logging;
mod lrc;
mod lyrics_client;
mod media_linux;
mod media_macos;
mod media_windows;
mod models;
mod storage;

use models::{
    unix_timestamp_ms, AppSettings, CacheStats, LyricsCandidate, LyricsResult, PlatformCapabilities,
    PlaybackPlayState, PlaybackSource, PlaybackState, WindowGeometry,
};
use reqwest::Client;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Instant;
use storage::Storage;
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, State, WindowEvent};
use tauri_plugin_opener::OpenerExt;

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
    pub started_at: Instant,
    pub window_shown: Mutex<bool>,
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
        self.http
            .get()
            .ok_or_else(|| "Failed to retrieve initialized HTTP client".to_string())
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
    if let Err(err) = set_windows_autostart(settings.start_with_windows) {
        eprintln!("[NoirLyrics][STARTUP] Failed updating Windows Run registry: {err}");
    }
    if let Ok(mut guard) = state.settings.write() {
        *guard = settings.clone();
    }
    Ok(settings)
}

#[cfg(target_os = "windows")]
fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW,
        HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_SZ,
    };

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
        .encode_utf16()
        .collect();
    let val_name: Vec<u16> = "NoirLyrics\0".encode_utf16().collect();

    if !enabled {
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                0,
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status.is_ok() {
            let _ = unsafe { RegDeleteValueW(hkey, PCWSTR(val_name.as_ptr())) };
            let _ = unsafe { RegCloseKey(hkey) };
        }
        return Ok(());
    }

    let exe_path = std::env::current_exe()
        .map_err(|e| format!("Failed resolving executable path: {e}"))?;
    let exe_cmd = format!("\"{}\"\0", exe_path.display());
    let wide_cmd: Vec<u16> = exe_cmd.encode_utf16().collect();
    let byte_slice = unsafe {
        std::slice::from_raw_parts(wide_cmd.as_ptr() as *const u8, wide_cmd.len() * 2)
    };

    let mut hkey = HKEY::default();
    let status = unsafe { RegCreateKeyW(HKEY_CURRENT_USER, PCWSTR(subkey.as_ptr()), &mut hkey) };
    if status.is_err() {
        return Err(format!("RegCreateKeyW failed: {:?}", status));
    }
    let res = unsafe {
        RegSetValueExW(
            hkey,
            PCWSTR(val_name.as_ptr()),
            0,
            REG_SZ,
            Some(byte_slice),
        )
    };
    let _ = unsafe { RegCloseKey(hkey) };
    if res.is_err() {
        return Err(format!("RegSetValueExW failed: {:?}", res));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn set_windows_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}

fn build_cache_stats(state: &AppState) -> Result<CacheStats, String> {
    let (lyrics_entries, lyrics_bytes) = state.storage.get_lyrics_cache_stats()?;
    let (artwork_entries, artwork_bytes) = media_windows::artwork_cache_stats();
    let db_path = storage::db_path_in_dir(&state.app_data_dir);
    let db_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
    Ok(CacheStats {
        lyrics_entries,
        lyrics_bytes,
        artwork_entries,
        artwork_bytes,
        db_bytes,
        total_cache_bytes: artwork_bytes.saturating_add(db_bytes),
    })
}

#[tauri::command]
async fn get_cache_stats(state: State<'_, AppState>) -> Result<CacheStats, String> {
    build_cache_stats(&state)
}

#[tauri::command]
async fn clear_cache(state: State<'_, AppState>) -> Result<CacheStats, String> {
    state.storage.clear_lyrics_cache()?;
    media_windows::clear_artwork_cache();
    build_cache_stats(&state)
}

#[tauri::command]
async fn reset_app_data(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    state.storage.reset_all_data()?;
    media_windows::clear_artwork_cache();
    let _ = set_windows_autostart(false);
    let defaults = AppSettings::default();
    if let Ok(mut guard) = state.settings.write() {
        *guard = defaults.clone();
    }
    let _ = window.set_always_on_top(false);
    Ok(defaults)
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
async fn open_logs_folder(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = logging::logs_dir_for_app(&state.app_data_dir);
    let dir_str = dir.to_string_lossy().into_owned();
    app.opener()
        .open_path(dir_str.clone(), None::<&str>)
        .map_err(|e| format!("Failed to open logs folder: {e}"))?;
    Ok(dir_str)
}

#[tauri::command]
async fn mark_window_ready(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    frontend_ready_ms: Option<u64>,
) -> Result<u64, String> {
    let elapsed_ms = state.started_at.elapsed().as_millis() as u64;
    let first_show = state
        .window_shown
        .lock()
        .map(|mut g| {
            let prev = *g;
            *g = true;
            !prev
        })
        .unwrap_or(false);

    if first_show {
        let _ = window.show();
        let _ = window.set_focus();
        logging::write_log_line(
            "INFO",
            &format!(
                "Cold start first-frame window visible in {}ms (frontend={:?}ms)",
                elapsed_ms, frontend_ready_ms
            ),
        );
        if logging::sync_debug_enabled() {
            eprintln!(
                "[NoirLyrics][PERF] Cold start first-frame window visible in {}ms (frontend={:?}ms)",
                elapsed_ms, frontend_ready_ms
            );
        }
    }
    Ok(elapsed_ms)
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

fn current_app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// Validates that saved physical window geometry intersects a live monitor by at least 160x100px
/// so disconnected secondary monitors or DPI changes never strand the window off-screen.
fn validate_window_geometry_for_monitors(
    geom: &WindowGeometry,
    monitors: &[(i32, i32, u32, u32)],
) -> bool {
    if geom.width < 640 || geom.height < 360 || geom.width > 12_000 || geom.height > 8_000 {
        return false;
    }
    if monitors.is_empty() {
        return false;
    }
    let gx1 = geom.x;
    let gy1 = geom.y;
    let gx2 = geom.x.saturating_add(geom.width as i32);
    let gy2 = geom.y.saturating_add(geom.height as i32);

    monitors.iter().any(|&(mx, my, mw, mh)| {
        let mx2 = mx.saturating_add(mw as i32);
        let my2 = my.saturating_add(mh as i32);
        let overlap_w = gx2.min(mx2).saturating_sub(gx1.max(mx));
        let overlap_h = gy2.min(my2).saturating_sub(gy1.max(my));
        overlap_w >= 160 && overlap_h >= 100
    })
}

fn persist_current_window_geometry(win: &tauri::WebviewWindow) {
    let state = win.state::<AppState>();
    let in_compact = state
        .settings
        .read()
        .map(|g| g.compact_mode)
        .unwrap_or(false);
    if in_compact {
        return;
    }
    if win.is_minimized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false) {
        return;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    if maximized {
        if let Ok(Some(mut existing)) = state.storage.load_window_geometry() {
            existing.maximized = true;
            let _ = state.storage.save_window_geometry(&existing);
        } else {
            let _ = state.storage.save_window_geometry(&WindowGeometry {
                x: 0,
                y: 0,
                width: 1280,
                height: 720,
                maximized: true,
            });
        }
        return;
    }
    if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
        if size.width >= 640 && size.height >= 360 {
            let _ = state.storage.save_window_geometry(&WindowGeometry {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: false,
            });
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started_at = Instant::now();
    match tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve Tauri app_data_dir: {e}"))?;
            storage::migrate_legacy_appdata_if_needed(&app_data_dir);
            logging::init_logging(&app_data_dir);
            let db_path = storage::db_path_in_dir(&app_data_dir);
            let storage = Arc::new(Storage::new(db_path)?);
            let version = current_app_version();
            if let Ok(true) = storage.sync_app_version(version) {
                logging::write_log_line(
                    "INFO",
                    &format!("Initialized app version {version}; preserved preferences and refreshed stale lyrics cache"),
                );
            }
            let initial_settings = storage.load_settings()?;
            let saved_geom = storage.load_window_geometry().ok().flatten();

            app.manage(AppState {
                storage,
                settings: RwLock::new(initial_settings),
                http: OnceLock::new(),
                app_data_dir,
                last_external: Mutex::new(None),
                started_at,
                window_shown: Mutex::new(false),
            });

            if let Some(win) = app.get_webview_window("main") {
                if let Some(geom) = saved_geom {
                    let monitor_rects: Vec<(i32, i32, u32, u32)> = win
                        .available_monitors()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|m| {
                            let p = m.position();
                            let s = m.size();
                            (p.x, p.y, s.width, s.height)
                        })
                        .collect();
                    if validate_window_geometry_for_monitors(&geom, &monitor_rects) {
                        let _ = win.set_size(Size::Physical(PhysicalSize::new(
                            geom.width,
                            geom.height,
                        )));
                        let _ = win.set_position(Position::Physical(PhysicalPosition::new(
                            geom.x, geom.y,
                        )));
                        if geom.maximized {
                            let _ = win.maximize();
                        }
                    } else {
                        let _ = win.center();
                    }
                } else {
                    let _ = win.center();
                }

                // Safety reveal fallback after 1.5s if frontend first-frame ping is delayed.
                let win_fallback = win.clone();
                let handle_fallback = app.handle().clone();
                std::thread::Builder::new()
                    .name("noir-lyrics-show-fallback".to_string())
                    .spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                        let state = handle_fallback.state::<AppState>();
                        let already_shown = state
                            .window_shown
                            .lock()
                            .map(|mut g| {
                                let prev = *g;
                                *g = true;
                                prev
                            })
                            .unwrap_or(false);
                        if !already_shown {
                            let _ = win_fallback.show();
                        }
                    })
                    .ok();
            }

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
        .on_window_event(|window, event| {
            if matches!(
                event,
                WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::CloseRequested { .. }
            ) {
                if let Some(webwin) = window.app_handle().get_webview_window(window.label()) {
                    persist_current_window_geometry(&webwin);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_playback_state,
            fetch_lyrics,
            search_lyrics,
            apply_lyrics_candidate,
            get_settings,
            save_settings,
            get_cache_stats,
            clear_cache,
            reset_app_data,
            get_track_offset,
            save_track_offset,
            export_sync_trace,
            open_logs_folder,
            mark_window_ready,
            get_platform_capabilities,
        ])
        .build(tauri::generate_context!())
    {
        Ok(app) => {
            app.run(|_app_handle, event| {
                if matches!(
                    event,
                    tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
                ) {
                    media_windows::shutdown_media_watcher();
                }
            });
        }
        Err(err) => {
            logging::write_log_line(
                "ERROR",
                &format!("Failed to build Noir-Lyrics Tauri application: {err}"),
            );
            eprintln!("[NoirLyrics][ERROR] Failed to build Noir-Lyrics Tauri application: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::validate_window_geometry_for_monitors;
    use crate::models::WindowGeometry;

    #[test]
    fn validates_saved_window_geometry_against_monitors() {
        let monitors = vec![(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        assert!(validate_window_geometry_for_monitors(
            &WindowGeometry {
                x: 100,
                y: 100,
                width: 1280,
                height: 720,
                maximized: false,
            },
            &monitors
        ));
        // Disconnected third monitor at x = -2560 -> must reject so startup re-centers cleanly!
        assert!(!validate_window_geometry_for_monitors(
            &WindowGeometry {
                x: -2560,
                y: 0,
                width: 1280,
                height: 720,
                maximized: false,
            },
            &monitors
        ));
    }
}
