use crate::models::{unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState};

/// Returns `true` if a Linux MPRIS player name belongs to Apple Music / Cider.
#[allow(dead_code)]
pub fn is_apple_music_linux_player(player_name: &str) -> bool {
    let lower = player_name.trim().to_ascii_lowercase();
    lower.contains("apple") || lower.contains("cider")
}

/// Parses `playerctl -a metadata --format '{{playerName}}|||{{status}}|||{{xesam:title}}|||{{xesam:artist}}|||{{xesam:album}}|||{{mpris:length}}|||{{position}}|||{{mpris:artUrl}}'` output for Apple Music / Cider.
#[allow(dead_code)]
pub fn parse_playerctl_output(raw: &str) -> Option<PlaybackState> {
    let mut best: Option<(bool, PlaybackState)> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split("|||").collect();
        if parts.len() < 8 {
            continue;
        }

        let player_raw = parts[0].trim();
        let status = parts[1].trim();
        if status.eq_ignore_ascii_case("Stopped") || !is_apple_music_linux_player(player_raw) {
            continue;
        }

        let title = parts[2].trim();
        let artist = parts[3].trim();
        if title.is_empty() {
            continue;
        }

        let is_playing = status.eq_ignore_ascii_case("Playing");
        let album = {
            let a = parts[4].trim();
            if a.is_empty() {
                None
            } else {
                Some(a.to_string())
            }
        };

        // MPRIS length & playerctl position are in microseconds.
        let duration_ms = parts[5]
            .trim()
            .parse::<u64>()
            .map(|us| us / 1_000)
            .unwrap_or(0);
        let mut position_ms = parts[6]
            .trim()
            .parse::<u64>()
            .map(|us| us / 1_000)
            .unwrap_or(0);
        if duration_ms > 0 {
            position_ms = position_ms.min(duration_ms);
        }

        let artwork_url = {
            let u = parts[7].trim();
            if u.starts_with("http://") || u.starts_with("https://") {
                Some(u.to_string())
            } else {
                None
            }
        };

        let track_id = format!(
            "apple-music:{}:{}",
            title.to_ascii_lowercase(),
            artist.to_ascii_lowercase()
        );

        let candidate = PlaybackState {
            source: PlaybackSource::AppleMusic,
            is_playing,
            playback_status: if is_playing {
                PlaybackPlayState::Playing
            } else {
                PlaybackPlayState::Paused
            },
            track_id,
            title: title.to_string(),
            artist: artist.to_string(),
            album,
            duration_ms,
            position_ms,
            sample_age_ms: 0,
            artwork_url,
            artwork_base64: None,
            timestamp_unix_ms: unix_timestamp_ms(),
            source_app: Some("Apple Music".to_string()),
            status_message: Some("Live via Apple Music (Linux MPRIS)".to_string()),
            sync_seq: 0,
            timeline_authoritative: false,
        };

        if is_playing {
            return Some(candidate);
        }
        if best.is_none() {
            best = Some((is_playing, candidate));
        }
    }

    best.map(|(_, st)| st)
}

/// Extracts a quoted value after a GVariant metadata key such as `'xesam:title': <'Midnight'>`.
#[allow(dead_code)]
pub fn extract_gvariant_string(haystack: &str, key: &str) -> Option<String> {
    let idx = haystack.find(key)?;
    let rest = &haystack[idx + key.len()..];
    let angle_start = rest.find('<')?;
    let inner = rest[angle_start + 1..].trim_start();
    // Handle array of strings like `['Artist Name']` or single `'Title'`
    let quote_idx = inner.find('\'')?;
    let after_quote = &inner[quote_idx + 1..];
    let mut out = String::new();
    let mut chars = after_quote.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else if c == '\'' {
            return Some(out.trim().to_string());
        } else {
            out.push(c);
        }
    }
    None
}

/// Extracts an integer value after a GVariant key such as `'mpris:length': <int64 198000000>` or `'Position': <int64 42000000>`.
#[allow(dead_code)]
pub fn extract_gvariant_int(haystack: &str, key: &str) -> Option<u64> {
    let idx = haystack.find(key)?;
    let rest = &haystack[idx + key.len()..];
    let angle_start = rest.find('<')?;
    let angle_end = rest[angle_start + 1..].find('>')?;
    let inside = &rest[angle_start + 1..angle_start + 1 + angle_end];
    inside
        .split_whitespace()
        .last()
        .and_then(|num| num.parse::<i64>().ok())
        .map(|v| v.max(0) as u64)
}

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use std::process::Command;

    pub async fn query_apple_music() -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(query_apple_music_sync)
            .await
            .map_err(|e| format!("Linux MPRIS task failed: {e}"))?
    }

    fn query_apple_music_sync() -> Result<Option<PlaybackState>, String> {
        // Fast path: `playerctl` handles all MPRIS2 players in one command.
        if let Ok(out) = Command::new("playerctl")
            .args([
                "-a",
                "metadata",
                "--format",
                "{{playerName}}|||{{status}}|||{{xesam:title}}|||{{xesam:artist}}|||{{xesam:album}}|||{{mpris:length}}|||{{position}}|||{{mpris:artUrl}}",
            ])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout);
                if let Some(pb) = parse_playerctl_output(&raw) {
                    return Ok(Some(pb));
                }
            }
        }

        query_via_gdbus()
    }

    fn query_via_gdbus() -> Result<Option<PlaybackState>, String> {
        let names_out = match Command::new("gdbus")
            .args([
                "call",
                "--session",
                "--dest",
                "org.freedesktop.DBus",
                "--object-path",
                "/org/freedesktop/DBus",
                "--method",
                "org.freedesktop.DBus.ListNames",
            ])
            .output()
        {
            Ok(o) if o.status.success() => o,
            _ => return Ok(None),
        };

        let names_raw = String::from_utf8_lossy(&names_out.stdout);
        let mut fallback: Option<PlaybackState> = None;

        for token in names_raw.split('\'') {
            if !token.starts_with("org.mpris.MediaPlayer2.") || !is_apple_music_linux_player(token)
            {
                continue;
            }

            let Ok(props_out) = Command::new("gdbus")
                .args([
                    "call",
                    "--session",
                    "--dest",
                    token,
                    "--object-path",
                    "/org/mpris/MediaPlayer2",
                    "--method",
                    "org.freedesktop.DBus.Properties.GetAll",
                    "org.mpris.MediaPlayer2.Player",
                ])
                .output()
            else {
                continue;
            };

            if !props_out.status.success() {
                continue;
            }

            let raw = String::from_utf8_lossy(&props_out.stdout);
            let status = extract_gvariant_string(&raw, "'PlaybackStatus'")
                .unwrap_or_else(|| "Stopped".to_string());
            if status.eq_ignore_ascii_case("Stopped") {
                continue;
            }
            let is_playing = status.eq_ignore_ascii_case("Playing");
            let title = extract_gvariant_string(&raw, "'xesam:title'").unwrap_or_default();
            let artist = extract_gvariant_string(&raw, "'xesam:artist'").unwrap_or_default();
            if title.is_empty() {
                continue;
            }

            let album = extract_gvariant_string(&raw, "'xesam:album'").filter(|s| !s.is_empty());
            let duration_ms = extract_gvariant_int(&raw, "'mpris:length'")
                .map(|us| us / 1_000)
                .unwrap_or(0);
            let mut position_ms = extract_gvariant_int(&raw, "'Position'")
                .map(|us| us / 1_000)
                .unwrap_or(0);
            if duration_ms > 0 {
                position_ms = position_ms.min(duration_ms);
            }
            let artwork_url = extract_gvariant_string(&raw, "'mpris:artUrl'")
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"));

            let track_id = format!(
                "apple-music:{}:{}",
                title.to_ascii_lowercase(),
                artist.to_ascii_lowercase()
            );

            let candidate = PlaybackState {
                source: PlaybackSource::AppleMusic,
                is_playing,
                playback_status: if is_playing {
                    PlaybackPlayState::Playing
                } else {
                    PlaybackPlayState::Paused
                },
                track_id,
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
                status_message: Some("Live via Apple Music (Linux MPRIS)".to_string()),
                sync_seq: 0,
                timeline_authoritative: false,
            };

            if is_playing {
                return Ok(Some(candidate));
            }
            if fallback.is_none() {
                fallback = Some(candidate);
            }
        }

        Ok(fallback)
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use crate::models::PlaybackState;

    #[allow(dead_code)]
    pub async fn query_apple_music() -> Result<Option<PlaybackState>, String> {
        Ok(None)
    }
}

/// Queries specifically for Apple Music / Cider MPRIS sessions on Linux.
#[allow(dead_code)]
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    imp::query_apple_music().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_cider_apple_music_on_linux() {
        let raw = "\
spotify|||Playing|||Other Track|||Other Artist|||Album|||180000000|||20000000|||
cider|||Playing|||Glass Cathedral|||Sable & Echo|||Nocturne|||212000000|||15000000|||https://is1-ssl.mzstatic.com/art.jpg
";
        let pb = parse_playerctl_output(raw).expect("should match apple music / cider");
        assert_eq!(pb.source, PlaybackSource::AppleMusic);
        assert_eq!(pb.source_app.as_deref(), Some("Apple Music"));
        assert_eq!(pb.title, "Glass Cathedral");
    }

    #[test]
    fn ignores_non_apple_players_on_linux() {
        let raw = "spotify|||Playing|||Midnight Telemetry|||Kaelen Vance|||Signal & Silence|||198000000|||42000000|||\n";
        assert!(parse_playerctl_output(raw).is_none());
    }

    #[test]
    fn extracts_gdbus_gvariant_fields() {
        let sample = "({'PlaybackStatus': <'Playing'>, 'Position': <int64 42000000>, 'Metadata': <{'mpris:length': <uint64 198000000>, 'xesam:title': <'Velvet Telemetry'>, 'xesam:artist': <['Soren Hale']>, 'mpris:artUrl': <'https://is1-ssl.mzstatic.com/xyz.jpg'>}>},)";
        assert_eq!(
            extract_gvariant_string(sample, "'PlaybackStatus'").as_deref(),
            Some("Playing")
        );
        assert_eq!(
            extract_gvariant_string(sample, "'xesam:title'").as_deref(),
            Some("Velvet Telemetry")
        );
        assert_eq!(
            extract_gvariant_string(sample, "'xesam:artist'").as_deref(),
            Some("Soren Hale")
        );
        assert_eq!(extract_gvariant_int(sample, "'mpris:length'"), Some(198_000_000));
        assert_eq!(extract_gvariant_int(sample, "'Position'"), Some(42_000_000));
    }
}
