use crate::models::{
    unix_timestamp_ms, unix_timestamp_secs, PlaybackPlayState, PlaybackSource, PlaybackState,
    SpotifyStatus,
};
use crate::storage::{SpotifyTokens, Storage};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

pub const SPOTIFY_REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
const SPOTIFY_BIND_ADDR: &str = "127.0.0.1:43821";
const SPOTIFY_SCOPES: &str = "user-read-currently-playing user-read-playback-state";
const SPOTIFY_AUTH_URL: &str = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const SPOTIFY_CURRENTLY_PLAYING_URL: &str = "https://api.spotify.com/v1/me/player/currently-playing";

#[derive(Debug, Deserialize)]
struct SpotifyTokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: i64,
}

#[derive(Debug, Deserialize)]
struct SpotifyErrorResponse {
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CurrentlyPlayingResponse {
    is_playing: Option<bool>,
    progress_ms: Option<u64>,
    item: Option<SpotifyTrackItem>,
}

#[derive(Debug, Deserialize)]
struct SpotifyTrackItem {
    id: Option<String>,
    name: Option<String>,
    duration_ms: Option<u64>,
    #[serde(rename = "type")]
    item_type: Option<String>,
    artists: Option<Vec<SpotifyArtist>>,
    album: Option<SpotifyAlbum>,
}

#[derive(Debug, Deserialize)]
struct SpotifyArtist {
    name: String,
}

#[derive(Debug, Deserialize)]
struct SpotifyAlbum {
    name: Option<String>,
    images: Option<Vec<SpotifyImage>>,
}

#[derive(Debug, Deserialize)]
struct SpotifyImage {
    url: String,
    width: Option<u32>,
}

struct CachedSpotifyPoll {
    fetched_at: Instant,
    state: Option<PlaybackState>,
}

struct PendingSpotifyBackwardSeek {
    raw_server_ms: u64,
    first_seen: Instant,
    polls: u8,
}

struct SpotifyTimelineGuard {
    track_id: String,
    last_raw_ms: u64,
    last_pos_ms: u64,
    last_candidate_ms: u64,
    observed_at: Instant,
    was_playing: bool,
    regression_streak: u8,
    confirmed_behind_polls: u8,
    pending_backward: Option<PendingSpotifyBackwardSeek>,
}

/// Resolves Spotify API timeline and returns `(position_ms, timeline_authoritative)`.
fn resolve_spotify_timeline(
    tg: &mut Option<SpotifyTimelineGuard>,
    track_id: &str,
    is_playing: bool,
    raw_server_pos: u64,
    candidate_pos: u64,
    duration_ms: u64,
    now_instant: Instant,
) -> (u64, bool) {
    let mut streak = 0u8;
    let mut behind_polls = 0u8;
    let mut next_pending_backward: Option<PendingSpotifyBackwardSeek> = None;
    let mut authoritative = false;

    let guarded_pos = if !is_playing {
        authoritative = tg
            .as_ref()
            .is_none_or(|prev| prev.track_id != track_id || prev.was_playing);
        match tg.as_ref() {
            Some(prev) if prev.track_id == track_id && prev.last_pos_ms > 1500 && raw_server_pos < 500 => {
                prev.last_pos_ms
            }
            _ => candidate_pos,
        }
    } else {
        match tg.as_ref() {
            Some(prev) if prev.track_id == track_id && !prev.was_playing => {
                authoritative = true;
                if prev.last_pos_ms > 1500 && candidate_pos < 500 {
                    prev.last_pos_ms
                } else {
                    candidate_pos.max(prev.last_pos_ms)
                }
            }
            Some(prev) if prev.track_id == track_id && prev.was_playing => {
                let elapsed = now_instant.saturating_duration_since(prev.observed_at).as_millis() as u64;
                let expected = prev.last_pos_ms.saturating_add(elapsed);
                let is_backward_jump = raw_server_pos.saturating_add(2200) < prev.last_raw_ms;
                if is_backward_jump {
                    let (first_seen, polls) = match prev.pending_backward.as_ref() {
                        Some(pending) if pending.raw_server_ms.abs_diff(raw_server_pos) <= 1500 => {
                            (pending.first_seen, pending.polls.saturating_add(1))
                        }
                        _ => (now_instant, 1),
                    };
                    if polls >= 2 {
                        let catchup_ms = now_instant.saturating_duration_since(first_seen).as_millis() as u64;
                        let adjusted = candidate_pos.saturating_add(catchup_ms);
                        eprintln!(
                            "[VERSE][SYNC][spotify] Confirmed backward seek on '{track_id}': {expected}ms -> {adjusted}ms (+{catchup_ms}ms)"
                        );
                        authoritative = true;
                        adjusted
                    } else {
                        next_pending_backward = Some(PendingSpotifyBackwardSeek {
                            raw_server_ms: raw_server_pos,
                            first_seen,
                            polls,
                        });
                        expected.max(prev.last_pos_ms)
                    }
                } else if candidate_pos < expected {
                    let regression = expected.saturating_sub(candidate_pos);
                    streak = prev.regression_streak.saturating_add(1);

                    // If Spotify API reports monotonically advancing progress_ms behind expected (e.g. Wi-Fi buffer at start),
                    // or explicitly holds progress_ms=0 twice during track start buffering, re-align cleanly!
                    let server_advancing =
                        raw_server_pos > prev.last_raw_ms && candidate_pos > prev.last_candidate_ms.saturating_add(80);
                    let startup_buffer_hold =
                        prev.last_raw_ms == 0 && raw_server_pos == 0 && expected < 4000 && streak >= 2;
                    if server_advancing && regression >= 100 {
                        behind_polls = prev.confirmed_behind_polls.saturating_add(1);
                    }

                    if startup_buffer_hold || behind_polls >= 2 {
                        eprintln!(
                            "[VERSE][SYNC][spotify] Realigned to buffered player clock on '{track_id}': {expected}ms -> {candidate_pos}ms"
                        );
                        streak = 0;
                        behind_polls = 0;
                        authoritative = true;
                        candidate_pos
                    } else {
                        if regression >= 150 {
                            eprintln!(
                                "[VERSE][SYNC][spotify] Blocked backward regression on '{track_id}': -{regression}ms (expected={expected}ms, api={candidate_pos}ms, streak={streak})"
                            );
                        }
                        if streak >= 3 && expected > 4500 {
                            let rate_num = if regression > 1500 { 75 } else { 90 };
                            prev.last_pos_ms.saturating_add((elapsed * rate_num) / 100)
                        } else {
                            expected.max(prev.last_pos_ms)
                        }
                    }
                } else {
                    if candidate_pos > expected.saturating_add(300) {
                        authoritative = true;
                    }
                    candidate_pos
                }
            }
            _ => {
                authoritative = true;
                candidate_pos
            }
        }
    };

    let clamped = if duration_ms > 0 {
        guarded_pos.min(duration_ms)
    } else {
        guarded_pos
    };
    let stored_raw = if next_pending_backward.is_some() {
        tg.as_ref().map_or(raw_server_pos, |p| p.last_raw_ms)
    } else {
        raw_server_pos
    };

    *tg = Some(SpotifyTimelineGuard {
        track_id: track_id.to_string(),
        last_raw_ms: stored_raw,
        last_pos_ms: clamped,
        last_candidate_ms: candidate_pos,
        observed_at: now_instant,
        was_playing: is_playing,
        regression_streak: streak,
        confirmed_behind_polls: behind_polls,
        pending_backward: next_pending_backward,
    });
    (clamped, authoritative)
}

/// Manages Spotify PKCE OAuth authorization, token refresh, and playback polling.
pub struct SpotifyService {
    last_error: Mutex<Option<String>>,
    last_poll: Mutex<Option<CachedSpotifyPoll>>,
    timeline_guard: Mutex<Option<SpotifyTimelineGuard>>,
    cached_tokens: Mutex<Option<Option<SpotifyTokens>>>,
    active_auth_task: Mutex<Option<tokio::task::AbortHandle>>,
}

impl SpotifyService {
    pub fn new() -> Self {
        Self {
            last_error: Mutex::new(None),
            last_poll: Mutex::new(None),
            timeline_guard: Mutex::new(None),
            cached_tokens: Mutex::new(None),
            active_auth_task: Mutex::new(None),
        }
    }

    pub fn set_error(&self, err: Option<String>) {
        if let Ok(mut guard) = self.last_error.lock() {
            *guard = err;
        }
    }

    pub fn invalidate_poll_cache(&self) {
        if let Ok(mut guard) = self.last_poll.lock() {
            *guard = None;
        }
    }

    fn set_cached_tokens(&self, tokens: Option<SpotifyTokens>) {
        if let Ok(mut guard) = self.cached_tokens.lock() {
            *guard = Some(tokens);
        }
    }

    fn get_tokens(&self, storage: &Storage) -> Result<Option<SpotifyTokens>, String> {
        if let Ok(guard) = self.cached_tokens.lock() {
            if let Some(cached) = guard.as_ref() {
                return Ok(cached.clone());
            }
        }
        let loaded = storage.load_spotify_tokens()?;
        self.set_cached_tokens(loaded.clone());
        Ok(loaded)
    }

    /// Returns `true` if Spotify tokens exist in cache/SQLite without cloning token strings.
    pub fn has_tokens(&self, storage: &Storage) -> bool {
        if let Ok(guard) = self.cached_tokens.lock() {
            if let Some(cached) = guard.as_ref() {
                return cached.is_some();
            }
        }
        let loaded = storage.load_spotify_tokens().ok().flatten();
        let has = loaded.is_some();
        self.set_cached_tokens(loaded);
        has
    }

    /// Computes current `SpotifyStatus` using an already-loaded `client_id` (zero settings DB reads).
    pub fn status_for_client(&self, storage: &Storage, client_id: &str) -> SpotifyStatus {
        let configured = !client_id.trim().is_empty();
        let tokens = self.get_tokens(storage).ok().flatten();
        let last_error = self.last_error.lock().ok().and_then(|g| g.clone());

        SpotifyStatus {
            configured,
            connected: tokens.is_some(),
            expires_at_unix: tokens.map(|t| t.expires_at),
            last_error,
            redirect_uri: SPOTIFY_REDIRECT_URI.to_string(),
        }
    }

    /// Disconnects Spotify by clearing stored tokens, token cache, and poll cache.
    pub fn disconnect(&self, storage: &Storage, client_id: &str) -> Result<SpotifyStatus, String> {
        storage.clear_spotify_tokens()?;
        self.set_cached_tokens(None);
        self.set_error(None);
        self.invalidate_poll_cache();
        Ok(self.status_for_client(storage, client_id))
    }

    /// Starts the Spotify Authorization Code + PKCE flow on `127.0.0.1:43821` and opens the browser.
    pub async fn start_auth(
        self: &Arc<Self>,
        app: AppHandle,
        http: Client,
        storage: Arc<Storage>,
        client_id: String,
    ) -> Result<SpotifyStatus, String> {
        let trimmed_id = client_id.trim().to_string();
        if trimmed_id.is_empty() {
            return Err("Spotify Client ID is required to connect Spotify".to_string());
        }

        // Persist the Client ID in settings immediately.
        let mut settings = storage.load_settings()?;
        settings.spotify_client_id = trimmed_id.clone();
        storage.save_settings(&settings)?;

        // Abort any previous pending OAuth listener so 127.0.0.1:43821 is freed immediately.
        if let Ok(mut guard) = self.active_auth_task.lock() {
            if let Some(prev) = guard.take() {
                prev.abort();
            }
        }

        let listener = TcpListener::bind(SPOTIFY_BIND_ADDR).await.map_err(|e| {
            format!(
                "Could not bind OAuth callback port {SPOTIFY_BIND_ADDR}: {e}. Close any previous Spotify login window and try again."
            )
        })?;

        let verifier = generate_code_verifier();
        let challenge = compute_code_challenge(&verifier);
        let expected_state = generate_state();
        let auth_url = build_authorize_url(&trimmed_id, &challenge, &expected_state)?;

        self.set_error(None);

        let service = Arc::clone(self);
        let app_handle = app.clone();
        let storage_ref = Arc::clone(&storage);
        let client_id_for_task = trimmed_id.clone();
        let handle = tokio::spawn(async move {
            let outcome = tokio::time::timeout(
                Duration::from_secs(180),
                handle_oauth_callback(
                    listener,
                    &http,
                    &storage_ref,
                    &client_id_for_task,
                    &verifier,
                    &expected_state,
                ),
            )
            .await;

            match outcome {
                Ok(Ok(tokens)) => {
                    service.set_cached_tokens(Some(tokens));
                    service.set_error(None);
                    service.invalidate_poll_cache();
                }
                Ok(Err(err)) => {
                    service.set_error(Some(err));
                }
                Err(_) => {
                    service.set_error(Some(
                        "Spotify sign-in timed out after 3 minutes. Please try again.".to_string(),
                    ));
                }
            }

            if let Ok(mut guard) = service.active_auth_task.lock() {
                *guard = None;
            }
            let updated_status = service.status_for_client(&storage_ref, &client_id_for_task);
            let _ = app_handle.emit("spotify-status-changed", updated_status);
        });

        if let Ok(mut guard) = self.active_auth_task.lock() {
            *guard = Some(handle.abort_handle());
        }

        // Open browser using tauri-plugin-opener.
        app.opener()
            .open_url(&auth_url, None::<&str>)
            .map_err(|e| format!("Failed to open Spotify authorization URL in browser: {e}"))?;

        Ok(self.status_for_client(storage.as_ref(), &trimmed_id))
    }

    /// Polls Spotify `currently-playing` if connected, using a brief 900ms cache + local interpolation
    /// and cached `client_id` / tokens to avoid per-poll SQLite reads.
    pub async fn get_playback_with_client_id(
        &self,
        http: &Client,
        storage: &Storage,
        client_id: &str,
    ) -> Result<Option<PlaybackState>, String> {
        // Return fresh cached poll (< 700ms old) with local elapsed interpolation to stay well under rate limits.
        if let Ok(guard) = self.last_poll.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.fetched_at.elapsed() < Duration::from_millis(700) {
                    return Ok(cached.state.as_ref().map(|st| {
                        let mut interpolated = st.clone();
                        if interpolated.is_playing {
                            let elapsed = cached.fetched_at.elapsed().as_millis() as u64;
                            interpolated.position_ms = interpolated
                                .position_ms
                                .saturating_add(elapsed)
                                .min(interpolated.duration_ms.max(interpolated.position_ms));
                            interpolated.timestamp_unix_ms = unix_timestamp_ms();
                            interpolated.sample_age_ms = 0;
                        }
                        interpolated
                    }));
                }
            }
        }

        let client_id = client_id.trim();
        if client_id.is_empty() {
            return Ok(None);
        }

        let Some(mut tokens) = self.get_tokens(storage)? else {
            return Ok(None);
        };

        let now = unix_timestamp_secs();
        if now >= tokens.expires_at.saturating_sub(30) {
            tokens = match refresh_access_token(http, storage, client_id, &tokens.refresh_token).await {
                Ok(t) => {
                    self.set_cached_tokens(Some(t.clone()));
                    t
                }
                Err(e) => {
                    if let Ok(None) = storage.load_spotify_tokens() {
                        self.set_cached_tokens(None);
                    }
                    return Err(e);
                }
            };
        }

        let req_started = Instant::now();
        let mut resp = http
            .get(SPOTIFY_CURRENTLY_PLAYING_URL)
            .bearer_auth(&tokens.access_token)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| format!("Network error polling Spotify: {e}"))?;

        if resp.status().as_u16() == 401 {
            tokens = match refresh_access_token(http, storage, client_id, &tokens.refresh_token).await {
                Ok(t) => {
                    self.set_cached_tokens(Some(t.clone()));
                    t
                }
                Err(e) => {
                    if let Ok(None) = storage.load_spotify_tokens() {
                        self.set_cached_tokens(None);
                    }
                    return Err(e);
                }
            };
            resp = http
                .get(SPOTIFY_CURRENTLY_PLAYING_URL)
                .bearer_auth(&tokens.access_token)
                .timeout(Duration::from_secs(6))
                .send()
                .await
                .map_err(|e| format!("Network error polling Spotify after refresh: {e}"))?;
        }

        let status_code = resp.status().as_u16();
        let mut next_state = if status_code == 204 {
            self.set_error(None);
            None
        } else if resp.status().is_success() {
            let body: CurrentlyPlayingResponse = resp
                .json()
                .await
                .map_err(|e| format!("Invalid JSON from Spotify currently-playing: {e}"))?;
            self.set_error(None);
            map_spotify_response(body)
        } else {
            let err_text = resp.text().await.unwrap_or_default();
            let msg = format!("Spotify API returned HTTP {status_code}: {err_text}");
            self.set_error(Some(msg.clone()));
            return Err(msg);
        };

        // Compensate for half of Spotify API HTTP round-trip latency and guard against backward API jitter.
        let now_instant = Instant::now();
        let rtt_half_ms = (req_started.elapsed().as_millis() as u64) / 2;
        if let Some(ref mut pb) = next_state {
            let raw_server_pos = pb.position_ms;
            if pb.is_playing && rtt_half_ms > 0 {
                pb.position_ms = pb
                    .position_ms
                    .saturating_add(rtt_half_ms)
                    .min(pb.duration_ms.max(pb.position_ms));
            }
            if let Ok(mut tg) = self.timeline_guard.lock() {
                let (pos, auth) = resolve_spotify_timeline(
                    &mut tg,
                    &pb.track_id,
                    pb.is_playing,
                    raw_server_pos,
                    pb.position_ms,
                    pb.duration_ms,
                    now_instant,
                );
                pb.position_ms = pos;
                pb.timeline_authoritative = auth;
            }
            pb.sample_age_ms = 0;
        } else if let Ok(mut tg) = self.timeline_guard.lock() {
            *tg = None;
        }

        if let Ok(mut guard) = self.last_poll.lock() {
            *guard = Some(CachedSpotifyPoll {
                fetched_at: now_instant,
                state: next_state.clone(),
            });
        }

        Ok(next_state)
    }
}

fn map_spotify_response(resp: CurrentlyPlayingResponse) -> Option<PlaybackState> {
    let item = resp.item?;
    if item.item_type.as_deref().unwrap_or("track") != "track" {
        return None;
    }

    let title = item.name?.trim().to_string();
    if title.is_empty() {
        return None;
    }

    let artist = item
        .artists
        .unwrap_or_default()
        .into_iter()
        .map(|a| a.name.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ");

    let (album, artwork_url) = match item.album {
        Some(alb) => {
            let album_name = alb.name.filter(|s| !s.trim().is_empty());
            let art = alb
                .images
                .unwrap_or_default()
                .into_iter()
                .max_by_key(|img| img.width.unwrap_or(0))
                .map(|img| img.url);
            (album_name, art)
        }
        None => (None, None),
    };

    let duration_ms = item.duration_ms.unwrap_or(0);
    let raw_pos = resp.progress_ms.unwrap_or(0);
    let position_ms = if duration_ms > 0 {
        raw_pos.min(duration_ms)
    } else {
        raw_pos
    };
    let is_playing = resp.is_playing.unwrap_or(false);
    let track_id = item
        .id
        .map(|id| format!("spotify:{id}"))
        .unwrap_or_else(|| format!("spotify:{}:{}", title.to_ascii_lowercase(), artist.to_ascii_lowercase()));

    Some(PlaybackState {
        source: PlaybackSource::Spotify,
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
        source_app: Some("Spotify".to_string()),
        status_message: Some("Live via Spotify Connect".to_string()),
        sync_seq: 0,
        timeline_authoritative: false,
    })
}

async fn handle_oauth_callback(
    listener: TcpListener,
    http: &Client,
    storage: &Storage,
    client_id: &str,
    verifier: &str,
    expected_state: &str,
) -> Result<SpotifyTokens, String> {
    loop {
        let (mut socket, _) = listener
            .accept()
            .await
            .map_err(|e| format!("OAuth callback accept failed: {e}"))?;

        let mut buf = [0u8; 4096];
        let n = socket
            .read(&mut buf)
            .await
            .map_err(|e| format!("Failed to read OAuth callback request: {e}"))?;
        if n == 0 {
            continue;
        }

        let req_str = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_str.lines().next().unwrap_or("");
        let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("/");

        if path_and_query.starts_with("/favicon.ico") {
            let _ = socket
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            continue;
        }

        let full_url = Url::parse(&format!("http://127.0.0.1:43821{path_and_query}"))
            .map_err(|e| format!("Invalid callback URL: {e}"))?;

        if full_url.path() != "/callback" {
            let _ = socket
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            continue;
        }

        let mut code: Option<String> = None;
        let mut state: Option<String> = None;
        let mut oauth_error: Option<String> = None;

        for (k, v) in full_url.query_pairs() {
            match k.as_ref() {
                "code" => code = Some(v.into_owned()),
                "state" => state = Some(v.into_owned()),
                "error" => oauth_error = Some(v.into_owned()),
                _ => {}
            }
        }

        if let Some(err) = oauth_error {
            let html = callback_html(
                "Spotify Authorization Cancelled",
                &format!("Spotify returned: {err}. You can close this tab and return to VERSE."),
                false,
            );
            let _ = write_html_response(&mut socket, 400, &html).await;
            return Err(format!("Spotify authorization declined: {err}"));
        }

        if state.as_deref() != Some(expected_state) {
            let html = callback_html(
                "Invalid OAuth State",
                "Security state verification failed. Please start Spotify connection again from VERSE.",
                false,
            );
            let _ = write_html_response(&mut socket, 400, &html).await;
            return Err("Spotify OAuth state mismatch".to_string());
        }

        let Some(auth_code) = code.filter(|s| !s.is_empty()) else {
            let html = callback_html(
                "Missing Authorization Code",
                "No authorization code was received. Please try connecting again.",
                false,
            );
            let _ = write_html_response(&mut socket, 400, &html).await;
            return Err("Spotify OAuth callback missing authorization code".to_string());
        };

        let exchange_res =
            exchange_authorization_code(http, storage, client_id, &auth_code, verifier).await;

        match exchange_res {
            Ok(tokens) => {
                let html = callback_html(
                    "Spotify Connected to VERSE",
                    "Authorization complete. You may close this browser tab and return to VERSE.",
                    true,
                );
                let _ = write_html_response(&mut socket, 200, &html).await;
                return Ok(tokens);
            }
            Err(err) => {
                let html = callback_html(
                    "Spotify Token Exchange Failed",
                    "Could not complete Spotify token exchange. Check your Client ID and redirect URI in VERSE.",
                    false,
                );
                let _ = write_html_response(&mut socket, 500, &html).await;
                return Err(err);
            }
        }
    }
}

async fn exchange_authorization_code(
    http: &Client,
    storage: &Storage,
    client_id: &str,
    code: &str,
    verifier: &str,
) -> Result<SpotifyTokens, String> {
    let params = [
        ("client_id", client_id),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", SPOTIFY_REDIRECT_URI),
        ("code_verifier", verifier),
    ];

    let resp = http
        .post(SPOTIFY_TOKEN_URL)
        .form(&params)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Network error exchanging Spotify authorization code: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let err_body = resp.text().await.unwrap_or_default();
        if let Ok(parsed) = serde_json::from_str::<SpotifyErrorResponse>(&err_body) {
            let desc = parsed
                .error_description
                .or(parsed.error)
                .unwrap_or(err_body);
            return Err(format!("Spotify token exchange failed ({status}): {desc}"));
        }
        return Err(format!("Spotify token exchange failed ({status}): {err_body}"));
    }

    let token_resp: SpotifyTokenResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Spotify token JSON: {e}"))?;

    let refresh_token = token_resp
        .refresh_token
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Spotify token response did not include a refresh_token".to_string())?;

    let tokens = SpotifyTokens {
        access_token: token_resp.access_token,
        refresh_token,
        expires_at: unix_timestamp_secs().saturating_add(token_resp.expires_in),
    };

    storage.save_spotify_tokens(&tokens)?;
    Ok(tokens)
}

async fn refresh_access_token(
    http: &Client,
    storage: &Storage,
    client_id: &str,
    existing_refresh_token: &str,
) -> Result<SpotifyTokens, String> {
    let params = [
        ("client_id", client_id),
        ("grant_type", "refresh_token"),
        ("refresh_token", existing_refresh_token),
    ];

    let resp = http
        .post(SPOTIFY_TOKEN_URL)
        .form(&params)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Network error refreshing Spotify token: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let err_body = resp.text().await.unwrap_or_default();
        if status == 400 || status == 401 {
            let _ = storage.clear_spotify_tokens();
        }
        return Err(format!("Spotify token refresh failed ({status}): {err_body}"));
    }

    let token_resp: SpotifyTokenResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Spotify refresh token JSON: {e}"))?;

    let tokens = SpotifyTokens {
        access_token: token_resp.access_token,
        refresh_token: token_resp
            .refresh_token
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| existing_refresh_token.to_string()),
        expires_at: unix_timestamp_secs().saturating_add(token_resp.expires_in),
    };

    storage.save_spotify_tokens(&tokens)?;
    Ok(tokens)
}

fn generate_code_verifier() -> String {
    let mut bytes = [0u8; 48];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn compute_code_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn generate_state() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn build_authorize_url(
    client_id: &str,
    code_challenge: &str,
    state: &str,
) -> Result<String, String> {
    let url = Url::parse_with_params(
        SPOTIFY_AUTH_URL,
        [
            ("client_id", client_id),
            ("response_type", "code"),
            ("redirect_uri", SPOTIFY_REDIRECT_URI),
            ("code_challenge_method", "S256"),
            ("code_challenge", code_challenge),
            ("state", state),
            ("scope", SPOTIFY_SCOPES),
        ],
    )
    .map_err(|e| format!("Failed to construct Spotify authorization URL: {e}"))?;

    Ok(url.to_string())
}

async fn write_html_response(
    socket: &mut tokio::net::TcpStream,
    status_code: u16,
    body: &str,
) -> std::io::Result<()> {
    let reason = match status_code {
        200 => "OK",
        400 => "Bad Request",
        _ => "Internal Server Error",
    };
    let resp = format!(
        "HTTP/1.1 {status_code} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(resp.as_bytes()).await?;
    socket.flush().await
}

fn callback_html(heading: &str, message: &str, auto_close: bool) -> String {
    let script = if auto_close {
        "<script>setTimeout(() => window.close(), 1200);</script>"
    } else {
        ""
    };
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>{heading} — VERSE</title>
<style>
  body {{
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: radial-gradient(circle at 30% 20%, #172554, #06070a 70%);
    color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }}
  .card {{
    max-width: 440px; padding: 32px; border-radius: 18px;
    background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.22);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55); text-align: center;
  }}
  h1 {{ font-size: 20px; margin: 0 0 12px; letter-spacing: 0.02em; }}
  p {{ font-size: 14px; line-height: 1.6; color: #cbd5e1; margin: 0; }}
</style>
</head>
<body>
  <div class="card">
    <h1>{heading}</h1>
    <p>{message}</p>
  </div>
  {script}
</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_matches_rfc7636_test_vector() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected_challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(compute_code_challenge(verifier), expected_challenge);
    }

    #[test]
    fn authorize_url_contains_pkce_params_without_secret() {
        let url = build_authorize_url("my-client-id", "challenge123", "state456").unwrap();
        assert!(url.contains("client_id=my-client-id"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("code_challenge=challenge123"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A43821%2Fcallback"));
        assert!(!url.contains("client_secret"));
    }

    #[test]
    fn startup_wifi_buffer_hold_and_advancing_realign_prevents_ahead_lyrics() {
        let t0 = Instant::now();
        let mut guard: Option<SpotifyTimelineGuard> = None;

        // Track starts at 0ms while Wi-Fi buffers
        let (p0, _) = resolve_spotify_timeline(&mut guard, "sp:1", true, 0, 0, 200_000, t0);
        assert_eq!(p0, 0);

        // +800ms later: Spotify still reports progress_ms=0 (hold cleanly)
        let (p1, _) = resolve_spotify_timeline(
            &mut guard,
            "sp:1",
            true,
            0,
            0,
            200_000,
            t0 + Duration::from_millis(800),
        );
        assert_eq!(p1, 800);

        // +1600ms: third poll still 0 -> holds back to 0 during startup buffer!
        let (p2, auth2) = resolve_spotify_timeline(
            &mut guard,
            "sp:1",
            true,
            0,
            0,
            200_000,
            t0 + Duration::from_millis(1600),
        );
        assert_eq!(p2, 0);
        assert!(auth2);

        // +2100ms & +2900ms: audio plays at 300ms -> 1100ms; 2 consecutive advancing polls realign to 1100ms
        let (p3, _) = resolve_spotify_timeline(
            &mut guard,
            "sp:1",
            true,
            300,
            300,
            200_000,
            t0 + Duration::from_millis(2100),
        );
        assert_eq!(p3, 500);

        let (p4, auth4) = resolve_spotify_timeline(
            &mut guard,
            "sp:1",
            true,
            1100,
            1100,
            200_000,
            t0 + Duration::from_millis(2900),
        );
        assert_eq!(p4, 1100);
        assert!(auth4);
    }
}
