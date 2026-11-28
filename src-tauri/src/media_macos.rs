use crate::models::{unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState};

/// Parses macOS AppleScript pipe-delimited output into a `PlaybackState`.
/// Expected format: `APP|||STATE|||TITLE|||ARTIST|||ALBUM|||DURATION_SEC|||POSITION_SEC|||ARTWORK_URL`
#[allow(dead_code)]
pub fn parse_macos_applescript_output(raw: &str) -> Option<PlaybackState> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "NONE" {
        return None;
    }

    let parts: Vec<&str> = trimmed.split("|||").collect();
    if parts.len() < 7 {
        return None;
    }

    let app_name = parts[0].trim();
    let state_str = parts[1].trim();
    if state_str.eq_ignore_ascii_case("stopped") {
        return None;
    }

    let is_playing = state_str.eq_ignore_ascii_case("playing");
    let title = parts[2].trim().to_string();
    let artist = parts[3].trim().to_string();
    if title.is_empty() && artist.is_empty() {
        return None;
    }

    let album = {
        let a = parts[4].trim();
        if a.is_empty() {
            None
        } else {
            Some(a.to_string())
        }
    };

    // Spotify desktop returns track duration in milliseconds; Music.app returns seconds.
    let raw_dur = parts[5].trim().parse::<f64>().unwrap_or(0.0).max(0.0);
    let is_spotify = app_name.eq_ignore_ascii_case("spotify");
    let duration_ms = if is_spotify && raw_dur > 10_000.0 {
        raw_dur as u64
    } else {
        (raw_dur * 1000.0) as u64
    };

    let raw_pos = parts[6].trim().parse::<f64>().unwrap_or(0.0).max(0.0);
    let mut position_ms = (raw_pos * 1000.0) as u64;
    if duration_ms > 0 {
        position_ms = position_ms.min(duration_ms);
    }

    let artwork_url = parts
        .get(7)
        .map(|s| s.trim())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .map(str::to_string);

    let (source, source_app, prefix, status_msg) = if is_spotify {
        (
            PlaybackSource::SystemMedia,
            Some("Spotify".to_string()),
            "spotify-mac",
            "Live via Spotify (macOS)".to_string(),
        )
    } else {
        (
            PlaybackSource::AppleMusic,
            Some("Apple Music".to_string()),
            "apple-music",
            "Live via Apple Music (macOS Music.app)".to_string(),
        )
    };

    Some(PlaybackState {
        source,
        is_playing,
        playback_status: if is_playing {
            PlaybackPlayState::Playing
        } else {
            PlaybackPlayState::Paused
        },
        track_id: format!(
            "{prefix}:{}:{}",
            title.to_ascii_lowercase(),
            artist.to_ascii_lowercase()
        ),
        title,
        artist,
        album,
        duration_ms,
        position_ms,
        sample_age_ms: 0,
        artwork_url,
        artwork_base64: None,
        timestamp_unix_ms: unix_timestamp_ms(),
        source_app,
        status_message: Some(status_msg),
        demo_track_index: None,
        demo_track_count: crate::demo::DEMO_TRACK_COUNT,
    })
}

#[cfg(target_os = "macos")]
mod imp {
    use super::parse_macos_applescript_output;
    use crate::models::PlaybackState;

    pub async fn query_media(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(move || query_media_sync(apple_music_only))
            .await
            .map_err(|e| format!("macOS media query failed: {e}"))?
    }

    fn query_media_sync(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        // Single osascript invocation checks running processes via System Events (never launches apps)
        // and prioritizes whichever of Music.app or Spotify.app is actively playing.
        let script = if apple_music_only {
            r#"
tell application "System Events"
    set musicRunning to (name of processes) contains "Music"
end tell
if musicRunning then
    tell application "Music"
        set st to player state as string
        if st is not "stopped" then
            return "Music|||" & st & "|||" & (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||" & ((duration of current track) as string) & "|||" & ((player position) as string) & "|||"
        end if
    end tell
end if
return "NONE"
"#
        } else {
            r#"
tell application "System Events"
    set procNames to name of processes
    set spotifyRunning to procNames contains "Spotify"
    set musicRunning to procNames contains "Music"
end tell

set pausedCandidate to "NONE"

if spotifyRunning then
    tell application "Spotify"
        set st to player state as string
        if st is not "stopped" then
            set artUrl to ""
            try
                set artUrl to artwork url of current track
            end try
            set payload to "Spotify|||" & st & "|||" & (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||" & ((duration of current track) as string) & "|||" & ((player position) as string) & "|||" & artUrl
            if st is "playing" then
                return payload
            end if
            set pausedCandidate to payload
        end if
    end tell
end if

if musicRunning then
    tell application "Music"
        set st to player state as string
        if st is not "stopped" then
            set payload to "Music|||" & st & "|||" & (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||" & ((duration of current track) as string) & "|||" & ((player position) as string) & "|||"
            if st is "playing" then
                return payload
            end if
            if pausedCandidate is "NONE" then
                set pausedCandidate to payload
            end if
        end if
    end tell
end if

return pausedCandidate
"#
        };

        let out = std::process::Command::new("osascript")
            .args(["-e", script])
            .output()
            .map_err(|e| format!("Failed to invoke osascript: {e}"))?;

        if !out.status.success() {
            return Ok(None);
        }

        let raw = String::from_utf8_lossy(&out.stdout);
        Ok(parse_macos_applescript_output(&raw))
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use crate::models::PlaybackState;

    pub async fn query_media(_apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        Ok(None)
    }
}

/// Queries active macOS media apps (`Spotify` and `Music.app`), prioritizing playing tracks.
#[allow(dead_code)]
pub async fn get_active_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media(false).await
}

/// Queries specifically for Apple Music (`Music.app`) on macOS.
#[allow(dead_code)]
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media(true).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_macos_spotify_and_music_outputs() {
        let spotify_raw = "Spotify|||playing|||Midnight Telemetry|||Kaelen Vance|||Signal & Silence|||198000|||42.5|||https://i.scdn.co/image/demo";
        let sp = parse_macos_applescript_output(spotify_raw).expect("spotify parsed");
        assert_eq!(sp.source, PlaybackSource::SystemMedia);
        assert!(sp.is_playing);
        assert_eq!(sp.duration_ms, 198_000);
        assert_eq!(sp.position_ms, 42_500);
        assert_eq!(sp.artwork_url.as_deref(), Some("https://i.scdn.co/image/demo"));

        let music_raw = "Music|||paused|||Glass Cathedral|||Sable & Echo|||Nocturne|||212.4|||15.0|||";
        let am = parse_macos_applescript_output(music_raw).expect("music parsed");
        assert_eq!(am.source, PlaybackSource::AppleMusic);
        assert!(!am.is_playing);
        assert_eq!(am.duration_ms, 212_400);
        assert_eq!(am.position_ms, 15_000);
    }
}
