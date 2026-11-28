use crate::models::{unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState};

/// Returns `true` if a Linux MPRIS player name belongs to Apple Music / Cider.
#[allow(dead_code)]
pub fn is_apple_music_linux_player(player_name: &str) -> bool {
    let lower = player_name.trim().to_ascii_lowercase();
    lower.contains("apple") || lower.contains("cider")
}

/// Maps an MPRIS bus/player identifier into a friendly app display name.
#[allow(dead_code)]
pub fn friendly_linux_player_name(raw_name: &str) -> String {
    let clean = raw_name
        .trim()
        .trim_start_matches("org.mpris.MediaPlayer2.")
        .split('.')
        .next()
        .unwrap_or(raw_name)
        .trim();
    let lower = clean.to_ascii_lowercase();
    if lower.contains("spotify") {
        "Spotify".to_string()
    } else if lower.contains("cider") || lower.contains("apple") {
        "Apple Music".to_string()
    } else if lower.contains("vlc") {
        "VLC".to_string()
    } else if lower.contains("firefox") {
        "Firefox".to_string()
    } else if lower.contains("chromium") {
        "Chromium".to_string()
    } else if lower.contains("chrome") {
        "Google Chrome".to_string()
    } else if lower.contains("rhythmbox") {
        "Rhythmbox".to_string()
    } else if lower.contains("strawberry") {
        "Strawberry".to_string()
    } else if clean.is_empty() {
        "System Media".to_string()
    } else {
        let mut chars = clean.chars();
        match chars.next() {
            Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
            None => "System Media".to_string(),
        }
    }
}

#[allow(dead_code)]
fn player_priority(player_name: &str, is_playing: bool) -> (u8, u8) {
    let play_score = if is_playing { 2 } else { 1 };
    let lower = player_name.to_ascii_lowercase();
    let app_score = if lower.contains("spotify") || is_apple_music_linux_player(&lower) {
        3
    } else if lower.contains("rhythmbox")
        || lower.contains("strawberry")
        || lower.contains("amberol")
        || lower.contains("tidal")
        || lower.contains("vlc")
    {
        2
    } else {
        1
    };
    (play_score, app_score)
}

/// Parses `playerctl -a metadata --format '{{playerName}}|||{{status}}|||{{xesam:title}}|||{{xesam:artist}}|||{{xesam:album}}|||{{mpris:length}}|||{{position}}|||{{mpris:artUrl}}'` output.
#[allow(dead_code)]
pub fn parse_playerctl_output(raw: &str, apple_music_only: bool) -> Option<PlaybackState> {
    let mut best: Option<((u8, u8), PlaybackState)> = None;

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
        if status.eq_ignore_ascii_case("Stopped") {
            continue;
        }

        let is_apple = is_apple_music_linux_player(player_raw);
        if apple_music_only && !is_apple {
            continue;
        }

        let title = parts[2].trim();
        let artist = parts[3].trim();
        if title.is_empty() && artist.is_empty() {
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

        let friendly = friendly_linux_player_name(player_raw);
        let (source, status_message) = if is_apple {
            (
                PlaybackSource::AppleMusic,
                Some(format!("Live via {friendly} (Linux MPRIS)")),
            )
        } else {
            (
                PlaybackSource::SystemMedia,
                Some(format!("Live via {friendly} (Linux MPRIS)")),
            )
        };

        let track_id = format!(
            "{}:{}:{}",
            if is_apple { "apple-music" } else { "mpris" },
            title.to_ascii_lowercase(),
            artist.to_ascii_lowercase()
        );

        let candidate = PlaybackState {
            source,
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
            source_app: Some(friendly),
            status_message,
            demo_track_index: None,
            demo_track_count: crate::demo::DEMO_TRACK_COUNT,
        };

        let prio = player_priority(player_raw, is_playing);
        match &best {
            Some((best_prio, _)) if *best_prio >= prio => {}
            _ => best = Some((prio, candidate)),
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

    pub async fn query_media(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(move || query_media_sync(apple_music_only))
            .await
            .map_err(|e| format!("Linux MPRIS task failed: {e}"))?
    }

    fn query_media_sync(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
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
                if let Some(pb) = parse_playerctl_output(&raw, apple_music_only) {
                    return Ok(Some(pb));
                }
            }
        }

        // Fallback: `gdbus` (pre-installed on almost every GNOME/GTK Linux distro).
        query_via_gdbus(apple_music_only)
    }

    fn query_via_gdbus(apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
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
        let mut bus_names: Vec<String> = Vec::new();
        for token in names_raw.split('\'') {
            if token.starts_with("org.mpris.MediaPlayer2.") {
                bus_names.push(token.to_string());
            }
        }

        let mut best: Option<((u8, u8), PlaybackState)> = None;
        for bus in bus_names {
            let is_apple = is_apple_music_linux_player(&bus);
            if apple_music_only && !is_apple {
                continue;
            }

            let Ok(props_out) = Command::new("gdbus")
                .args([
                    "call",
                    "--session",
                    "--dest",
                    &bus,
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
            if title.is_empty() && artist.is_empty() {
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

            let friendly = friendly_linux_player_name(&bus);
            let (source, status_message) = if is_apple {
                (
                    PlaybackSource::AppleMusic,
                    Some(format!("Live via {friendly} (Linux MPRIS)")),
                )
            } else {
                (
                    PlaybackSource::SystemMedia,
                    Some(format!("Live via {friendly} (Linux MPRIS)")),
                )
            };

            let track_id = format!(
                "{}:{}:{}",
                if is_apple { "apple-music" } else { "mpris" },
                title.to_ascii_lowercase(),
                artist.to_ascii_lowercase()
            );

            let candidate = PlaybackState {
                source,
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
                source_app: Some(friendly),
                status_message,
                demo_track_index: None,
                demo_track_count: crate::demo::DEMO_TRACK_COUNT,
            };

            let prio = player_priority(&bus, is_playing);
            match &best {
                Some((best_prio, _)) if *best_prio >= prio => {}
                _ => best = Some((prio, candidate)),
            }
        }

        Ok(best.map(|(_, st)| st))
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use crate::models::PlaybackState;

    pub async fn query_media(_apple_music_only: bool) -> Result<Option<PlaybackState>, String> {
        Ok(None)
    }
}

/// Queries active MPRIS2 media players on Linux (`playerctl` with `gdbus` fallback).
#[allow(dead_code)]
pub async fn get_active_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media(false).await
}

/// Queries specifically for Apple Music / Cider MPRIS sessions on Linux.
#[allow(dead_code)]
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media(true).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_playerctl_prioritizing_playing_music_app() {
        let raw = "\
chromium|||Paused|||Random Video|||Creator||||||120000000|||5000000|||
spotify|||Playing|||Midnight Telemetry|||Kaelen Vance|||Signal & Silence|||198000000|||42000000|||https://i.scdn.co/image/abc
";
        let pb = parse_playerctl_output(raw, false).expect("should pick playing spotify");
        assert_eq!(pb.source, PlaybackSource::SystemMedia);
        assert!(pb.is_playing);
        assert_eq!(pb.title, "Midnight Telemetry");
        assert_eq!(pb.artist, "Kaelen Vance");
        assert_eq!(pb.duration_ms, 198_000);
        assert_eq!(pb.position_ms, 42_000);
        assert_eq!(pb.source_app.as_deref(), Some("Spotify"));
        assert_eq!(pb.artwork_url.as_deref(), Some("https://i.scdn.co/image/abc"));
    }

    #[test]
    fn detects_cider_apple_music_on_linux() {
        let raw = "cider|||Playing|||Glass Cathedral|||Sable & Echo|||Nocturne|||212000000|||15000000|||https://is1-ssl.mzstatic.com/art.jpg\n";
        let pb = parse_playerctl_output(raw, true).expect("should match apple music filter");
        assert_eq!(pb.source, PlaybackSource::AppleMusic);
        assert_eq!(pb.source_app.as_deref(), Some("Apple Music"));
    }

    #[test]
    fn extracts_gdbus_gvariant_fields() {
        let sample = "({'PlaybackStatus': <'Playing'>, 'Position': <int64 42000000>, 'Metadata': <{'mpris:length': <uint64 198000000>, 'xesam:title': <'Velvet Telemetry'>, 'xesam:artist': <['Soren Hale']>, 'mpris:artUrl': <'https://i.scdn.co/image/xyz'>}>},)";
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
