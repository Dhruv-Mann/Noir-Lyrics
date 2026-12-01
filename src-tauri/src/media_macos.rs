use crate::models::{unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState};

/// Parses macOS AppleScript pipe-delimited output from Apple Music (`Music.app`) into a `PlaybackState`.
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
    if !app_name.eq_ignore_ascii_case("music") && !app_name.eq_ignore_ascii_case("apple music") {
        return None;
    }
    let state_str = parts[1].trim();
    if state_str.eq_ignore_ascii_case("stopped") {
        return None;
    }

    let is_playing = state_str.eq_ignore_ascii_case("playing");
    let title = parts[2].trim().to_string();
    let artist = parts[3].trim().to_string();
    if title.is_empty() {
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

    let raw_dur = parts[5].trim().parse::<f64>().unwrap_or(0.0).max(0.0);
    let duration_ms = (raw_dur * 1000.0) as u64;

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

    Some(PlaybackState {
        source: PlaybackSource::AppleMusic,
        is_playing,
        playback_status: if is_playing {
            PlaybackPlayState::Playing
        } else {
            PlaybackPlayState::Paused
        },
        track_id: format!(
            "apple-music:{}:{}",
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
        source_app: Some("Apple Music".to_string()),
        status_message: Some("Live via Apple Music (macOS Music.app)".to_string()),
        sync_seq: 0,
        timeline_authoritative: false,
    })
}

#[cfg(target_os = "macos")]
mod imp {
    use super::parse_macos_applescript_output;
    use crate::models::PlaybackState;

    pub async fn query_apple_music() -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(query_apple_music_sync)
            .await
            .map_err(|e| format!("macOS media query failed: {e}"))?
    }

    fn query_apple_music_sync() -> Result<Option<PlaybackState>, String> {
        // Single osascript invocation checks running processes via System Events (never launches apps).
        let script = r#"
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
"#;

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

    #[allow(dead_code)]
    pub async fn query_apple_music() -> Result<Option<PlaybackState>, String> {
        Ok(None)
    }
}

/// Queries specifically for Apple Music (`Music.app`) on macOS.
#[allow(dead_code)]
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    imp::query_apple_music().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_macos_apple_music_output() {
        let spotify_raw = "Spotify|||playing|||Midnight Telemetry|||Kaelen Vance|||Signal & Silence|||198000|||42.5|||";
        assert!(parse_macos_applescript_output(spotify_raw).is_none());

        let music_raw = "Music|||paused|||Glass Cathedral|||Sable & Echo|||Nocturne|||212.4|||15.0|||";
        let am = parse_macos_applescript_output(music_raw).expect("music parsed");
        assert_eq!(am.source, PlaybackSource::AppleMusic);
        assert!(!am.is_playing);
        assert_eq!(am.duration_ms, 212_400);
        assert_eq!(am.position_ms, 15_000);
    }
}
