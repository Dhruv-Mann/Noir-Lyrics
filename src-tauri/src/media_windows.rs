use crate::models::PlaybackState;

/// Returns `true` if a Windows GSMTC `SourceAppUserModelId` belongs to Apple Music.
pub fn is_apple_music_app_id(app_id: &str) -> bool {
    let lower = app_id.trim().to_ascii_lowercase();
    lower.contains("applemusic") || lower.contains("apple.music")
}

#[cfg(target_os = "windows")]
mod imp {
    use super::is_apple_music_app_id;
    use crate::models::{unix_timestamp_ms, PlaybackSource, PlaybackState, SharedStr};
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
    use std::sync::Mutex;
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

    const MAX_ARTWORK_CACHE_ENTRIES: usize = 24;
    const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
    const MAX_THUMBNAIL_BYTES: u64 = 1024 * 1024;

    pub async fn query_media(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(move || query_media_sync(apple_music_only))
            .await
            .map_err(|e| format!("Windows GSMTC task failed: {e}"))?
    }

    fn query_media_sync(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| format!("Failed to request Windows GSMTC session manager: {e}"))?
            .get()
            .map_err(|e| format!("Failed to await Windows GSMTC session manager: {e}"))?;

        let selected_session = if apple_music_only {
            find_apple_music_session(&manager)?
        } else {
            match manager.GetCurrentSession() {
                Ok(session) => Some(session),
                Err(_) => find_any_active_session(&manager)?,
            }
        };

        let Some(session) = selected_session else {
            return Ok(None);
        };

        read_session_state(&session)
    }

    fn find_apple_music_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Result<Option<GlobalSystemMediaTransportControlsSession>, String> {
        let Ok(sessions) = manager.GetSessions() else {
            return Ok(None);
        };
        let count = sessions.Size().unwrap_or(0);
        let mut fallback: Option<GlobalSystemMediaTransportControlsSession> = None;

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
            let is_playing = session
                .GetPlaybackInfo()
                .and_then(|p| p.PlaybackStatus())
                .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                .unwrap_or(false);
            if is_playing {
                return Ok(Some(session));
            }
            if fallback.is_none() {
                fallback = Some(session);
            }
        }

        Ok(fallback)
    }

    fn find_any_active_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Result<Option<GlobalSystemMediaTransportControlsSession>, String> {
        let Ok(sessions) = manager.GetSessions() else {
            return Ok(None);
        };
        let count = sessions.Size().unwrap_or(0);
        for i in 0..count {
            let Ok(session) = sessions.GetAt(i) else {
                continue;
            };
            let is_playing = session
                .GetPlaybackInfo()
                .and_then(|p| p.PlaybackStatus())
                .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                .unwrap_or(false);
            if is_playing {
                return Ok(Some(session));
            }
        }
        Ok(sessions.GetAt(0).ok())
    }

    fn read_session_state(
        session: &GlobalSystemMediaTransportControlsSession,
    ) -> Result<Option<PlaybackState>, String> {
        let playback_info = match session.GetPlaybackInfo() {
            Ok(info) => info,
            Err(_) => return Ok(None),
        };

        let status = playback_info
            .PlaybackStatus()
            .unwrap_or(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed);

        if matches!(
            status,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed
                | GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped
        ) {
            return Ok(None);
        }

        let is_playing = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;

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

        let app_id = session
            .SourceAppUserModelId()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();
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

        let (duration_ms, position_ms) = read_timeline(session, is_playing);

        let artwork_base64 = read_cached_or_fresh_thumbnail(
            &title,
            &artist,
            album.as_deref().unwrap_or(""),
            &props,
        );
        let track_id = format!(
            "{}:{}:{}",
            if is_apple_music { "apple-music" } else { "gsmtc" },
            title.to_ascii_lowercase(),
            artist.to_ascii_lowercase()
        );

        Ok(Some(PlaybackState {
            source,
            is_playing,
            track_id,
            title,
            artist,
            album,
            duration_ms,
            position_ms,
            artwork_url: None,
            artwork_base64,
            timestamp_unix_ms: unix_timestamp_ms(),
            source_app,
            status_message,
            demo_track_index: None,
            demo_track_count: crate::demo::DEMO_TRACK_COUNT,
        }))
    }

    fn read_timeline(session: &GlobalSystemMediaTransportControlsSession, is_playing: bool) -> (u64, u64) {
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

        let mut pos_ms = raw_pos_ms;

        if is_playing {
            if let Ok(last_updated) = timeline.LastUpdatedTime() {
                if last_updated.UniversalTime > 0 {
                    let now_100ns = (unix_timestamp_ms() as i64)
                        .saturating_mul(10_000)
                        .saturating_add(WINDOWS_TO_UNIX_EPOCH_100NS);
                    if now_100ns > last_updated.UniversalTime {
                        let delta_ms = ((now_100ns - last_updated.UniversalTime) / 10_000) as u64;
                        if delta_ms < 3_600_000 {
                            pos_ms = raw_pos_ms.saturating_add(delta_ms);
                        }
                    }
                }
            }
        }

        if end_ms > 0 {
            pos_ms = pos_ms.min(end_ms);
        }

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

    #[test]
    fn detects_apple_music_app_ids() {
        assert!(is_apple_music_app_id("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"));
        assert!(is_apple_music_app_id("AppleMusic.exe"));
        assert!(is_apple_music_app_id("com.apple.music"));
        assert!(!is_apple_music_app_id("Spotify.exe"));
        assert!(!is_apple_music_app_id("MSEdge"));
    }
}
