use crate::lrc;
use crate::models::{LyricLine, LyricWord, LyricsCandidate, LyricsResult, LyricsStatus};
use crate::storage::Storage;
use reqwest::Client;
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const NOIR_LYRICS_USER_AGENT: &str = "Noir-Lyrics/1.0.0 (https://github.com/Dhruv-Mann/Noir-Lyrics)";
const LRCLIB_GET_URL: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH_URL: &str = "https://lrclib.net/api/search";
const KARALYR_GET_URL: &str = "https://karalyr.com/api/get";
const LYRICSPLUS_MIRRORS: &[&str] = &[
    "https://lyricsplus.binimum.org/v2/lyrics/get",
    "https://lyricsplus.prjktla.workers.dev/v2/lyrics/get",
    "https://lyricsplus.atomix.one/v2/lyrics/get",
];
const NETEASE_SEARCH_URL: &str = "https://music.163.com/api/search/get";
const NETEASE_LYRIC_URL: &str = "https://music.163.com/api/song/lyric";

// ---------------------------------------------------------------------------
// Upstream Provider DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibRecord {
    id: Option<u64>,
    track_name: Option<String>,
    artist_name: Option<String>,
    album_name: Option<String>,
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LyricsPlusResponse {
    provider: Option<String>,
    instrumental: Option<bool>,
    lyrics: Option<Vec<LyricsPlusLine>>,
    lines: Option<Vec<LyricsPlusLine>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LyricsPlusLine {
    time: Option<u64>,
    start_time: Option<u64>,
    duration: Option<u64>,
    end_time: Option<u64>,
    text: Option<String>,
    syllabus: Option<Vec<LyricsPlusWord>>,
    words: Option<Vec<LyricsPlusWord>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LyricsPlusWord {
    time: Option<u64>,
    start_time: Option<u64>,
    duration: Option<u64>,
    end_time: Option<u64>,
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct NeteaseSearchResponse {
    result: Option<NeteaseSearchResult>,
}

#[derive(Debug, Deserialize)]
struct NeteaseSearchResult {
    songs: Option<Vec<NeteaseSong>>,
}

#[derive(Debug, Deserialize)]
struct NeteaseSong {
    id: u64,
    name: Option<String>,
    duration: Option<u64>,
    artists: Option<Vec<NeteaseArtist>>,
    album: Option<NeteaseAlbum>,
}

#[derive(Debug, Deserialize)]
struct NeteaseArtist {
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct NeteaseAlbum {
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct NeteaseLyricResponse {
    lrc: Option<NeteaseLyricBlock>,
    klyric: Option<NeteaseLyricBlock>,
}

#[derive(Debug, Deserialize)]
struct NeteaseLyricBlock {
    lyric: Option<String>,
}

// ---------------------------------------------------------------------------
// Public Entry Points
// ---------------------------------------------------------------------------

/// Fetches lyrics across SQLite cache -> LyricsPlus + Karalyr + Clean LRCLIB -> NetEase,
/// ranking Word-Synced > Line-Synced > Plain > Instrumental.
fn rounded_duration_secs(dur_ms: u64) -> u64 {
    ((dur_ms as f64) / 1000.0).round().max(1.0) as u64
}

fn evaluate_duration_confidence(
    res: &mut LyricsResult,
    declared_dur_ms: Option<u64>,
    track_dur_ms: Option<u64>,
) -> bool {
    res.matched_duration_ms = declared_dur_ms.or(res.matched_duration_ms);
    let Some(track_ms) = track_dur_ms.filter(|&d| d >= 30_000) else {
        res.low_confidence = false;
        return true;
    };
    let last_end_ms = res.synced_lines.last().map(|l| l.end_ms).unwrap_or(0);

    if let Some(decl) = res.matched_duration_ms.filter(|&d| d > 0) {
        let diff = decl as i64 - track_ms as i64;
        res.duration_diff_ms = Some(diff);
        let line_sane = res.synced_lines.len() < 4
            || (last_end_ms <= track_ms.saturating_add(8_000) && last_end_ms >= track_ms / 3);
        let strict_ok = diff.abs() <= 2_500 && line_sane;
        res.low_confidence = res.status == LyricsStatus::Synced && !strict_ok;
        return strict_ok;
    }

    if res.status == LyricsStatus::Synced && res.synced_lines.len() >= 4 {
        if last_end_ms > track_ms.saturating_add(5_000) {
            res.duration_diff_ms = Some(last_end_ms as i64 - track_ms as i64);
            res.low_confidence = true;
            return false;
        }
        if last_end_ms < track_ms / 3 {
            res.duration_diff_ms = Some(last_end_ms as i64 - track_ms as i64);
            res.low_confidence = true;
            return false;
        }
    }
    res.low_confidence = false;
    true
}

fn duration_matches_track(res: &LyricsResult, duration_ms: Option<u64>) -> bool {
    let Some(track_ms) = duration_ms.filter(|&d| d >= 30_000) else {
        return true;
    };
    if let Some(decl) = res.matched_duration_ms.filter(|&d| d > 0) {
        if decl.abs_diff(track_ms) > 12_000 {
            return false;
        }
    }
    if res.synced_lines.len() < 4 {
        return true;
    }
    let last_end_ms = res.synced_lines.last().map(|l| l.end_ms).unwrap_or(0);
    last_end_ms <= track_ms.saturating_add(12_000) && last_end_ms >= track_ms / 3
}

pub async fn fetch_lyrics(
    http: &Client,
    storage: &Storage,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_ms: Option<u64>,
    force_refresh: bool,
) -> LyricsResult {
    let raw_title = title.trim();
    let raw_artist = artist.trim();

    if raw_title.is_empty() {
        return not_found_result(raw_title, raw_artist, "No track title provided");
    }

    // 1. Check SQLite cache unless user requested fresh multi-provider lookup.
    let cache_key = build_cache_key(raw_title, raw_artist);
    if !force_refresh {
        if let Ok(Some(cached)) = storage.get_cached_lyrics(&cache_key) {
            if duration_matches_track(&cached, duration_ms) {
                return cached;
            }
            if crate::logging::sync_debug_enabled() {
                let msg = format!(
                    "Cached lyrics for '{}' failed duration check (track={:?}ms, end={}ms); re-fetching",
                    raw_title,
                    duration_ms,
                    cached.synced_lines.last().map(|l| l.end_ms).unwrap_or(0),
                );
                crate::logging::write_log_line("LYRICS", &msg);
                eprintln!("[NoirLyrics][LYRICS] {msg}");
            }
        }
    }

    let clean_t = clean_track_title(raw_title);
    let clean_a = clean_artist_name(raw_artist);
    let clean_alb = album.map(clean_album_name).filter(|s| !s.is_empty());

    // 3. Query fast word-synced & synced providers concurrently; only early-abort slower providers
    //    on an Apple Music native word-synced hit (`>= 110`) matching track duration.
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Option<LyricsResult>>(3);
    let had_http_response = Arc::new(AtomicBool::new(false));

    let h1 = {
        let http = http.clone();
        let t = clean_t.clone();
        let a = clean_a.clone();
        let alb = clean_alb.clone();
        let responded = Arc::clone(&had_http_response);
        let tx = tx.clone();
        tokio::spawn(async move {
            let res =
                query_lyricsplus(&http, &t, &a, alb.as_deref(), duration_ms, &responded).await;
            let _ = tx.send(res).await;
        })
    };
    let h2 = {
        let http = http.clone();
        let t = clean_t.clone();
        let a = clean_a.clone();
        let responded = Arc::clone(&had_http_response);
        let tx = tx.clone();
        tokio::spawn(async move {
            let res = query_karalyr(&http, &t, &a, duration_ms, &responded).await;
            let _ = tx.send(res).await;
        })
    };
    let h3 = {
        let http = http.clone();
        let rt = raw_title.to_string();
        let ra = raw_artist.to_string();
        let t = clean_t.clone();
        let a = clean_a.clone();
        let alb = clean_alb.clone();
        let responded = Arc::clone(&had_http_response);
        let tx = tx.clone();
        tokio::spawn(async move {
            let res =
                query_lrclib(&http, &rt, &ra, &t, &a, alb.as_deref(), duration_ms, &responded)
                    .await;
            let _ = tx.send(res).await;
        })
    };
    drop(tx);

    let mut best: Option<(i32, LyricsResult)> = None;
    while let Some(maybe_cand) = rx.recv().await {
        if let Some(mut cand) = maybe_cand {
            let declared = cand.matched_duration_ms;
            let exact_dur = evaluate_duration_confidence(&mut cand, declared, duration_ms);
            let base_score = quality_rank(&cand);
            let matches_dur = duration_matches_track(&cand, duration_ms);
            let rank = if exact_dur {
                base_score
            } else if matches_dur {
                base_score.saturating_sub(45)
            } else {
                base_score.saturating_sub(90)
            };
            if best.as_ref().is_none_or(|(b_score, _)| rank > *b_score) {
                best = Some((rank, cand));
            }
            if base_score >= 110 && exact_dur {
                h1.abort();
                h2.abort();
                h3.abort();
                break;
            }
        }
    }

    // Only skip NetEase fallback if we already have high-confidence synced lyrics.
    let has_strong_synced = best.as_ref().is_some_and(|(_, res)| {
        res.status == LyricsStatus::Synced && !res.synced_lines.is_empty() && !res.low_confidence
    });

    if !has_strong_synced {
        if let Some(mut netease_res) =
            query_netease(http, &clean_t, &clean_a, duration_ms, &had_http_response).await
        {
            let declared = netease_res.matched_duration_ms;
            let exact_dur = evaluate_duration_confidence(&mut netease_res, declared, duration_ms);
            let base_score = quality_rank(&netease_res);
            let score = if exact_dur {
                base_score
            } else if duration_matches_track(&netease_res, duration_ms) {
                base_score.saturating_sub(45)
            } else {
                base_score.saturating_sub(90)
            };
            if best.as_ref().is_none_or(|(b_score, _)| score > *b_score) {
                best = Some((score, netease_res));
            }
        }
    }

    if let Some((_, winner)) = best {
        if matches!(
            winner.status,
            LyricsStatus::Synced | LyricsStatus::Plain | LyricsStatus::Instrumental
        ) {
            let _ = storage.save_cached_lyrics(&cache_key, &winner);
        }
        return winner;
    }

    if !had_http_response.load(Ordering::Relaxed) {
        return LyricsResult {
            status: LyricsStatus::Error,
            source_name: "Network".to_string(),
            track_title: raw_title.to_string(),
            artist_name: raw_artist.to_string(),
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some(
                "Network offline or lyrics servers unreachable — retrying automatically..."
                    .to_string(),
            ),
            from_cache: false,
            matched_duration_ms: None,
            duration_diff_ms: None,
            low_confidence: false,
        };
    }

    not_found_result(
        raw_title,
        raw_artist,
        "No matching lyrics found across LyricsPlus, Karalyr, LRCLIB, or NetEase. Use Search Lyrics to match manually.",
    )
}

/// Searches LRCLIB + NetEase manually so users can re-match remixes, covers, or non-Latin titles.
pub async fn search_lyrics_candidates(
    http: &Client,
    query: &str,
    duration_ms: Option<u64>,
) -> Result<Vec<LyricsCandidate>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let (lrclib_hits, netease_hits) = tokio::join!(
        search_lrclib_candidates(http, trimmed, duration_ms),
        search_netease_candidates(http, trimmed, duration_ms, None),
    );

    let mut out = Vec::new();
    if let Ok(items) = lrclib_hits {
        out.extend(items);
    }
    if let Ok(items) = netease_hits {
        out.extend(items);
    }

    out.sort_by(|a, b| {
        let sa = (a.is_word_synced as i32) * 100 + (a.has_synced as i32) * 50;
        let sb = (b.is_word_synced as i32) * 100 + (b.has_synced as i32) * 50;
        sb.cmp(&sa)
    });
    out.truncate(12);
    Ok(out)
}

/// Resolves a manually selected `LyricsCandidate` and stores it in SQLite cache for the current track.
pub async fn apply_lyrics_candidate(
    http: &Client,
    storage: &Storage,
    track_title: &str,
    track_artist: &str,
    candidate: LyricsCandidate,
) -> Result<LyricsResult, String> {
    let mut synced_raw = candidate.raw_synced;
    let plain_raw = candidate.raw_plain;

    if synced_raw.is_none() && plain_raw.is_none() {
        if let Some(netease_id) = candidate.netease_id {
            if let Some(fetched) = fetch_netease_lyric_by_id(http, netease_id).await {
                synced_raw = Some(fetched);
            }
        }
    }

    let result = if let Some(raw_lrc) = synced_raw.filter(|s| !s.trim().is_empty()) {
        let lines = lrc::parse_lrc(&raw_lrc, candidate.duration_ms);
        if !lines.is_empty() {
            let plain_lines = plain_raw
                .map(|p| split_plain_lines(&p))
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| {
                    lines
                        .iter()
                        .map(|l| l.text.clone())
                        .filter(|t| !t.is_empty())
                        .collect()
                });
            let mut res = LyricsResult {
                status: LyricsStatus::Synced,
                source_name: candidate.source_name,
                track_title: candidate.track_title,
                artist_name: candidate.artist_name,
                synced_lines: lines,
                plain_lines,
                message: None,
                from_cache: false,
                matched_duration_ms: candidate.duration_ms,
                duration_diff_ms: None,
                low_confidence: false,
            };
            let _ = evaluate_duration_confidence(&mut res, candidate.duration_ms, None);
            res
        } else {
            build_plain_or_not_found(
                candidate.source_name,
                candidate.track_title,
                candidate.artist_name,
                plain_raw,
            )
        }
    } else {
        build_plain_or_not_found(
            candidate.source_name,
            candidate.track_title,
            candidate.artist_name,
            plain_raw,
        )
    };

    let cache_key = build_cache_key(track_title, track_artist);
    if matches!(
        result.status,
        LyricsStatus::Synced | LyricsStatus::Plain | LyricsStatus::Instrumental
    ) {
        let _ = storage.save_cached_lyrics(&cache_key, &result);
    }

    Ok(result)
}

fn build_plain_or_not_found(
    source_name: String,
    track_title: String,
    artist_name: String,
    plain_raw: Option<String>,
) -> LyricsResult {
    if let Some(plain) = plain_raw.filter(|s| !s.trim().is_empty()) {
        let plain_lines = split_plain_lines(&plain);
        if !plain_lines.is_empty() {
            return LyricsResult {
                status: LyricsStatus::Plain,
                source_name,
                track_title,
                artist_name,
                synced_lines: Vec::new(),
                plain_lines,
                message: Some("Synced lyrics unavailable; showing plain lyrics".to_string()),
                from_cache: false,
                matched_duration_ms: None,
                duration_diff_ms: None,
                low_confidence: false,
            };
        }
    }
    not_found_result(&track_title, &artist_name, "Selected candidate had no usable lyrics")
}

// ---------------------------------------------------------------------------
// Metadata Normalization (Crucial for Spotify / YouTube / Apple Music hits)
// ---------------------------------------------------------------------------

pub fn clean_track_title(raw: &str) -> String {
    let mut s = raw.trim().to_string();

    let strip_groups = |input: &mut String| loop {
        let trimmed_len = input.trim_end().len();
        input.truncate(trimmed_len);
        let new_len = strip_trailing_noise_group(input, '(', ')')
            .or_else(|| strip_trailing_noise_group(input, '[', ']'))
            .map(str::len);
        match new_len {
            Some(len) if len < input.len() => input.truncate(len),
            _ => break,
        }
    };

    // Pass 1: Strip trailing `(feat. ...)`, `[Official Video]`, etc.
    strip_groups(&mut s);

    // Strip trailing ` - Remastered ...`, ` - Radio Edit`, ` - Live ...`, etc.
    let lower = s.to_ascii_lowercase();
    for marker in [
        " - remaster",
        " - 20",
        " - 19",
        " - radio edit",
        " - single version",
        " - album version",
        " - deluxe",
        " - bonus track",
        " - live",
        " - acoustic",
        " - instrumental",
        " - sped up",
        " - slowed",
        " - official",
        " - lyric",
        " - audio",
        " - feat.",
        " - ft.",
    ] {
        if let Some(pos) = lower.find(marker) {
            s.truncate(pos);
            break;
        }
    }

    // Pass 2: Strip any `(feat. ...)` exposed after removing `- Remastered ...`.
    strip_groups(&mut s);

    let mut cleaned = String::with_capacity(s.len());
    for (idx, word) in s.split_whitespace().enumerate() {
        if idx > 0 {
            cleaned.push(' ');
        }
        cleaned.push_str(word);
    }
    if cleaned.is_empty() {
        raw.trim().to_string()
    } else {
        cleaned
    }
}

fn strip_trailing_noise_group(input: &str, open: char, close: char) -> Option<&str> {
    if !input.ends_with(close) {
        return None;
    }
    let open_idx = input.rfind(open)?;
    let inner = input[open_idx + open.len_utf8()..input.len() - close.len_utf8()]
        .trim()
        .to_ascii_lowercase();

    let noise_keywords = [
        "feat",
        "ft.",
        "with ",
        "remaster",
        "radio",
        "deluxe",
        "official",
        "video",
        "audio",
        "lyric",
        "explicit",
        "clean",
        "version",
        "edit",
        "live",
        "mono",
        "stereo",
        "bonus",
        "slowed",
        "sped up",
        "from \"",
        "from '",
    ];

    if noise_keywords.iter().any(|k| inner.contains(k)) {
        Some(input[..open_idx].trim_end())
    } else {
        None
    }
}

pub fn clean_artist_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for dash_sep in [" \u{2014} ", " \u{2013} ", " \u{2014}", " \u{2013}"] {
        if let Some(idx) = s.find(dash_sep) {
            let prefix = s[..idx].trim();
            if !prefix.is_empty() {
                s = prefix.to_string();
                break;
            }
        }
    }
    if let Some(stripped) = s.strip_suffix(" - Topic") {
        s = stripped.trim().to_string();
    }
    // Extract primary artist for cleaner API queries (`"The Weeknd, Daft Punk"` -> `"The Weeknd"`).
    for sep in [", ", " & ", " feat. ", " ft. ", " x ", " X ", "; "] {
        if let Some(idx) = s.find(sep) {
            let prefix = s[..idx].trim();
            if prefix.chars().count() >= 2 {
                return prefix.to_string();
            }
        }
    }
    s
}

pub fn clean_album_name(raw: &str) -> String {
    clean_track_title(raw)
}

pub fn quality_rank(res: &LyricsResult) -> i32 {
    match res.status {
        LyricsStatus::Synced => {
            if lrc::has_native_word_sync(&res.synced_lines) {
                if res.source_name.eq_ignore_ascii_case("LyricsPlus (apple)") {
                    110
                } else {
                    100
                }
            } else if res.source_name.starts_with("NetEase") {
                68
            } else {
                75
            }
        }
        LyricsStatus::Plain => 30,
        LyricsStatus::Instrumental => 20,
        LyricsStatus::NotFound | LyricsStatus::Error => 0,
    }
}

// ---------------------------------------------------------------------------
// Provider 1: LyricsPlus (Apple Music / Musixmatch / Spotify Word-Synced)
// ---------------------------------------------------------------------------

async fn query_lyricsplus(
    http: &Client,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_ms: Option<u64>,
    had_http_response: &Arc<AtomicBool>,
) -> Option<LyricsResult> {
    if title.is_empty() || artist.is_empty() {
        return None;
    }

    let mut params: Vec<(&str, String)> = vec![
        ("title", title.to_string()),
        ("artist", artist.to_string()),
        ("source", "apple,lyricsplus,musixmatch,spotify".to_string()),
    ];
    if let Some(alb) = album.filter(|s| !s.is_empty()) {
        params.push(("album", alb.to_string()));
    }
    if let Some(dur_ms) = duration_ms.filter(|&d| d > 0) {
        params.push(("duration", rounded_duration_secs(dur_ms).to_string()));
    }

    // Race all LyricsPlus mirrors concurrently so a single dead mirror never adds 5-10s of latency.
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Option<LyricsResult>>(LYRICSPLUS_MIRRORS.len());
    let shared_params = std::sync::Arc::new(params);
    let mut handles = Vec::with_capacity(LYRICSPLUS_MIRRORS.len());

    for mirror in LYRICSPLUS_MIRRORS {
        let http = http.clone();
        let params = std::sync::Arc::clone(&shared_params);
        let title = title.to_string();
        let artist = artist.to_string();
        let mirror_url = *mirror;
        let responded = Arc::clone(had_http_response);
        let tx = tx.clone();

        handles.push(tokio::spawn(async move {
            let result = async {
                let resp = http
                    .get(mirror_url)
                    .header("User-Agent", NOIR_LYRICS_USER_AGENT)
                    .timeout(Duration::from_millis(3500))
                    .query(params.as_ref())
                    .send()
                    .await
                    .ok()?;
                responded.store(true, Ordering::Relaxed);
                if !resp.status().is_success() {
                    return None;
                }
                let payload = resp.json::<LyricsPlusResponse>().await.ok()?;
                parse_lyricsplus_payload(payload, &title, &artist)
            }
            .await;
            let _ = tx.send(result).await;
        }));
    }
    drop(tx);

    while let Some(maybe_res) = rx.recv().await {
        if let Some(parsed) = maybe_res {
            for h in handles {
                h.abort();
            }
            return Some(parsed);
        }
    }

    None
}

fn parse_lyricsplus_payload(
    payload: LyricsPlusResponse,
    fallback_title: &str,
    fallback_artist: &str,
) -> Option<LyricsResult> {
    let provider_tag = payload
        .provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("apple");
    let source_name = format!("LyricsPlus ({provider_tag})");

    if payload.instrumental.unwrap_or(false) {
        return Some(LyricsResult {
            status: LyricsStatus::Instrumental,
            source_name,
            track_title: fallback_title.to_string(),
            artist_name: fallback_artist.to_string(),
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some("Instrumental track".to_string()),
            from_cache: false,
            matched_duration_ms: None,
            duration_diff_ms: None,
            low_confidence: false,
        });
    }

    let raw_lines = payload.lyrics.or(payload.lines)?;
    if raw_lines.is_empty() {
        return None;
    }

    let mut synced_lines: Vec<LyricLine> = Vec::with_capacity(raw_lines.len());

    for (idx, line) in raw_lines.iter().enumerate() {
        let start_ms = line.time.or(line.start_time)?;
        let next_start = raw_lines
            .get(idx + 1)
            .and_then(|next| next.time.or(next.start_time));
        let end_ms = line
            .end_time
            .or_else(|| line.duration.map(|d| start_ms.saturating_add(d)))
            .or(next_start)
            .unwrap_or_else(|| start_ms.saturating_add(3600))
            .max(start_ms);

        let sub_tokens = line.syllabus.as_deref().or(line.words.as_deref());
        let (line_text, words) = if let Some(tokens) = sub_tokens.filter(|t| !t.is_empty()) {
            merge_syllables_into_words(tokens, start_ms, end_ms)
        } else {
            let raw_text = line.text.as_deref().unwrap_or("").trim();
            if raw_text.is_empty() {
                (String::new(), Vec::new())
            } else {
                let normalized = raw_text.split_whitespace().collect::<Vec<_>>().join(" ");
                let w = lrc::synthesize_proportional_words(&normalized, start_ms, end_ms);
                (normalized, w)
            }
        };

        let final_text = if line_text.is_empty() {
            line.text
                .as_deref()
                .unwrap_or("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            line_text
        };

        if final_text.is_empty() && words.is_empty() {
            continue;
        }

        synced_lines.push(LyricLine {
            index: synced_lines.len(),
            time_ms: start_ms,
            end_ms,
            text: final_text,
            words,
        });
    }

    if synced_lines.is_empty() {
        return None;
    }

    let plain_lines: Vec<String> = synced_lines
        .iter()
        .map(|l| l.text.clone())
        .filter(|t| !t.is_empty())
        .collect();

    Some(LyricsResult {
        status: LyricsStatus::Synced,
        source_name,
        track_title: fallback_title.to_string(),
        artist_name: fallback_artist.to_string(),
        synced_lines,
        plain_lines,
        message: None,
        from_cache: false,
        matched_duration_ms: None,
        duration_diff_ms: None,
        low_confidence: false,
    })
}

/// Merges syllable fragments (`"beau"`, `"ti"`, `"ful "`) into whole readable `LyricWord`s
/// while preserving authentic vocal start and end millisecond timings.
fn merge_syllables_into_words(
    tokens: &[LyricsPlusWord],
    line_start_ms: u64,
    line_end_ms: u64,
) -> (String, Vec<LyricWord>) {
    let mut words: Vec<LyricWord> = Vec::new();
    let mut cur_text = String::new();
    let mut cur_start = line_start_ms;
    let mut cur_end = line_start_ms;
    let mut has_open = false;

    for (i, tok) in tokens.iter().enumerate() {
        let raw = tok.text.as_deref().unwrap_or("");
        if raw.is_empty() {
            continue;
        }
        let t_start = tok.time.or(tok.start_time).unwrap_or(cur_end);
        let t_end = tok
            .end_time
            .or_else(|| tok.duration.map(|d| t_start.saturating_add(d)))
            .or_else(|| tokens.get(i + 1).and_then(|n| n.time.or(n.start_time)))
            .unwrap_or(line_end_ms)
            .max(t_start);

        if !has_open {
            cur_start = t_start;
            cur_end = t_end;
            has_open = true;
        } else {
            cur_end = cur_end.max(t_end);
        }

        cur_text.push_str(raw);

        // Trailing whitespace marks a word boundary in TTML/LyricsPlus syllable streams.
        if raw.ends_with(char::is_whitespace) {
            let clean = cur_text.trim();
            if !clean.is_empty() {
                words.push(LyricWord {
                    time_ms: cur_start,
                    end_ms: cur_end,
                    text: format!("{clean} "),
                    is_estimated: false,
                });
            }
            cur_text.clear();
            has_open = false;
        }
    }

    if has_open {
        let clean = cur_text.trim();
        if !clean.is_empty() {
            words.push(LyricWord {
                time_ms: cur_start,
                end_ms: cur_end,
                text: clean.to_string(),
                is_estimated: false,
            });
        }
    }

    if let Some(last) = words.last_mut() {
        last.text = last.text.trim_end().to_string();
    }

    let line_text = words
        .iter()
        .map(|w| w.text.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    (line_text, words)
}

// ---------------------------------------------------------------------------
// Provider 2: Karalyr (Open Word-Synced Enhanced LRC API)
// ---------------------------------------------------------------------------

async fn query_karalyr(
    http: &Client,
    title: &str,
    artist: &str,
    duration_ms: Option<u64>,
    had_http_response: &Arc<AtomicBool>,
) -> Option<LyricsResult> {
    if title.is_empty() || artist.is_empty() {
        return None;
    }

    let mut params: Vec<(&str, String)> = vec![
        ("track_name", title.to_string()),
        ("artist_name", artist.to_string()),
    ];
    if let Some(dur_ms) = duration_ms.filter(|&d| d > 0) {
        params.push(("duration", rounded_duration_secs(dur_ms).to_string()));
    }

    let resp = http
        .get(KARALYR_GET_URL)
        .header("User-Agent", NOIR_LYRICS_USER_AGENT)
        .timeout(Duration::from_secs(5))
        .query(&params)
        .send()
        .await
        .ok()?;
    had_http_response.store(true, Ordering::Relaxed);

    if !resp.status().is_success() {
        return None;
    }

    let record = resp.json::<LrclibRecord>().await.ok()?;
    let res = map_lrclib_record(record, title, artist, duration_ms, "Karalyr");
    if res.status == LyricsStatus::Synced && !res.synced_lines.is_empty() {
        Some(res)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Provider 3: LRCLIB (Clean Metadata + /api/get + /api/search + ?q= Fallback)
// ---------------------------------------------------------------------------

async fn query_lrclib(
    http: &Client,
    raw_title: &str,
    raw_artist: &str,
    clean_title: &str,
    clean_artist: &str,
    clean_album: Option<&str>,
    duration_ms: Option<u64>,
    had_http_response: &Arc<AtomicBool>,
) -> Option<LyricsResult> {
    // Attempt 1: `/api/get` with cleaned metadata
    let mut get_params: Vec<(&str, String)> = vec![
        ("track_name", clean_title.to_string()),
        ("artist_name", clean_artist.to_string()),
    ];
    if let Some(alb) = clean_album.filter(|s| !s.is_empty()) {
        get_params.push(("album_name", alb.to_string()));
    }
    if let Some(dur_ms) = duration_ms.filter(|&d| d > 0) {
        get_params.push(("duration", rounded_duration_secs(dur_ms).to_string()));
    }

    let mut best: Option<LyricsResult> = None;

    if let Ok(resp) = http
        .get(LRCLIB_GET_URL)
        .header("User-Agent", NOIR_LYRICS_USER_AGENT)
        .timeout(Duration::from_millis(4500))
        .query(&get_params)
        .send()
        .await
    {
        had_http_response.store(true, Ordering::Relaxed);
        if resp.status().is_success() {
            if let Ok(record) = resp.json::<LrclibRecord>().await {
                let mapped = map_lrclib_record(record, raw_title, raw_artist, duration_ms, "LRCLIB");
                if mapped.status == LyricsStatus::Synced {
                    return Some(mapped);
                }
                if matches!(mapped.status, LyricsStatus::Plain | LyricsStatus::Instrumental) {
                    best = Some(mapped);
                }
            }
        }
    }

    // Attempt 2: `/api/search` with structured track_name + artist_name (cleaned)
    if !clean_title.is_empty() {
        let mut search_params: Vec<(&str, String)> = vec![("track_name", clean_title.to_string())];
        if !clean_artist.is_empty() {
            search_params.push(("artist_name", clean_artist.to_string()));
        }
        if let Some(hit) = run_lrclib_search(
            http,
            &search_params,
            raw_title,
            raw_artist,
            clean_title,
            clean_artist,
            duration_ms,
            had_http_response,
        )
        .await
        {
            if hit.status == LyricsStatus::Synced {
                return Some(hit);
            }
            if quality_rank(&hit) > best.as_ref().map_or(0, quality_rank) {
                best = Some(hit);
            }
        }
    }

    // Attempt 3: `/api/search?q=<title> <artist>` free-text fallback (only if artist adds signal)
    let free_query = format!("{clean_title} {clean_artist}").trim().to_string();
    if !free_query.is_empty() && !clean_artist.is_empty() {
        let q_params = vec![("q", free_query)];
        if let Some(hit) = run_lrclib_search(
            http,
            &q_params,
            raw_title,
            raw_artist,
            clean_title,
            clean_artist,
            duration_ms,
            had_http_response,
        )
        .await
        {
            if quality_rank(&hit) > best.as_ref().map_or(0, quality_rank) {
                best = Some(hit);
            }
        }
    }

    best
}

#[allow(clippy::too_many_arguments)]
async fn run_lrclib_search(
    http: &Client,
    params: &[(&str, String)],
    fallback_title: &str,
    fallback_artist: &str,
    clean_title: &str,
    clean_artist: &str,
    duration_ms: Option<u64>,
    had_http_response: &Arc<AtomicBool>,
) -> Option<LyricsResult> {
    let resp = http
        .get(LRCLIB_SEARCH_URL)
        .header("User-Agent", NOIR_LYRICS_USER_AGENT)
        .timeout(Duration::from_secs(6))
        .query(params)
        .send()
        .await
        .ok()?;
    had_http_response.store(true, Ordering::Relaxed);
    if !resp.status().is_success() {
        return None;
    }

    let mut records = resp.json::<Vec<LrclibRecord>>().await.ok()?;
    if records.is_empty() {
        return None;
    }

    let target_secs = duration_ms.map(|d| d as f64 / 1000.0);
    records.sort_by(|a, b| {
        score_lrclib_record(b, clean_title, clean_artist, target_secs)
            .cmp(&score_lrclib_record(a, clean_title, clean_artist, target_secs))
    });

    let mut fallback: Option<LyricsResult> = None;
    for rec in records {
        let decl_ms = rec
            .duration
            .filter(|&d| d > 0.0)
            .map(|d| (d * 1000.0).round() as u64);
        let mut mapped =
            map_lrclib_record(rec, fallback_title, fallback_artist, duration_ms, "LRCLIB");
        if evaluate_duration_confidence(&mut mapped, decl_ms, duration_ms) {
            return Some(mapped);
        }
        if fallback.is_none() {
            fallback = Some(mapped);
        }
    }
    fallback
}

fn has_native_enhanced_tags(synced_lrc: &str) -> bool {
    let bytes = synced_lrc.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let start = i + 1;
            let mut j = start;
            let mut has_colon = false;
            let mut has_digit = false;
            while j < bytes.len() && bytes[j] != b'>' && j - start < 16 {
                let b = bytes[j];
                if b.is_ascii_digit() {
                    has_digit = true;
                } else if b == b':' {
                    has_colon = true;
                } else if b != b'.' {
                    has_colon = false;
                    break;
                }
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'>' && has_digit && has_colon {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn score_lrclib_record(
    record: &LrclibRecord,
    clean_title: &str,
    clean_artist: &str,
    target_secs: Option<f64>,
) -> i64 {
    let mut score = 0i64;
    if let Some(synced) = record.synced_lyrics.as_deref().filter(|s| !s.trim().is_empty()) {
        score += 1000;
        if has_native_enhanced_tags(synced) {
            score += 250;
        }
    } else if record.plain_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        score += 300;
    } else if record.instrumental.unwrap_or(false) {
        score += 100;
    }

    let target_artist = clean_artist.trim().to_ascii_lowercase();
    if !target_artist.is_empty() {
        if let Some(rec_artist) = record.artist_name.as_deref() {
            let rec_lower = rec_artist.trim().to_ascii_lowercase();
            if !rec_lower.is_empty()
                && (rec_lower.contains(&target_artist) || target_artist.contains(&rec_lower))
            {
                score += 120;
            }
        }
    }

    let target_title = clean_title.trim().to_ascii_lowercase();
    if !target_title.is_empty() {
        if let Some(rec_title) = record.track_name.as_deref() {
            let rec_lower = rec_title.trim().to_ascii_lowercase();
            if rec_lower == target_title {
                score += 40;
            }
        }
    }

    if let (Some(target), Some(dur)) = (target_secs, record.duration) {
        let diff = (target - dur).abs();
        if diff <= 2.5 {
            score += 450 - (diff * 12.0) as i64;
        } else if diff <= 6.0 {
            score -= (diff * 20.0) as i64;
        } else {
            let penalty = 220.0 + (diff - 6.0) * 45.0;
            score -= penalty as i64;
        }
    }
    score
}

async fn search_lrclib_candidates(
    http: &Client,
    query: &str,
    duration_ms: Option<u64>,
) -> Result<Vec<LyricsCandidate>, String> {
    let resp = http
        .get(LRCLIB_SEARCH_URL)
        .header("User-Agent", NOIR_LYRICS_USER_AGENT)
        .timeout(Duration::from_secs(7))
        .query(&[("q", query)])
        .send()
        .await
        .map_err(|e| format!("LRCLIB search error: {e}"))?;

    if !resp.status().is_success() {
        return Ok(Vec::new());
    }

    let mut records = resp
        .json::<Vec<LrclibRecord>>()
        .await
        .unwrap_or_default();

    let target_secs = duration_ms.map(|d| d as f64 / 1000.0);
    records.sort_by(|a, b| {
        score_lrclib_record(b, query, "", target_secs)
            .cmp(&score_lrclib_record(a, query, "", target_secs))
    });

    Ok(records
        .into_iter()
        .take(8)
        .filter_map(|r| {
            let title = r.track_name?.trim().to_string();
            let artist = r.artist_name.unwrap_or_default().trim().to_string();
            let has_synced = r.synced_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty());
            let has_plain = r.plain_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty());
            if !has_synced && !has_plain {
                return None;
            }
            let is_word_synced = r
                .synced_lyrics
                .as_deref()
                .is_some_and(|s| s.contains('<') && s.contains('>'));
            let preview_src = r
                .plain_lyrics
                .as_deref()
                .or(r.synced_lyrics.as_deref())
                .unwrap_or("");
            let preview = preview_src
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .take(2)
                .collect::<Vec<_>>()
                .join(" · ");

            Some(LyricsCandidate {
                id: format!("lrclib:{}", r.id.unwrap_or(0)),
                source_name: "LRCLIB".to_string(),
                track_title: title,
                artist_name: artist,
                album_name: r.album_name,
                duration_ms: r.duration.filter(|&d| d > 0.0).map(|d| (d * 1000.0) as u64),
                has_synced,
                is_word_synced,
                preview,
                raw_synced: r.synced_lyrics,
                raw_plain: r.plain_lyrics,
                netease_id: None,
            })
        })
        .collect())
}

// ---------------------------------------------------------------------------
// Provider 4: NetEase Cloud Music Fallback
// ---------------------------------------------------------------------------

async fn query_netease(
    http: &Client,
    title: &str,
    artist: &str,
    duration_ms: Option<u64>,
    had_http_response: &Arc<AtomicBool>,
) -> Option<LyricsResult> {
    let query = format!("{title} {artist}").trim().to_string();
    if query.is_empty() {
        return None;
    }

    let candidates = search_netease_candidates(http, &query, duration_ms, Some(had_http_response))
        .await
        .ok()?;
    for cand in candidates.into_iter().take(2) {
        let Some(song_id) = cand.netease_id else {
            continue;
        };
        if let Some(raw_lrc) = fetch_netease_lyric_by_id(http, song_id).await {
            let lines = lrc::parse_lrc(&raw_lrc, duration_ms.or(cand.duration_ms));
            if !lines.is_empty() {
                let plain_lines: Vec<String> = lines
                    .iter()
                    .map(|l| l.text.clone())
                    .filter(|t| !t.is_empty())
                    .collect();
                return Some(LyricsResult {
                    status: LyricsStatus::Synced,
                    source_name: "NetEase".to_string(),
                    track_title: cand.track_title,
                    artist_name: cand.artist_name,
                    synced_lines: lines,
                    plain_lines,
                    message: None,
                    from_cache: false,
                    matched_duration_ms: cand.duration_ms,
                    duration_diff_ms: None,
                    low_confidence: false,
                });
            }
        }
    }
    None
}

async fn search_netease_candidates(
    http: &Client,
    query: &str,
    duration_ms: Option<u64>,
    had_http_response: Option<&Arc<AtomicBool>>,
) -> Result<Vec<LyricsCandidate>, String> {
    let resp = http
        .post(NETEASE_SEARCH_URL)
        .header("User-Agent", NOIR_LYRICS_USER_AGENT)
        .header("Referer", "https://music.163.com/")
        .form(&[("s", query), ("type", "1"), ("limit", "5"), ("offset", "0")])
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| format!("NetEase search error: {e}"))?;
    if let Some(flag) = had_http_response {
        flag.store(true, Ordering::Relaxed);
    }

    if !resp.status().is_success() {
        return Ok(Vec::new());
    }

    let body = resp.json::<NeteaseSearchResponse>().await.ok();
    let mut songs = body
        .and_then(|b| b.result)
        .and_then(|r| r.songs)
        .unwrap_or_default();

    if let Some(target_ms) = duration_ms.filter(|&d| d > 0) {
        songs.sort_by_key(|s| s.duration.unwrap_or(target_ms).abs_diff(target_ms));
    }

    Ok(songs
        .into_iter()
        .take(4)
        .map(|s| {
            let artist_name = s
                .artists
                .unwrap_or_default()
                .into_iter()
                .filter_map(|a| a.name)
                .collect::<Vec<_>>()
                .join(", ");
            LyricsCandidate {
                id: format!("netease:{}", s.id),
                source_name: "NetEase".to_string(),
                track_title: s.name.unwrap_or_default(),
                artist_name,
                album_name: s.album.and_then(|a| a.name),
                duration_ms: s.duration,
                has_synced: true,
                is_word_synced: false,
                preview: "NetEase catalog match (click to load synced lyrics)".to_string(),
                raw_synced: None,
                raw_plain: None,
                netease_id: Some(s.id),
            }
        })
        .collect())
}

async fn fetch_netease_lyric_by_id(http: &Client, song_id: u64) -> Option<String> {
    let resp = http
        .get(NETEASE_LYRIC_URL)
        .header("User-Agent", NOIR_LYRICS_USER_AGENT)
        .header("Referer", "https://music.163.com/")
        .query(&[
            ("id", song_id.to_string()),
            ("os", "pc".to_string()),
            ("lv", "-1".to_string()),
            ("kv", "-1".to_string()),
            ("tv", "-1".to_string()),
        ])
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let body = resp.json::<NeteaseLyricResponse>().await.ok()?;
    body.lrc
        .and_then(|b| b.lyric)
        .filter(|s| !s.trim().is_empty())
        .or_else(|| body.klyric.and_then(|b| b.lyric).filter(|s| !s.trim().is_empty()))
}

// ---------------------------------------------------------------------------
// Shared Mapping & Key Helpers
// ---------------------------------------------------------------------------

fn map_lrclib_record(
    record: LrclibRecord,
    fallback_title: &str,
    fallback_artist: &str,
    duration_ms: Option<u64>,
    source_name: &str,
) -> LyricsResult {
    let track_title = record
        .track_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_title.to_string());
    let artist_name = record
        .artist_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_artist.to_string());

    let record_decl_ms = record
        .duration
        .filter(|&d| d > 0.0)
        .map(|d| (d * 1000.0).round() as u64);
    let effective_dur = duration_ms.or(record_decl_ms);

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
            let tag = if lrc::has_native_word_sync(&synced_lines) && source_name == "Karalyr" {
                "Karalyr (Word-Synced)"
            } else {
                source_name
            };
            let mut res = LyricsResult {
                status: LyricsStatus::Synced,
                source_name: tag.to_string(),
                track_title,
                artist_name,
                synced_lines,
                plain_lines,
                message: None,
                from_cache: false,
                matched_duration_ms: record_decl_ms,
                duration_diff_ms: None,
                low_confidence: false,
            };
            let _ = evaluate_duration_confidence(&mut res, record_decl_ms, duration_ms);
            return res;
        }
    }

    if record.instrumental.unwrap_or(false) {
        return LyricsResult {
            status: LyricsStatus::Instrumental,
            source_name: source_name.to_string(),
            track_title,
            artist_name,
            synced_lines: Vec::new(),
            plain_lines: Vec::new(),
            message: Some("Instrumental track".to_string()),
            from_cache: false,
            matched_duration_ms: record_decl_ms,
            duration_diff_ms: None,
            low_confidence: false,
        };
    }

    if let Some(plain_raw) = record.plain_lyrics.filter(|s| !s.trim().is_empty()) {
        let plain_lines = split_plain_lines(&plain_raw);
        if !plain_lines.is_empty() {
            return LyricsResult {
                status: LyricsStatus::Plain,
                source_name: source_name.to_string(),
                track_title,
                artist_name,
                synced_lines: Vec::new(),
                plain_lines,
                message: Some("Synced lyrics unavailable; showing plain lyrics".to_string()),
                from_cache: false,
                matched_duration_ms: None,
                duration_diff_ms: None,
                low_confidence: false,
            };
        }
    }

    not_found_result(&track_title, &artist_name, "No lyrics found for this track")
}

fn not_found_result(title: &str, artist: &str, msg: &str) -> LyricsResult {
    LyricsResult {
        status: LyricsStatus::NotFound,
        source_name: "Multi-Source".to_string(),
        track_title: title.to_string(),
        artist_name: artist.to_string(),
        synced_lines: Vec::new(),
        plain_lines: Vec::new(),
        message: Some(msg.to_string()),
        from_cache: false,
        matched_duration_ms: None,
        duration_diff_ms: None,
        low_confidence: false,
    }
}

fn split_plain_lines(raw: &str) -> Vec<String> {
    raw.lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

fn build_cache_key(title: &str, artist: &str) -> String {
    let mut out = String::with_capacity(artist.len() + title.len() + 2);
    push_normalized_part(&mut out, artist);
    out.push_str("::");
    push_normalized_part(&mut out, title);
    out
}

fn push_normalized_part(out: &mut String, s: &str) {
    let mut first = true;
    for token in s.split_whitespace() {
        if !first {
            out.push(' ');
        }
        first = false;
        for ch in token.chars() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_spotify_and_youtube_metadata_noise() {
        assert_eq!(
            clean_track_title("Starboy (feat. Daft Punk) - Remastered 2023"),
            "Starboy"
        );
        assert_eq!(
            clean_track_title("Blinding Lights [Official Music Video] (Explicit)"),
            "Blinding Lights"
        );
        assert_eq!(clean_artist_name("The Weeknd, Daft Punk"), "The Weeknd");
        assert_eq!(clean_artist_name("Nora Solis - Topic"), "Nora Solis");
        assert_eq!(
            clean_artist_name("Rich Gang \u{2014} Take Kare (feat. Young Thug & Lil Wayne) - Single"),
            "Rich Gang"
        );
        assert_eq!(clean_artist_name("Frank Ocean \u{2013} Blonde"), "Frank Ocean");
    }

    #[test]
    fn merges_lyricsplus_syllables_into_whole_words() {
        let json = r#"{
            "provider": "apple",
            "type": "Word",
            "lyrics": [{
                "time": 1000,
                "duration": 1800,
                "text": "Beautiful night",
                "syllabus": [
                    { "time": 1000, "duration": 220, "text": "Beau" },
                    { "time": 1220, "duration": 200, "text": "ti" },
                    { "time": 1420, "duration": 380, "text": "ful " },
                    { "time": 1800, "duration": 700, "text": "night" }
                ]
            }]
        }"#;
        let payload: LyricsPlusResponse = serde_json::from_str(json).expect("valid json");
        let res = parse_lyricsplus_payload(payload, "Test", "Artist").expect("parsed");
        assert_eq!(res.status, LyricsStatus::Synced);
        assert_eq!(res.source_name, "LyricsPlus (apple)");
        assert_eq!(res.synced_lines.len(), 1);
        assert_eq!(res.synced_lines[0].text, "Beautiful night");
        assert_eq!(res.synced_lines[0].words.len(), 2);
        assert_eq!(res.synced_lines[0].words[0].text, "Beautiful ");
        assert_eq!(res.synced_lines[0].words[0].time_ms, 1000);
        assert_eq!(res.synced_lines[0].words[0].end_ms, 1800);
        assert!(!res.synced_lines[0].words[0].is_estimated);
        assert_eq!(res.synced_lines[0].words[1].text, "night");
        assert_eq!(quality_rank(&res), 110);

        let mut other_word = res.clone();
        other_word.source_name = "LyricsPlus (musixmatch)".to_string();
        assert_eq!(quality_rank(&other_word), 100);
    }

    #[test]
    fn score_lrclib_record_prefers_enhanced_word_sync_and_matching_artist_duration() {
        let word_synced = LrclibRecord {
            id: Some(1),
            track_name: Some("Starboy".to_string()),
            artist_name: Some("The Weeknd".to_string()),
            album_name: None,
            duration: Some(230.0),
            instrumental: Some(false),
            plain_lyrics: None,
            synced_lyrics: Some("[00:10.00] <00:10.00> I'm <00:10.50> tryna".to_string()),
        };
        let line_synced_match = LrclibRecord {
            id: Some(2),
            track_name: Some("Starboy".to_string()),
            artist_name: Some("The Weeknd".to_string()),
            album_name: None,
            duration: Some(230.0),
            instrumental: Some(false),
            plain_lyrics: None,
            synced_lyrics: Some("[00:10.00] I'm tryna".to_string()),
        };
        let cover_wrong_duration = LrclibRecord {
            id: Some(3),
            track_name: Some("Starboy (Acoustic Cover)".to_string()),
            artist_name: Some("Cover Band".to_string()),
            album_name: None,
            duration: Some(260.0),
            instrumental: Some(false),
            plain_lyrics: None,
            synced_lyrics: Some("[00:10.00] I'm tryna".to_string()),
        };

        let s_word = score_lrclib_record(&word_synced, "Starboy", "The Weeknd", Some(230.0));
        let s_line = score_lrclib_record(&line_synced_match, "Starboy", "The Weeknd", Some(230.0));
        let s_cover = score_lrclib_record(&cover_wrong_duration, "Starboy", "The Weeknd", Some(230.0));

        assert!(s_word > s_line, "Expected word-synced ({s_word}) > line-synced ({s_line})");
        assert!(s_line > s_cover, "Expected artist+duration match ({s_line}) > drifted cover ({s_cover})");
    }

    #[test]
    fn lrclib_strict_2s_duration_flags_mismatched_masters_low_confidence() {
        let close_rec = LrclibRecord {
            id: Some(10),
            track_name: Some("Nights".to_string()),
            artist_name: Some("Frank Ocean".to_string()),
            album_name: Some("Blonde".to_string()),
            duration: Some(307.0),
            instrumental: Some(false),
            plain_lyrics: None,
            synced_lyrics: Some("[00:10.00] Round your city".to_string()),
        };
        let radio_edit = LrclibRecord {
            id: Some(11),
            track_name: Some("Nights".to_string()),
            artist_name: Some("Frank Ocean".to_string()),
            album_name: Some("Blonde".to_string()),
            duration: Some(299.0),
            instrumental: Some(false),
            plain_lyrics: None,
            synced_lyrics: Some("[00:10.00] <00:10.00> Round <00:10.50> your".to_string()),
        };

        let s_close = score_lrclib_record(&close_rec, "Nights", "Frank Ocean", Some(307.2));
        let s_radio = score_lrclib_record(&radio_edit, "Nights", "Frank Ocean", Some(307.2));
        assert!(
            s_close > s_radio,
            "Exact ±2.5s master ({s_close}) must outrank wrong-master enhanced edit ({s_radio})"
        );

        let mapped_close = map_lrclib_record(close_rec, "Nights", "Frank Ocean", Some(307_200), "LRCLIB");
        assert!(!mapped_close.low_confidence);

        let mapped_radio = map_lrclib_record(radio_edit, "Nights", "Frank Ocean", Some(307_200), "LRCLIB");
        assert!(mapped_radio.low_confidence);
    }
}
