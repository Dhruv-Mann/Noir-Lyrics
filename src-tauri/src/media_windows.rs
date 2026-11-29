use crate::models::{PlaybackPlayState, PlaybackState};
#[cfg(any(target_os = "windows", test))]
use std::time::Instant;

/// Returns `true` if a Windows GSMTC `SourceAppUserModelId` belongs to Apple Music.
pub fn is_apple_music_app_id(app_id: &str) -> bool {
    let lower = app_id.trim().to_ascii_lowercase();
    lower.contains("applemusic") || lower.contains("apple.music")
}

#[cfg(any(target_os = "windows", test))]
struct PendingBackwardSeek {
    raw_pos_ms: u64,
    first_seen: Instant,
    polls: u8,
}

#[cfg(any(target_os = "windows", test))]
struct TimelineTracker {
    track_id: String,
    raw_pos_ms: u64,
    last_pos_ms: u64,
    last_updated_100ns: Option<i64>,
    observed_at: Instant,
    was_playing: bool,
    regression_streak: u8,
    pending_backward: Option<PendingBackwardSeek>,
}

/// Resolves GSMTC timeline position and returns `(resolved_pos_ms, resolved_status, timeline_authoritative)`:
/// 1. Honors `Buffering` (`Changing`) cleanly without advancing ahead of stalled audio or jumping to 0.
/// 2. Preserves exact position across Pause/Resume without letting stale pre-pause `LastUpdatedTime` spike ahead.
/// 3. Ignores routine quantized SMTC lag at track start unless `LastUpdatedTime` proves a real non-zero seek or 2-poll restart.
#[cfg(any(target_os = "windows", test))]
fn resolve_timeline_position(
    tracker: &mut Option<TimelineTracker>,
    track_id: &str,
    raw_status: PlaybackPlayState,
    raw_pos_ms: u64,
    end_ms: u64,
    winrt_delta_ms: Option<u64>,
    last_updated_100ns: Option<i64>,
    now: Instant,
) -> (u64, PlaybackPlayState, bool) {
    let clamp_end = |pos: u64| if end_ms > 0 { pos.min(end_ms) } else { pos };
    let safe_delta = winrt_delta_ms.filter(|&d| d < 3_600_000);
    let winrt_pos = safe_delta.map(|d| raw_pos_ms.saturating_add(d));
    let raw_candidate = winrt_pos.unwrap_or(raw_pos_ms);

    if raw_status != PlaybackPlayState::Playing {
        let state_changed = tracker
            .as_ref()
            .is_none_or(|p| p.track_id != track_id || p.was_playing);
        let pause_est = tracker
            .as_ref()
            .filter(|p| p.track_id == track_id)
            .map(|prev| {
                if raw_status == PlaybackPlayState::Paused && prev.was_playing {
                    let elapsed = now.saturating_duration_since(prev.observed_at).as_millis() as u64;
                    prev.last_pos_ms.saturating_add(elapsed)
                } else {
                    prev.last_pos_ms
                }
            })
            .unwrap_or(raw_pos_ms);

        let preserved = match tracker.as_ref() {
            // Mid-track transient 0ms dip while buffering/pausing -> hold previous position.
            Some(prev)
                if prev.track_id == track_id
                    && pause_est > 1500
                    && raw_pos_ms < 500 =>
            {
                pause_est
            }
            // Normal pause/buffer: don't snap backwards to an older quantized raw_pos_ms (< 2.5s behind).
            Some(prev)
                if prev.track_id == track_id
                    && pause_est > raw_pos_ms
                    && pause_est.saturating_sub(raw_pos_ms) < 2500 =>
            {
                pause_est
            }
            _ => clamp_end(raw_pos_ms),
        };
        let pos = clamp_end(preserved);
        *tracker = Some(TimelineTracker {
            track_id: track_id.to_string(),
            raw_pos_ms,
            last_pos_ms: pos,
            last_updated_100ns,
            observed_at: now,
            was_playing: false,
            regression_streak: 0,
            pending_backward: None,
        });
        return (pos, raw_status, state_changed);
    }

    let mut next_streak = 0u8;
    let mut next_pending_backward: Option<PendingBackwardSeek> = None;
    let mut authoritative = false;

    let pos = match tracker.as_ref() {
        Some(prev) if prev.track_id == track_id => {
            let elapsed_since_obs = now.saturating_duration_since(prev.observed_at).as_millis() as u64;
            let prev_est = if prev.was_playing {
                prev.last_pos_ms.saturating_add(elapsed_since_obs)
            } else {
                prev.last_pos_ms
            };

            let winrt_timestamp_changed = match (last_updated_100ns, prev.last_updated_100ns) {
                (Some(a), Some(b)) => a != b,
                (Some(_), None) => true,
                _ => false,
            };
            let winrt_snapshot_changed = winrt_timestamp_changed || raw_pos_ms != prev.raw_pos_ms;

            if !prev.was_playing {
                // Resuming from Pause/Buffering: NEVER add stale LastUpdatedTime delta from before the pause!
                authoritative = true;
                let fresh_resume_pos = if winrt_timestamp_changed && safe_delta.is_some_and(|d| d < 2000) {
                    winrt_pos.unwrap_or(raw_pos_ms)
                } else {
                    raw_pos_ms
                };
                if prev.last_pos_ms > 1500 && fresh_resume_pos < 500 {
                    prev.last_pos_ms
                } else if fresh_resume_pos.abs_diff(prev.last_pos_ms) > 2500 {
                    // Explicit scrub while paused -> adopt new resumed position.
                    fresh_resume_pos
                } else {
                    fresh_resume_pos.max(prev.last_pos_ms)
                }
            } else {
                let candidate = winrt_pos.unwrap_or_else(|| prev_est.max(raw_pos_ms));

                // Non-zero backward jump accompanied by a fresh WinRT TimelinePropertiesChanged snapshot
                // is an explicit player scrub -> snap immediately without artificial delay.
                let is_fresh_nonzero_scrub = winrt_snapshot_changed
                    && raw_pos_ms > 500
                    && raw_pos_ms.saturating_add(1500) < prev.raw_pos_ms;

                let is_backward_jump = raw_pos_ms.saturating_add(1800) < prev.raw_pos_ms
                    || (prev.last_pos_ms > 4500
                        && candidate.saturating_add(2400) < prev_est
                        && raw_pos_ms < prev.raw_pos_ms);

                let is_real_forward_seek = raw_pos_ms > prev_est.saturating_add(1200);

                if is_fresh_nonzero_scrub {
                    eprintln!(
                        "[VERSE][SYNC][media_windows] Immediate non-zero scrub on '{track_id}': {prev_est}ms -> {candidate}ms (raw {}ms -> {raw_pos_ms}ms)",
                        prev.raw_pos_ms
                    );
                    authoritative = true;
                    candidate
                } else if is_backward_jump {
                    let (first_seen, polls) = match prev.pending_backward.as_ref() {
                        Some(pb) if pb.raw_pos_ms.abs_diff(raw_pos_ms) <= 1500 => {
                            (pb.first_seen, pb.polls.saturating_add(1))
                        }
                        _ => (now, 1),
                    };

                    if polls >= 2 {
                        let catchup_ms = now.saturating_duration_since(first_seen).as_millis() as u64;
                        let adjusted = candidate.saturating_add(catchup_ms);
                        eprintln!(
                            "[VERSE][SYNC][media_windows] Confirmed backward seek on '{track_id}': {prev_est}ms -> {adjusted}ms (raw {}ms -> {raw_pos_ms}ms, catchup=+{catchup_ms}ms)",
                            prev.raw_pos_ms
                        );
                        authoritative = true;
                        adjusted
                    } else {
                        next_pending_backward = Some(PendingBackwardSeek {
                            raw_pos_ms,
                            first_seen,
                            polls,
                        });
                        prev_est.max(prev.last_pos_ms)
                    }
                } else if is_real_forward_seek {
                    authoritative = true;
                    candidate
                } else if candidate < prev_est {
                    // Never pull an actively playing track backwards due to quantized/lagged SMTC updates.
                    let regression_ms = prev_est.saturating_sub(candidate);
                    next_streak = prev.regression_streak.saturating_add(1);
                    if regression_ms >= 150 && next_streak <= 2 {
                        eprintln!(
                            "[VERSE][SYNC][media_windows] Ignored quantized SMTC lag on '{track_id}': -{regression_ms}ms (prev_est={prev_est}ms, candidate={candidate}ms, raw={raw_pos_ms}ms)"
                        );
                    }
                    prev_est.max(prev.last_pos_ms)
                } else {
                    if winrt_snapshot_changed && candidate > prev_est.saturating_add(220) {
                        authoritative = true;
                    }
                    candidate
                }
            }
        }
        _ => {
            authoritative = true;
            raw_candidate
        }
    };

    let clamped = clamp_end(pos);
    let stored_raw = if next_pending_backward.is_some() {
        tracker.as_ref().map_or(raw_pos_ms, |p| p.raw_pos_ms)
    } else {
        raw_pos_ms
    };

    *tracker = Some(TimelineTracker {
        track_id: track_id.to_string(),
        raw_pos_ms: stored_raw,
        last_pos_ms: clamped,
        last_updated_100ns,
        observed_at: now,
        was_playing: true,
        regression_streak: next_streak,
        pending_backward: next_pending_backward,
    });
    (clamped, PlaybackPlayState::Playing, authoritative)
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{is_apple_music_app_id, resolve_timeline_position, TimelineTracker};
    use crate::models::{unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState, SharedStr};
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
    use std::sync::{mpsc, Mutex};
    use std::time::{Duration, Instant};
    use windows::Foundation::{EventRegistrationToken, TypedEventHandler};
    use windows::Media::Control::{
        CurrentSessionChangedEventArgs,
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionMediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
        MediaPropertiesChangedEventArgs,
        PlaybackInfoChangedEventArgs,
        SessionsChangedEventArgs,
        TimelinePropertiesChangedEventArgs,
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

        let raw_playback_status = match status {
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => {
                PlaybackPlayState::Playing
            }
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Changing => {
                PlaybackPlayState::Buffering
            }
            _ => PlaybackPlayState::Paused,
        };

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
        let (duration_ms, position_ms, playback_status, timeline_authoritative) =
            read_timeline(session, &track_id, raw_playback_status);
        let is_playing = playback_status == PlaybackPlayState::Playing;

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
            sync_seq: 0,
            timeline_authoritative,
        }))
    }

    fn read_timeline(
        session: &GlobalSystemMediaTransportControlsSession,
        track_id: &str,
        raw_status: PlaybackPlayState,
    ) -> (u64, u64, PlaybackPlayState, bool) {
        let Ok(timeline) = session.GetTimelineProperties() else {
            return (0, 0, raw_status, false);
        };

        let end_ms = timeline
            .EndTime()
            .map(|t| (t.Duration / 10_000).max(0) as u64)
            .unwrap_or(0);
        let raw_pos_ms = timeline
            .Position()
            .map(|t| (t.Duration / 10_000).max(0) as u64)
            .unwrap_or(0);

        let last_updated_100ns = timeline
            .LastUpdatedTime()
            .ok()
            .map(|t| t.UniversalTime)
            .filter(|&u| u > 0);

        let winrt_delta_ms = last_updated_100ns.and_then(|universal_time| {
            let now_100ns = (unix_timestamp_ms() as i64)
                .saturating_mul(10_000)
                .saturating_add(WINDOWS_TO_UNIX_EPOCH_100NS);
            if now_100ns > universal_time {
                let delta_ms = ((now_100ns - universal_time) / 10_000) as u64;
                if delta_ms < 3_600_000 {
                    return Some(delta_ms);
                }
            }
            None
        });

        let (pos_ms, resolved_status, authoritative) = if let Ok(mut guard) = TIMELINE_TRACKER.lock() {
            resolve_timeline_position(
                &mut guard,
                track_id,
                raw_status,
                raw_pos_ms,
                end_ms,
                winrt_delta_ms,
                last_updated_100ns,
                Instant::now(),
            )
        } else {
            let fallback = raw_pos_ms.saturating_add(winrt_delta_ms.unwrap_or(0));
            let pos = if end_ms > 0 { fallback.min(end_ms) } else { fallback };
            (pos, raw_status, false)
        };

        (end_ms, pos_ms, resolved_status, authoritative)
    }

    pub fn spawn_media_watcher<F, Q>(should_query_apple_music_only: Q, on_update: F)
    where
        Q: Fn() -> Option<bool> + Send + Sync + 'static,
        F: Fn(Option<PlaybackState>) + Send + Sync + 'static,
    {
        let _ = std::thread::Builder::new()
            .name("verse-gsmtc-watcher".to_string())
            .spawn(move || {
                let (tx, rx) = mpsc::sync_channel::<()>(16);
                let mut manager_opt: Option<GlobalSystemMediaTransportControlsSessionManager> = None;
                let mut attached_session: Option<(
                    GlobalSystemMediaTransportControlsSession,
                    EventRegistrationToken,
                    EventRegistrationToken,
                    EventRegistrationToken,
                )> = None;

                let attach_session_handlers = |session: &GlobalSystemMediaTransportControlsSession,
                                               tx: &mpsc::SyncSender<()>|
                 -> Option<(
                    GlobalSystemMediaTransportControlsSession,
                    EventRegistrationToken,
                    EventRegistrationToken,
                    EventRegistrationToken,
                )> {
                    let tx_m = tx.clone();
                    let h_media = TypedEventHandler::<
                        GlobalSystemMediaTransportControlsSession,
                        MediaPropertiesChangedEventArgs,
                    >::new(move |_, _| {
                        let _ = tx_m.try_send(());
                        Ok(())
                    });
                    let tx_p = tx.clone();
                    let h_play = TypedEventHandler::<
                        GlobalSystemMediaTransportControlsSession,
                        PlaybackInfoChangedEventArgs,
                    >::new(move |_, _| {
                        let _ = tx_p.try_send(());
                        Ok(())
                    });
                    let tx_t = tx.clone();
                    let h_time = TypedEventHandler::<
                        GlobalSystemMediaTransportControlsSession,
                        TimelinePropertiesChangedEventArgs,
                    >::new(move |_, _| {
                        let _ = tx_t.try_send(());
                        Ok(())
                    });

                    let tok_m = session.MediaPropertiesChanged(&h_media).ok()?;
                    let tok_p = session.PlaybackInfoChanged(&h_play).ok()?;
                    let tok_t = session.TimelinePropertiesChanged(&h_time).ok()?;
                    Some((session.clone(), tok_m, tok_p, tok_t))
                };

                loop {
                    let Some(apple_only) = should_query_apple_music_only() else {
                        std::thread::sleep(Duration::from_millis(500));
                        continue;
                    };

                    if manager_opt.is_none() {
                        if let Ok(mgr) = get_or_init_manager(true) {
                            let tx_cs = tx.clone();
                            let h_cs = TypedEventHandler::<
                                GlobalSystemMediaTransportControlsSessionManager,
                                CurrentSessionChangedEventArgs,
                            >::new(move |_, _| {
                                let _ = tx_cs.try_send(());
                                Ok(())
                            });
                            let tx_ss = tx.clone();
                            let h_ss = TypedEventHandler::<
                                GlobalSystemMediaTransportControlsSessionManager,
                                SessionsChangedEventArgs,
                            >::new(move |_, _| {
                                let _ = tx_ss.try_send(());
                                Ok(())
                            });
                            let _ = mgr.CurrentSessionChanged(&h_cs);
                            let _ = mgr.SessionsChanged(&h_ss);
                            manager_opt = Some(mgr);
                        } else {
                            std::thread::sleep(Duration::from_millis(750));
                            continue;
                        }
                    }

                    if let Some(mgr) = manager_opt.as_ref() {
                        let selected = if apple_only {
                            find_apple_music_session(mgr).ok().flatten()
                        } else {
                            let current = mgr.GetCurrentSession().ok();
                            let current_status = current
                                .as_ref()
                                .and_then(|s| s.GetPlaybackInfo().ok())
                                .and_then(|p| p.PlaybackStatus().ok());
                            if current_status
                                == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                            {
                                current.map(|s| (s, None, current_status))
                            } else {
                                find_any_active_session(mgr, true)
                                    .ok()
                                    .flatten()
                                    .or_else(|| current.map(|s| (s, None, current_status)))
                            }
                        };

                        match selected {
                            Some((session, known_app_id, known_status)) => {
                                let needs_reattach = attached_session
                                    .as_ref()
                                    .is_none_or(|(prev_s, _, _, _)| prev_s != &session);
                                if needs_reattach {
                                    if let Some((old_s, tm, tp, tt)) = attached_session.take() {
                                        let _ = old_s.RemoveMediaPropertiesChanged(tm);
                                        let _ = old_s.RemovePlaybackInfoChanged(tp);
                                        let _ = old_s.RemoveTimelinePropertiesChanged(tt);
                                    }
                                    attached_session = attach_session_handlers(&session, &tx);
                                }

                                match read_session_state(&session, known_app_id, known_status) {
                                    Ok(state) => on_update(state),
                                    Err(_) => {
                                        invalidate_manager();
                                        manager_opt = None;
                                        attached_session = None;
                                    }
                                }
                            }
                            None => {
                                if let Some((old_s, tm, tp, tt)) = attached_session.take() {
                                    let _ = old_s.RemoveMediaPropertiesChanged(tm);
                                    let _ = old_s.RemovePlaybackInfoChanged(tp);
                                    let _ = old_s.RemoveTimelinePropertiesChanged(tt);
                                }
                                on_update(None);
                            }
                        }
                    }

                    // Wake immediately (<1ms) on any WinRT session/timeline/playback event, or run a 450ms safety check.
                    let _ = rx.recv_timeout(Duration::from_millis(450));
                    while rx.try_recv().is_ok() {}
                }
            });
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

    pub fn spawn_media_watcher<F, Q>(_should_query_apple_music_only: Q, _on_update: F)
    where
        Q: Fn() -> Option<bool> + Send + Sync + 'static,
        F: Fn(Option<PlaybackState>) + Send + Sync + 'static,
    {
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

/// Starts the background WinRT GSMTC event watcher on Windows for instant push sync even when minimized.
pub fn spawn_media_watcher<F, Q>(should_query_apple_music_only: Q, on_update: F)
where
    Q: Fn() -> Option<bool> + Send + Sync + 'static,
    F: Fn(Option<PlaybackState>) + Send + Sync + 'static,
{
    imp::spawn_media_watcher(should_query_apple_music_only, on_update);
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
        let (p0, st0, auth0) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1000),
            t0,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Playing);
        assert!(auth0);

        // 1000ms later, player emits Position=0 + LastUpdatedTime=NOW (winrt_delta=0)
        let (p1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(10_001_000),
            t0 + Duration::from_millis(1000),
        );
        assert_eq!(p1, 1000);
    }

    #[test]
    fn single_poll_zero_glitch_is_ignored_while_confirmed_restart_and_nonzero_scrub_snap() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            90_000,
            200_000,
            Some(0),
            Some(1000),
            t0,
        );
        assert_eq!(p0, 90_000);

        // Single-poll transient Position=0 glitch must NOT restart the song.
        let (p1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(2000),
            t0 + Duration::from_millis(220),
        );
        assert_eq!(p1, 90_220);

        // If the next poll bounces back to normal timeline, no restart occurred and zero time was lost.
        let (p2_recover, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            90_440,
            200_000,
            Some(0),
            Some(3000),
            t0 + Duration::from_millis(440),
        );
        assert_eq!(p2_recover, 90_440);

        // Fresh non-zero WinRT scrub (90s -> 40s) snaps immediately as authoritative seek!
        let (p_scrub, _, scrub_auth) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            40_000,
            200_000,
            Some(0),
            Some(4000),
            t0 + Duration::from_millis(600),
        );
        assert_eq!(p_scrub, 40_000);
        assert!(scrub_auth);

        // 2 consecutive Position=0 polls confirm restart cleanly + preserve catchup time.
        let (p_glitch1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(5000),
            t0 + Duration::from_millis(800),
        );
        assert_eq!(p_glitch1, 40_200);

        let (p_confirmed, _, conf_auth) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(6000),
            t0 + Duration::from_millis(1020),
        );
        assert_eq!(p_confirmed, 220);
        assert!(conf_auth);
    }

    #[test]
    fn transient_buffering_with_zero_position_preserves_monotonic_clock() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            35_000,
            200_000,
            Some(0),
            Some(1000),
            t0,
        );
        assert_eq!(p0, 35_000);

        // Transient Changing/Buffering blip reporting raw_pos=0 must stay in Buffering
        // and preserve monotonic 35_000ms without restarting to 0 or advancing ahead of buffered audio.
        let (p1, st1, auth1) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Buffering,
            0,
            200_000,
            Some(0),
            Some(2000),
            t0 + Duration::from_millis(800),
        );
        assert_eq!(st1, PlaybackPlayState::Buffering);
        assert_eq!(p1, 35_000);
        assert!(auth1);

        let (p2, st2, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            35_000,
            200_000,
            Some(0),
            Some(3000),
            t0 + Duration::from_millis(900),
        );
        assert_eq!(st2, PlaybackPlayState::Playing);
        assert_eq!(p2, 35_000);
        assert!(auth2);

        let (p3, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Buffering,
            0,
            200_000,
            Some(0),
            Some(4000),
            t0 + Duration::from_millis(1200),
        );
        assert_eq!(p3, 35_000);

        let (p4, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            35_600,
            200_000,
            Some(0),
            Some(5000),
            t0 + Duration::from_millis(1500),
        );
        assert_eq!(p4, 35_600);
    }

    #[test]
    fn pause_and_resume_with_stale_last_updated_time_never_jumps_ahead_or_behind() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Track playing smoothly at 42_000ms (LastUpdatedTime = 1000)
        let (p0, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-am",
            PlaybackPlayState::Playing,
            42_000,
            200_000,
            Some(0),
            Some(1000),
            t0,
        );
        assert_eq!(p0, 42_000);

        // 500ms later user pauses; quantized raw_pos is 42_000 while prev_est reached 42_500 -> hold 42_500!
        let (p1, st1, _) = resolve_timeline_position(
            &mut tracker,
            "track-am",
            PlaybackPlayState::Paused,
            42_000,
            200_000,
            Some(500),
            Some(1000),
            t0 + Duration::from_millis(500),
        );
        assert_eq!(st1, PlaybackPlayState::Paused);
        assert_eq!(p1, 42_500);

        // 20 seconds later user hits Play; PlaybackInfoChanged fires BEFORE TimelinePropertiesChanged,
        // so LastUpdatedTime is STILL stale from 20_500ms ago (winrt_delta = 20_500ms)!
        // Must resume right at 42_500ms instead of jumping to 62_500ms and crashing back!
        let (p2, st2, _) = resolve_timeline_position(
            &mut tracker,
            "track-am",
            PlaybackPlayState::Playing,
            42_000,
            200_000,
            Some(20_500),
            Some(1000),
            t0 + Duration::from_millis(20_500),
        );
        assert_eq!(st2, PlaybackPlayState::Playing);
        assert_eq!(p2, 42_500);
    }

    #[test]
    fn normal_new_song_with_slightly_lagged_smtc_ticks_stays_in_sync_without_jumping_back() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1000),
            t0,
        );
        assert_eq!(p0, 0);

        // Quantized SMTC updates 300ms late (200ms at +500ms, 700ms at +1000ms) -> never snap backwards!
        let (p1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            200,
            200_000,
            Some(0),
            Some(2000),
            t0 + Duration::from_millis(500),
        );
        assert_eq!(p1, 500);

        let (p2, _, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            700,
            200_000,
            Some(0),
            Some(3000),
            t0 + Duration::from_millis(1000),
        );
        assert_eq!(p2, 1000);
        assert!(!auth2);
    }

    #[test]
    fn mid_song_half_second_regression_is_strictly_monotonic() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            42_000,
            200_000,
            Some(0),
            Some(1000),
            t0,
        );
        assert_eq!(p0, 42_000);

        let (p1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            42_000,
            200_000,
            Some(0),
            Some(1000),
            t0 + Duration::from_millis(500),
        );
        assert!(p1 >= 42_500, "Must advance monotonically past {p0}, got {p1}");

        let mut prev_pos = p1;
        for step in 2..=6 {
            let (pn, _, _) = resolve_timeline_position(
                &mut tracker,
                "track-a",
                PlaybackPlayState::Playing,
                42_000,
                200_000,
                Some(0),
                Some(1000),
                t0 + Duration::from_millis(step * 250),
            );
            assert!(
                pn >= prev_pos,
                "Timeline moved backward at step {step}: {pn} < {prev_pos}"
            );
            prev_pos = pn;
        }
    }
}
