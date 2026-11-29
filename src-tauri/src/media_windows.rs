use crate::models::PlaybackState;
#[cfg(any(target_os = "windows", test))]
use std::time::Instant;

/// Returns `true` if a Windows GSMTC `SourceAppUserModelId` belongs to Apple Music.
pub fn is_apple_music_app_id(app_id: &str) -> bool {
    let lower = app_id.trim().to_ascii_lowercase();
    lower.contains("applemusic") || lower.contains("apple.music")
}

#[cfg(any(target_os = "windows", test))]
struct TimelineTracker {
    track_id: String,
    raw_pos_ms: u64,
    last_pos_ms: u64,
    observed_at: Instant,
    was_playing: bool,
    regression_streak: u8,
}

#[cfg(any(target_os = "windows", test))]
fn resolve_timeline_position(
    tracker: &mut Option<TimelineTracker>,
    track_id: &str,
    is_playing: bool,
    raw_pos_ms: u64,
    end_ms: u64,
    winrt_delta_ms: Option<u64>,
    now: Instant,
) -> u64 {
    let clamp_end = |pos: u64| if end_ms > 0 { pos.min(end_ms) } else { pos };
    let winrt_pos = winrt_delta_ms
        .filter(|&d| d < 3_600_000)
        .map(|d| raw_pos_ms.saturating_add(d));

    if !is_playing {
        // When buffering (`Changing`) or pausing, preserve monotonic position if raw_pos_ms snapped to 0 transiently mid-track unless paused explicitly at 0.
        let pos = clamp_end(raw_pos_ms);
        *tracker = Some(TimelineTracker {
            track_id: track_id.to_string(),
            raw_pos_ms,
            last_pos_ms: pos,
            observed_at: now,
            was_playing: false,
            regression_streak: 0,
        });
        return pos;
    }

    let mut next_streak = 0u8;
    let pos = match tracker.as_ref() {
        Some(prev) if prev.track_id == track_id => {
            let prev_est = if prev.was_playing {
                prev.last_pos_ms
                    .saturating_add(now.saturating_duration_since(prev.observed_at).as_millis() as u64)
            } else {
                prev.last_pos_ms
            };

            let candidate = winrt_pos.unwrap_or_else(|| {
                if prev.was_playing {
                    prev_est.max(raw_pos_ms)
                } else {
                    raw_pos_ms
                }
            });

            if !prev.was_playing {
                // Resuming from pause or buffering: adopt authoritative player position cleanly.
                candidate
            } else {
                // Real mid-song restart or explicit backward scrub (>= 1.8s raw jump).
                let is_real_backward_seek = raw_pos_ms.saturating_add(1800) < prev.raw_pos_ms
                    || (prev.last_pos_ms > 4500
                        && candidate.saturating_add(2400) < prev_est
                        && raw_pos_ms < prev.raw_pos_ms);

                // Real forward seek.
                let is_real_forward_seek = raw_pos_ms > prev_est.saturating_add(1200);

                if is_real_backward_seek {
                    eprintln!(
                        "[VERSE][SYNC][media_windows] Explicit backward seek on '{track_id}': {prev_est}ms -> {candidate}ms (raw {}ms -> {raw_pos_ms}ms)",
                        prev.raw_pos_ms
                    );
                    candidate
                } else if is_real_forward_seek {
                    candidate
                } else if candidate < prev_est {
                    let regression_ms = prev_est.saturating_sub(candidate);
                    next_streak = prev.regression_streak.saturating_add(1);
                    if regression_ms >= 120 {
                        eprintln!(
                            "[VERSE][SYNC][media_windows] Blocked backward regression on '{track_id}': -{regression_ms}ms (prev_est={prev_est}ms, candidate={candidate}ms, raw={raw_pos_ms}ms, streak={next_streak})"
                        );
                    }
                    // Strictly monotonic during continuous playback: never emit < prev.last_pos_ms.
                    // If >= 4 consecutive polls show WinRT genuinely behind, hold at prev.last_pos_ms
                    // so audio catches up smoothly instead of drifting ahead or jumping backward.
                    if next_streak >= 4 && prev_est > 4500 {
                        prev.last_pos_ms
                    } else {
                        prev_est.max(prev.last_pos_ms)
                    }
                } else {
                    candidate
                }
            }
        }
        _ => winrt_pos.unwrap_or(raw_pos_ms),
    };

    let clamped = clamp_end(pos);
    *tracker = Some(TimelineTracker {
        track_id: track_id.to_string(),
        raw_pos_ms,
        last_pos_ms: clamped,
        observed_at: now,
        was_playing: true,
        regression_streak: next_streak,
    });
    clamped
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{is_apple_music_app_id, resolve_timeline_position, TimelineTracker};
    use crate::models::{unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState, SharedStr};
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
    use std::sync::Mutex;
    use std::time::Instant;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionMediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};

    struct ArtworkCacheEntry {
        title: String,
        artist: String,
        album: String,
        data_uri: SharedStr,
    }

    static ARTWORK_CACHE: Mutex<Vec<ArtworkCacheEntry>> = Mutex::new(Vec::new());
    static TIMELINE_TRACKER: Mutex<Option<TimelineTracker>> = Mutex::new(None);
    static SESSION_MANAGER: Mutex<Option<GlobalSystemMediaTransportControlsSessionManager>> =
        Mutex::new(None);

    const MAX_ARTWORK_CACHE_ENTRIES: usize = 24;
    const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
    const MAX_THUMBNAIL_BYTES: u64 = 1024 * 1024;

    pub async fn query_media(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(move || query_media_sync(apple_music_only))
            .await
            .map_err(|e| format!("Windows GSMTC task failed: {e}"))?
    }

    fn get_or_init_manager(
        force_refresh: bool,
    ) -> Result<GlobalSystemMediaTransportControlsSessionManager, String> {
        if !force_refresh {
            if let Ok(guard) = SESSION_MANAGER.lock() {
                if let Some(mgr) = guard.as_ref() {
                    return Ok(mgr.clone());
                }
            }
        }

        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| format!("Failed to request Windows GSMTC session manager: {e}"))?
            .get()
            .map_err(|e| format!("Failed to await Windows GSMTC session manager: {e}"))?;

        if let Ok(mut guard) = SESSION_MANAGER.lock() {
            *guard = Some(manager.clone());
        }
        Ok(manager)
    }

    fn invalidate_manager() {
        if let Ok(mut guard) = SESSION_MANAGER.lock() {
            *guard = None;
        }
    }

    fn query_media_sync(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        let manager = get_or_init_manager(false)?;
        match query_with_manager(&manager, apple_music_only) {
            Ok(res) => Ok(res),
            Err(_) => {
                // Cached COM proxy may have disconnected; re-acquire once and retry.
                invalidate_manager();
                let fresh = get_or_init_manager(true)?;
                query_with_manager(&fresh, apple_music_only)
            }
        }
    }

    fn query_with_manager(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
        apple_music_only: bool,
    ) -> Result<Option<PlaybackState>, String> {
        let selected = if apple_music_only {
            find_apple_music_session(manager)?
        } else {
            let current = manager.GetCurrentSession().ok();
            let current_status = current
                .as_ref()
                .and_then(|s| s.GetPlaybackInfo().ok())
                .and_then(|p| p.PlaybackStatus().ok());
            let current_playing =
                current_status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);

            if current_playing {
                current.map(|s| (s, None, current_status))
            } else {
                // Prefer any actively Playing session (e.g. Spotify/Apple Music) over a paused browser tab.
                find_any_active_session(manager, true)?
                    .or_else(|| current.map(|s| (s, None, current_status)))
            }
        };

        let Some((session, known_app_id, known_status)) = selected else {
            return Ok(None);
        };

        read_session_state(&session, known_app_id, known_status)
    }

    fn find_apple_music_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Result<
        Option<(
            GlobalSystemMediaTransportControlsSession,
            Option<String>,
            Option<GlobalSystemMediaTransportControlsSessionPlaybackStatus>,
        )>,
        String,
    > {
        let sessions = manager
            .GetSessions()
            .map_err(|e| format!("Failed to enumerate GSMTC sessions: {e}"))?;
        let count = sessions.Size().unwrap_or(0);
        let mut fallback = None;

        for i in 0..count {
            let Ok(session) = sessions.GetAt(i) else {
                continue;
            };
            let app_id = session
                .SourceAppUserModelId()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default();
            if !is_apple_music_app_id(&app_id) {
                continue;
            }
            let status = session
                .GetPlaybackInfo()
                .and_then(|p| p.PlaybackStatus())
                .ok();
            if status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing) {
                return Ok(Some((session, Some(app_id), status)));
            }
            if fallback.is_none() {
                fallback = Some((session, Some(app_id), status));
            }
        }

        Ok(fallback)
    }

    fn find_any_active_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
        playing_only: bool,
    ) -> Result<
        Option<(
            GlobalSystemMediaTransportControlsSession,
            Option<String>,
            Option<GlobalSystemMediaTransportControlsSessionPlaybackStatus>,
        )>,
        String,
    > {
        let sessions = manager
            .GetSessions()
            .map_err(|e| format!("Failed to enumerate GSMTC sessions: {e}"))?;
        let count = sessions.Size().unwrap_or(0);
        let mut fallback_playing = None;

        for i in 0..count {
            let Ok(session) = sessions.GetAt(i) else {
                continue;
            };
            let status = session
                .GetPlaybackInfo()
                .and_then(|p| p.PlaybackStatus())
                .ok();
            if status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing) {
                let app_id = session
                    .SourceAppUserModelId()
                    .map(|s| s.to_string_lossy())
                    .unwrap_or_default();
                let lower = app_id.to_ascii_lowercase();
                if lower.contains("spotify")
                    || is_apple_music_app_id(&lower)
                    || lower.contains("tidal")
                {
                    return Ok(Some((session, Some(app_id), status)));
                }
                if fallback_playing.is_none() {
                    fallback_playing = Some((session, Some(app_id), status));
                }
            }
        }
        if fallback_playing.is_some() || playing_only {
            return Ok(fallback_playing);
        }
        Ok(sessions.GetAt(0).ok().map(|s| (s, None, None)))
    }

    fn read_session_state(
        session: &GlobalSystemMediaTransportControlsSession,
        known_app_id: Option<String>,
        known_status: Option<GlobalSystemMediaTransportControlsSessionPlaybackStatus>,
    ) -> Result<Option<PlaybackState>, String> {
        let status = match known_status {
            Some(st) => st,
            None => {
                let Ok(info) = session.GetPlaybackInfo() else {
                    return Ok(None);
                };
                info.PlaybackStatus()
                    .unwrap_or(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed)
            }
        };

        if matches!(
            status,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed
                | GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped
        ) {
            return Ok(None);
        }

        let playback_status = match status {
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => {
                PlaybackPlayState::Playing
            }
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Changing => {
                PlaybackPlayState::Buffering
            }
            _ => PlaybackPlayState::Paused,
        };
        let is_playing = playback_status == PlaybackPlayState::Playing;

        let props = match session.TryGetMediaPropertiesAsync() {
            Ok(op) => match op.get() {
                Ok(p) => p,
                Err(_) => return Ok(None),
            },
            Err(_) => return Ok(None),
        };

        let title = props
            .Title()
            .map(|s| s.to_string_lossy().trim().to_string())
            .unwrap_or_default();
        let artist = props
            .Artist()
            .map(|s| s.to_string_lossy().trim().to_string())
            .unwrap_or_default();
        let album = props
            .AlbumTitle()
            .map(|s| s.to_string_lossy().trim().to_string())
            .ok()
            .filter(|s| !s.is_empty());

        if title.is_empty() && artist.is_empty() {
            return Ok(None);
        }

        let app_id = match known_app_id {
            Some(id) => id,
            None => session
                .SourceAppUserModelId()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default(),
        };
        let is_apple_music = is_apple_music_app_id(&app_id);

        let (source, source_app, status_message) = if is_apple_music {
            (
                PlaybackSource::AppleMusic,
                Some("Apple Music".to_string()),
                Some("Live via Apple Music (Windows Media Session)".to_string()),
            )
        } else {
            let friendly_app = friendly_app_name(&app_id);
            let msg = match &friendly_app {
                Some(name) => format!("Live via {name} (Windows Media Session)"),
                None => "Live via Windows Media Session".to_string(),
            };
            (PlaybackSource::SystemMedia, friendly_app, Some(msg))
        };

        let track_id = format!(
            "{}:{}:{}",
            if is_apple_music { "apple-music" } else { "gsmtc" },
            title.to_ascii_lowercase(),
            artist.to_ascii_lowercase()
        );
        let timeline_sampled_at = Instant::now();
        let (duration_ms, position_ms) = read_timeline(session, &track_id, is_playing);

        let artwork_base64 = read_cached_or_fresh_thumbnail(
            &title,
            &artist,
            album.as_deref().unwrap_or(""),
            &props,
        );
        let sample_age_ms = timeline_sampled_at.elapsed().as_millis() as u64;

        Ok(Some(PlaybackState {
            source,
            is_playing,
            playback_status,
            track_id,
            title,
            artist,
            album,
            duration_ms,
            position_ms,
            sample_age_ms,
            artwork_url: None,
            artwork_base64,
            timestamp_unix_ms: unix_timestamp_ms(),
            source_app,
            status_message,
            demo_track_index: None,
            demo_track_count: crate::demo::DEMO_TRACK_COUNT,
        }))
    }

    fn read_timeline(
        session: &GlobalSystemMediaTransportControlsSession,
        track_id: &str,
        is_playing: bool,
    ) -> (u64, u64) {
        let Ok(timeline) = session.GetTimelineProperties() else {
            return (0, 0);
        };

        let end_ms = timeline
            .EndTime()
            .map(|t| (t.Duration / 10_000).max(0) as u64)
            .unwrap_or(0);
        let raw_pos_ms = timeline
            .Position()
            .map(|t| (t.Duration / 10_000).max(0) as u64)
            .unwrap_or(0);

        let winrt_delta_ms = timeline.LastUpdatedTime().ok().and_then(|last_updated| {
            if last_updated.UniversalTime <= 0 {
                return None;
            }
            let now_100ns = (unix_timestamp_ms() as i64)
                .saturating_mul(10_000)
                .saturating_add(WINDOWS_TO_UNIX_EPOCH_100NS);
            if now_100ns > last_updated.UniversalTime {
                let delta_ms = ((now_100ns - last_updated.UniversalTime) / 10_000) as u64;
                if delta_ms < 3_600_000 {
                    return Some(delta_ms);
                }
            }
            None
        });

        let pos_ms = if let Ok(mut guard) = TIMELINE_TRACKER.lock() {
            resolve_timeline_position(
                &mut guard,
                track_id,
                is_playing,
                raw_pos_ms,
                end_ms,
                winrt_delta_ms,
                Instant::now(),
            )
        } else {
            let fallback = raw_pos_ms.saturating_add(winrt_delta_ms.unwrap_or(0));
            if end_ms > 0 { fallback.min(end_ms) } else { fallback }
        };

        (end_ms, pos_ms)
    }

    fn read_cached_or_fresh_thumbnail(
        title: &str,
        artist: &str,
        album: &str,
        props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
    ) -> Option<SharedStr> {
        if let Ok(mut guard) = ARTWORK_CACHE.lock() {
            // Fast path: unchanged active track skips allocation and vector shifting.
            if let Some(last) = guard.last() {
                if last.title == title && last.artist == artist && last.album == album {
                    return Some(last.data_uri.clone());
                }
            }
            if let Some(pos) = guard
                .iter()
                .position(|e| e.title == title && e.artist == artist && e.album == album)
            {
                let entry = guard.remove(pos);
                let val = entry.data_uri.clone();
                guard.push(entry);
                return Some(val);
            }
        }

        // Only access WinRT Thumbnail() and open the COM stream on cache miss.
        let thumb = props.Thumbnail().ok()?;
        let data_uri = SharedStr::from(read_thumbnail_data_uri(&thumb)?);

        if let Ok(mut guard) = ARTWORK_CACHE.lock() {
            if let Some(pos) = guard
                .iter()
                .position(|e| e.title == title && e.artist == artist && e.album == album)
            {
                guard.remove(pos);
            } else if guard.len() >= MAX_ARTWORK_CACHE_ENTRIES {
                guard.remove(0);
            }
            guard.push(ArtworkCacheEntry {
                title: title.to_string(),
                artist: artist.to_string(),
                album: album.to_string(),
                data_uri: data_uri.clone(),
            });
        }

        Some(data_uri)
    }

    fn read_thumbnail_data_uri(thumb: &IRandomAccessStreamReference) -> Option<String> {
        let stream = thumb.OpenReadAsync().ok()?.get().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > MAX_THUMBNAIL_BYTES {
            return None;
        }

        let mime = stream
            .ContentType()
            .ok()
            .map(|s| s.to_string_lossy())
            .filter(|s| s.starts_with("image/"))
            .unwrap_or_else(|| "image/jpeg".to_string());

        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
        if loaded == 0 {
            return None;
        }
        let mut buf = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut buf).ok()?;

        let encoded = BASE64_STANDARD.encode(&buf);
        Some(format!("data:{mime};base64,{encoded}"))
    }

    fn friendly_app_name(app_id: &str) -> Option<String> {
        let trimmed = app_id.trim();
        if trimmed.is_empty() {
            return None;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("spotify") {
            return Some("Spotify".to_string());
        }
        if is_apple_music_app_id(&lower) {
            return Some("Apple Music".to_string());
        }
        if lower.contains("msedge") {
            return Some("Microsoft Edge".to_string());
        }
        if lower.contains("chrome") {
            return Some("Google Chrome".to_string());
        }
        if lower.contains("firefox") {
            return Some("Firefox".to_string());
        }
        if lower.contains("tidal") {
            return Some("TIDAL".to_string());
        }
        if lower.contains("foobar") {
            return Some("foobar2000".to_string());
        }
        if lower.contains("vlc") {
            return Some("VLC".to_string());
        }
        let short = trimmed
            .split(['!', '\\', '/'])
            .next_back()
            .unwrap_or(trimmed)
            .trim_end_matches(".exe");
        if short.is_empty() {
            None
        } else {
            Some(short.to_string())
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use crate::models::PlaybackState;

    pub async fn query_media(_apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        Ok(None)
    }
}

/// Queries the active Windows GSMTC media session (tagging Apple Music sessions as `PlaybackSource::AppleMusic`).
pub async fn get_active_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media(false).await
}

/// Queries specifically for an Apple Music Windows GSMTC session.
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media(true).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn detects_apple_music_app_ids() {
        assert!(is_apple_music_app_id("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"));
        assert!(is_apple_music_app_id("AppleMusic.exe"));
        assert!(is_apple_music_app_id("com.apple.music"));
        assert!(!is_apple_music_app_id("Spotify.exe"));
        assert!(!is_apple_music_app_id("MSEdge"));
    }

    #[test]
    fn startup_heartbeat_does_not_reset_first_second_back_to_zero() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Track begins at 0ms
        let p0 = resolve_timeline_position(&mut tracker, "track-a", true, 0, 200_000, Some(0), t0);
        assert_eq!(p0, 0);

        // 1000ms later, player emits Position=0 + LastUpdatedTime=NOW (winrt_delta=0)
        let p1 = resolve_timeline_position(
            &mut tracker,
            "track-a",
            true,
            0,
            200_000,
            Some(0),
            t0 + Duration::from_millis(1000),
        );
        assert_eq!(p1, 1000);
    }

    #[test]
    fn real_mid_song_restart_snaps_back_to_zero_immediately() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let p0 = resolve_timeline_position(
            &mut tracker,
            "track-a",
            true,
            90_000,
            200_000,
            Some(0),
            t0,
        );
        assert_eq!(p0, 90_000);

        let p1 = resolve_timeline_position(
            &mut tracker,
            "track-a",
            true,
            0,
            200_000,
            Some(0),
            t0 + Duration::from_millis(250),
        );
        assert_eq!(p1, 0);
    }

    #[test]
    fn mid_song_half_second_regression_is_strictly_monotonic() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let p0 = resolve_timeline_position(
            &mut tracker,
            "track-a",
            true,
            42_000,
            200_000,
            Some(0),
            t0,
        );
        assert_eq!(p0, 42_000);

        // 500ms later WinRT emits quantized raw_pos=42_000, delta=0 (regression of -500ms)
        let p1 = resolve_timeline_position(
            &mut tracker,
            "track-a",
            true,
            42_000,
            200_000,
            Some(0),
            t0 + Duration::from_millis(500),
        );
        assert!(p1 >= 42_500, "Must advance monotonically past {p0}, got {p1}");

        // Multiple consecutive stale polls hold safely without ever moving backwards
        for step in 2..=6 {
            let pn = resolve_timeline_position(
                &mut tracker,
                "track-a",
                true,
                42_000,
                200_000,
                Some(0),
                t0 + Duration::from_millis(step * 250),
            );
            assert!(pn >= p1, "Timeline moved backward at step {step}: {pn} < {p1}");
        }
    }
}
