use crate::models::PlaybackState;

#[cfg(target_os = "macos")]
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    use crate::models::{unix_timestamp_ms, PlaybackSource};

    tokio::task::spawn_blocking(|| {
        // Check first if Music.app is running without launching it.
        let running_out = std::process::Command::new("osascript")
            .args([
                "-e",
                r#"tell application "System Events" to (name of processes) contains "Music""#,
            ])
            .output()
            .map_err(|e| format!("Failed to invoke osascript: {e}"))?;

        let is_running = String::from_utf8_lossy(&running_out.stdout)
            .trim()
            .eq_ignore_ascii_case("true");
        if !is_running {
            return Ok(None);
        }

        let script = r#"
tell application "Music"
    set st to player state as string
    if st is "stopped" then
        return "STOPPED"
    end if
    set tName to name of current track
    set tArtist to artist of current track
    set tAlbum to album of current track
    set tDur to duration of current track
    set tPos to player position
    return st & "|||" & tName & "|||" & tArtist & "|||" & tAlbum & "|||" & (tDur as string) & "|||" & (tPos as string)
end tell
"#;

        let out = std::process::Command::new("osascript")
            .args(["-e", script])
            .output()
            .map_err(|e| format!("Failed to query Music.app: {e}"))?;

        if !out.status.success() {
            return Ok(None);
        }

        let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if raw.is_empty() || raw == "STOPPED" {
            return Ok(None);
        }

        let parts: Vec<&str> = raw.split("|||").collect();
        if parts.len() < 6 {
            return Ok(None);
        }

        let is_playing = parts[0].trim().eq_ignore_ascii_case("playing");
        let title = parts[1].trim().to_string();
        let artist = parts[2].trim().to_string();
        let album = {
            let a = parts[3].trim();
            if a.is_empty() {
                None
            } else {
                Some(a.to_string())
            }
        };
        let duration_ms = parts[4]
            .trim()
            .parse::<f64>()
            .map(|s| (s.max(0.0) * 1000.0) as u64)
            .unwrap_or(0);
        let position_ms = parts[5]
            .trim()
            .parse::<f64>()
            .map(|s| (s.max(0.0) * 1000.0) as u64)
            .unwrap_or(0);

        if title.is_empty() && artist.is_empty() {
            return Ok(None);
        }

        Ok(Some(PlaybackState {
            source: PlaybackSource::AppleMusic,
            is_playing,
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
            artwork_url: None,
            artwork_base64: None,
            timestamp_unix_ms: unix_timestamp_ms(),
            source_app: Some("Apple Music".to_string()),
            status_message: Some("Live via Apple Music (macOS Music.app)".to_string()),
            demo_track_index: None,
            demo_track_count: crate::demo::DEMO_TRACK_COUNT,
        }))
    })
    .await
    .map_err(|e| format!("macOS Apple Music query failed: {e}"))?
}

#[cfg(not(target_os = "macos"))]
#[allow(dead_code)]
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    Ok(None)
}
