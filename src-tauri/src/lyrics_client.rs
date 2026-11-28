use crate::demo;
use crate::lrc;
use crate::models::{LyricsResult, LyricsStatus};
use crate::storage::Storage;
use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

const LRCLIB_USER_AGENT: &str = "VERSE/0.1.0 (https://github.com/verse-app/verse)";
const LRCLIB_GET_URL: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH_URL: &str = "https://lrclib.net/api/search";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibRecord {
    track_name: Option<String>,
    artist_name: Option<String>,
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

/// Fetches lyrics from Demo tracks -> SQLite cache -> LRCLIB `/api/get` -> LRCLIB `/api/search`.
pub async fn fetch_lyrics(
    http: &Client,
    storage: &Storage,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_ms: Option<u64>,
) -> LyricsResult {
    let clean_title = title.trim();
    let clean_artist = artist.trim();

    if clean_title.is_empty() {
        return LyricsResult {
            status: LyricsStatus::NotFound,
            source_name: "LRCLIB".to_string(),
            track_title: clean_title.to_string(),
            artist_name: clean_artist.to_string(),
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some("No track title provided".to_string()),
            from_cache: false,
        };
    }

    // 1. Offline Demo tracks resolve immediately.
    if let Some(demo_result) = demo::lookup_demo_lyrics(clean_title, clean_artist) {
        return demo_result;
    }

    // 2. Check SQLite cache.
    let cache_key = build_cache_key(clean_title, clean_artist);
    if let Ok(Some(cached)) = storage.get_cached_lyrics(&cache_key) {
        return cached;
    }

    // 3. Query LRCLIB `/api/get`, falling back to `/api/search` on 404.
    match query_lrclib(http, clean_title, clean_artist, album, duration_ms).await {
        Ok(Some(record)) => {
            let result = map_lrclib_record(record, clean_title, clean_artist, duration_ms);
            if matches!(
                result.status,
                LyricsStatus::Synced | LyricsStatus::Plain | LyricsStatus::Instrumental
            ) {
                let _ = storage.save_cached_lyrics(&cache_key, &result);
            }
            result
        }
        Ok(None) => LyricsResult {
            status: LyricsStatus::NotFound,
            source_name: "LRCLIB".to_string(),
            track_title: clean_title.to_string(),
            artist_name: clean_artist.to_string(),
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some("No lyrics found on LRCLIB for this track".to_string()),
            from_cache: false,
        },
        Err(err) => LyricsResult {
            status: LyricsStatus::Error,
            source_name: "LRCLIB".to_string(),
            track_title: clean_title.to_string(),
            artist_name: clean_artist.to_string(),
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some(err),
            from_cache: false,
        },
    }
}

async fn query_lrclib(
    http: &Client,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_ms: Option<u64>,
) -> Result<Option<LrclibRecord>, String> {
    let mut params: Vec<(&str, String)> = vec![
        ("track_name", title.to_string()),
        ("artist_name", artist.to_string()),
    ];
    if let Some(alb) = album.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("album_name", alb.to_string()));
    }
    if let Some(dur_ms) = duration_ms.filter(|&d| d > 0) {
        let secs = (dur_ms / 1000).max(1);
        params.push(("duration", secs.to_string()));
    }

    let get_resp = http
        .get(LRCLIB_GET_URL)
        .header("User-Agent", LRCLIB_USER_AGENT)
        .timeout(Duration::from_secs(10))
        .query(&params)
        .send()
        .await
        .map_err(|e| format!("Network error reaching LRCLIB: {e}"))?;

    if get_resp.status().is_success() {
        let record = get_resp
            .json::<LrclibRecord>()
            .await
            .map_err(|e| format!("Invalid JSON from LRCLIB /api/get: {e}"))?;
        return Ok(Some(record));
    }

    if get_resp.status().as_u16() != 404 {
        return Err(format!(
            "LRCLIB returned HTTP {}",
            get_resp.status().as_u16()
        ));
    }

    // Fallback to `/api/search` when `/api/get` returns 404.
    let mut search_params: Vec<(&str, String)> = vec![("track_name", title.to_string())];
    if !artist.is_empty() {
        search_params.push(("artist_name", artist.to_string()));
    }

    let search_resp = http
        .get(LRCLIB_SEARCH_URL)
        .header("User-Agent", LRCLIB_USER_AGENT)
        .timeout(Duration::from_secs(10))
        .query(&search_params)
        .send()
        .await
        .map_err(|e| format!("Network error searching LRCLIB: {e}"))?;

    if search_resp.status().as_u16() == 404 {
        return Ok(None);
    }

    if !search_resp.status().is_success() {
        return Err(format!(
            "LRCLIB search returned HTTP {}",
            search_resp.status().as_u16()
        ));
    }

    let mut records = search_resp
        .json::<Vec<LrclibRecord>>()
        .await
        .map_err(|e| format!("Invalid JSON from LRCLIB /api/search: {e}"))?;

    if records.is_empty() {
        return Ok(None);
    }

    let target_secs = duration_ms.map(|d| d as f64 / 1000.0);
    records.sort_by(|a, b| score_record(b, target_secs).cmp(&score_record(a, target_secs)));
    Ok(records.into_iter().next())
}

fn score_record(record: &LrclibRecord, target_secs: Option<f64>) -> i64 {
    let mut score = 0i64;
    if record
        .synced_lyrics
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        score += 1000;
    } else if record
        .plain_lyrics
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        score += 300;
    } else if record.instrumental.unwrap_or(false) {
        score += 100;
    }

    if let (Some(target), Some(dur)) = (target_secs, record.duration) {
        let diff = (target - dur).abs();
        score -= (diff * 5.0) as i64;
    }
    score
}

fn map_lrclib_record(
    record: LrclibRecord,
    fallback_title: &str,
    fallback_artist: &str,
    duration_ms: Option<u64>,
) -> LyricsResult {
    let track_title = record
        .track_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_title.to_string());
    let artist_name = record
        .artist_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_artist.to_string());

    let effective_dur = duration_ms.or_else(|| {
        record
            .duration
            .filter(|&d| d > 0.0)
            .map(|d| (d * 1000.0) as u64)
    });

    if let Some(synced_raw) = record.synced_lyrics.filter(|s| !s.trim().is_empty()) {
        let synced_lines = lrc::parse_lrc(&synced_raw, effective_dur);
        if !synced_lines.is_empty() {
            let plain_lines = record
                .plain_lyrics
                .map(|p| split_plain_lines(&p))
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| {
                    synced_lines
                        .iter()
                        .map(|l| l.text.clone())
                        .filter(|t| !t.is_empty())
                        .collect()
                });
            return LyricsResult {
                status: LyricsStatus::Synced,
                source_name: "LRCLIB".to_string(),
                track_title,
                artist_name,
                synced_lines,
                plain_lines,
                message: None,
                from_cache: false,
            };
        }
    }

    if record.instrumental.unwrap_or(false) {
        return LyricsResult {
            status: LyricsStatus::Instrumental,
            source_name: "LRCLIB".to_string(),
            track_title,
            artist_name,
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some("Instrumental track".to_string()),
            from_cache: false,
        };
    }

    if let Some(plain_raw) = record.plain_lyrics.filter(|s| !s.trim().is_empty()) {
        let plain_lines = split_plain_lines(&plain_raw);
        if !plain_lines.is_empty() {
            return LyricsResult {
                status: LyricsStatus::Plain,
                source_name: "LRCLIB".to_string(),
                track_title,
                artist_name,
                synced_lines: Vec::new(),
                plain_lines,
                message: Some("Synced lyrics unavailable; showing plain lyrics".to_string()),
                from_cache: false,
            };
        }
    }

    LyricsResult {
        status: LyricsStatus::NotFound,
        source_name: "LRCLIB".to_string(),
        track_title,
        artist_name,
        synced_lines: Vec::new(),
        plain_lines: Vec::new(),
        message: Some("No lyrics found for this track".to_string()),
        from_cache: false,
    }
}

fn split_plain_lines(raw: &str) -> Vec<String> {
    raw.lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

fn build_cache_key(title: &str, artist: &str) -> String {
    format!("{}::{}", normalize_key_part(artist), normalize_key_part(title))
}

fn normalize_key_part(s: &str) -> String {
    s.trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
