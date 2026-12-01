use crate::models::{PlaybackPlayState, PlaybackState};
#[cfg(any(target_os = "windows", test))]
use std::time::Instant;

/// Returns `true` if a Windows GSMTC `SourceAppUserModelId` belongs to Apple Music.
pub fn is_apple_music_app_id(app_id: &str) -> bool {
    let lower = app_id.trim().to_ascii_lowercase();
    lower.contains("applemusic") || lower.contains("apple.music")
}

/// Normalizes Apple Music WinRT GSMTC metadata where the artist field sometimes carries `"Artist — Album"`.
pub fn normalize_apple_music_metadata(
    raw_artist: &str,
    raw_album: Option<String>,
) -> (String, Option<String>) {
    let trimmed = raw_artist.trim();
    for sep in [" \u{2014} ", " \u{2013} "] {
        if let Some((left, right)) = trimmed.split_once(sep) {
            let clean_artist = left.trim();
            let parsed_album = right.trim();
            let artist = if clean_artist.is_empty() {
                trimmed.to_string()
            } else {
                clean_artist.to_string()
            };
            let album = if raw_album.is_none() && !parsed_album.is_empty() {
                Some(parsed_album.to_string())
            } else {
                raw_album
            };
            return (artist, album);
        }
    }
    (trimmed.to_string(), raw_album)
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
    ignored_stale_timestamp: Option<i64>,
    track_started_at: Instant,
    startup_calibration_active: bool,
    awaiting_audio_start: bool,
    observed_at: Instant,
    was_playing: bool,
    regression_streak: u8,
    pending_backward: Option<PendingBackwardSeek>,
}

/// Resolves GSMTC timeline position and returns `(resolved_pos_ms, resolved_status, timeline_authoritative)`:
/// 1. On track transition / restart at `<= 250ms`, enters `awaiting_audio_start` (`Buffering`) until audio actually moves (`raw_pos_ms > 250`), preventing synthetic advance during dead-Wi-Fi stalls.
/// 2. Rejects stale `LastUpdatedTime` deltas (`== prev_ts` or `> 1800ms`) so songs never jump ahead, while advancing monotonically 1:1 after audio starts.
/// 3. Allows instant forward catch-up during the first 5s while ignoring routine SMTC quantization/bridge lag (< 1200ms), and recovers cleanly from steady-state stalls/restarts.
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
    wasapi_audio_active: Option<bool>,
) -> (u64, PlaybackPlayState, bool) {
    const STARTUP_CALIBRATION_MS: u64 = 5_000;
    const STARTUP_MAX_FRESH_DELTA_MS: u64 = 1_800;
    const STARTUP_QUANTIZED_JITTER_MS: u64 = 1_200;
    const AUDIO_START_MOTION_THRESHOLD_MS: u64 = 250;

    let clamp_end = |pos: u64| if end_ms > 0 { pos.min(end_ms) } else { pos };
    let safe_delta = winrt_delta_ms.filter(|&d| d < 3_600_000);
    let winrt_pos = safe_delta.map(|d| raw_pos_ms.saturating_add(d));

    if raw_status != PlaybackPlayState::Playing {
        let same_track_prev = tracker.as_ref().filter(|p| p.track_id == track_id);
        let state_changed = same_track_prev.is_none_or(|p| p.was_playing || p.awaiting_audio_start);
        let track_started_at = same_track_prev.map_or(now, |p| p.track_started_at);
        let startup_calibration_active = same_track_prev
            .map_or(raw_pos_ms <= STARTUP_CALIBRATION_MS, |p| {
                p.startup_calibration_active
            });
        let awaiting_audio_start = same_track_prev
            .map_or(raw_pos_ms <= AUDIO_START_MOTION_THRESHOLD_MS && end_ms > 0, |p| {
                p.awaiting_audio_start
            });
        let ignored_stale_timestamp = same_track_prev
            .and_then(|p| p.ignored_stale_timestamp)
            .filter(|&stale| Some(stale) == last_updated_100ns);

        let pause_est = same_track_prev
            .map(|prev| {
                if raw_status == PlaybackPlayState::Paused && prev.was_playing {
                    let elapsed = now.saturating_duration_since(prev.observed_at).as_millis() as u64;
                    prev.last_pos_ms.saturating_add(elapsed)
                } else {
                    prev.last_pos_ms
                }
            })
            .unwrap_or(raw_pos_ms);

        let preserved = if same_track_prev.is_some_and(|p| p.awaiting_audio_start) && raw_pos_ms <= AUDIO_START_MOTION_THRESHOLD_MS {
            raw_pos_ms
        } else {
            match same_track_prev {
                // Mid-track transient 0ms dip while buffering/pausing -> hold previous position.
                Some(prev) if pause_est > 1500 && raw_pos_ms < 500 && prev.last_pos_ms > 1500 => {
                    pause_est
                }
                // Normal pause/buffer: don't snap backwards to an older quantized raw_pos_ms (< 2.5s behind).
                Some(_) if pause_est > raw_pos_ms && pause_est.saturating_sub(raw_pos_ms) < 2500 => {
                    pause_est
                }
                _ => clamp_end(raw_pos_ms),
            }
        };
        let pos = clamp_end(preserved);
        *tracker = Some(TimelineTracker {
            track_id: track_id.to_string(),
            raw_pos_ms,
            last_pos_ms: pos,
            last_updated_100ns,
            ignored_stale_timestamp,
            track_started_at,
            startup_calibration_active,
            awaiting_audio_start,
            observed_at: now,
            was_playing: false,
            regression_streak: 0,
            pending_backward: None,
        });
        return (pos, raw_status, state_changed);
    }

    let prev_last_updated_100ns = tracker.as_ref().and_then(|p| p.last_updated_100ns);
    let mut next_streak = 0u8;
    let mut next_pending_backward: Option<PendingBackwardSeek> = None;
    let mut authoritative = false;
    let mut next_track_started_at: Instant;
    let mut next_startup_active: bool;
    let mut next_awaiting_audio_start = false;
    let mut resolved_status = PlaybackPlayState::Playing;
    let mut next_ignored_stale: Option<i64> = None;

    let pos = match tracker.as_ref() {
        Some(prev) if prev.track_id == track_id => {
            next_track_started_at = prev.track_started_at;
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
            let within_startup_window = prev.startup_calibration_active
                && now.saturating_duration_since(prev.track_started_at)
                    <= std::time::Duration::from_millis(STARTUP_CALIBRATION_MS);

            // Clear ignored stale timestamp as soon as WinRT emits a fresh timestamp or updated position.
            next_ignored_stale = if winrt_timestamp_changed || raw_pos_ms != prev.raw_pos_ms {
                None
            } else {
                prev.ignored_stale_timestamp
            };

            if prev.awaiting_audio_start {
                let is_carryover = prev.ignored_stale_timestamp.is_some()
                    && last_updated_100ns == prev.ignored_stale_timestamp
                    && raw_pos_ms > 5_000;
                let motion_started = raw_pos_ms > AUDIO_START_MOTION_THRESHOLD_MS && !is_carryover;
                let hardware_audio_started = wasapi_audio_active == Some(true);
                if !motion_started && !hardware_audio_started {
                    next_awaiting_audio_start = true;
                    next_track_started_at = now;
                    next_startup_active = true;
                    resolved_status = PlaybackPlayState::Buffering;
                    if is_carryover {
                        next_ignored_stale = prev.ignored_stale_timestamp;
                        0
                    } else {
                        raw_pos_ms
                    }
                } else {
                    // Unlocked by WASAPI speaker output or GSMTC position movement (> 250ms and not Track A carryover).
                    next_awaiting_audio_start = false;
                    next_track_started_at = now;
                    next_startup_active = true;
                    authoritative = true;
                    let base_pos = if is_carryover { 0 } else { raw_pos_ms };
                    let valid_delta = if last_updated_100ns != next_ignored_stale {
                        safe_delta
                            .filter(|&d| d <= STARTUP_MAX_FRESH_DELTA_MS)
                            .unwrap_or(0)
                    } else {
                        0
                    };
                    let started_pos = base_pos.saturating_add(valid_delta);
                    eprintln!(
                        "[VERSE][SYNC][media_windows] Audio start detected on '{track_id}': raw={raw_pos_ms}ms, wasapi={wasapi_audio_active:?}, delta={valid_delta}ms -> {started_pos}ms"
                    );
                    started_pos
                }
            } else if !prev.was_playing {
                // Resuming from Pause/Buffering: NEVER add stale LastUpdatedTime delta from before the pause!
                next_startup_active = within_startup_window;
                authoritative = true;
                let fresh_resume_pos =
                    if winrt_timestamp_changed && safe_delta.is_some_and(|d| d < 2000) {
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
            } else if within_startup_window {
                next_startup_active = true;
                let still_on_ignored_stale = prev.ignored_stale_timestamp.is_some()
                    && last_updated_100ns == prev.ignored_stale_timestamp
                    && raw_pos_ms == prev.raw_pos_ms;

                if still_on_ignored_stale {
                    // Withhold stale winrt_delta_ms while advancing monotonically 1:1 with wall time.
                    prev_est.max(prev.last_pos_ms)
                } else {
                    let fresh_winrt_pos = if last_updated_100ns != next_ignored_stale {
                        safe_delta
                            .filter(|&d| d <= 2500)
                            .map(|d| raw_pos_ms.saturating_add(d))
                    } else {
                        None
                    };
                    let cal_pos = fresh_winrt_pos.unwrap_or(raw_pos_ms);

                    if prev.ignored_stale_timestamp.is_some() && winrt_snapshot_changed {
                        if cal_pos >= prev_est {
                            if cal_pos > prev_est.saturating_add(50) {
                                authoritative = true;
                            }
                            cal_pos
                        } else if prev_est.saturating_sub(cal_pos) >= STARTUP_QUANTIZED_JITTER_MS {
                            let diff = prev_est.saturating_sub(cal_pos);
                            authoritative = true;
                            if raw_pos_ms <= 500 {
                                next_track_started_at = now;
                            }
                            eprintln!(
                                "[VERSE][SYNC][media_windows] Startup recalibration after stale ts on '{track_id}': {prev_est}ms -> {cal_pos}ms (raw={raw_pos_ms}ms, diff=-{diff}ms)"
                            );
                            cal_pos
                        } else {
                            prev_est.max(prev.last_pos_ms)
                        }
                    } else if winrt_snapshot_changed {
                        if cal_pos > prev_est {
                            if cal_pos > prev_est.saturating_add(50) {
                                authoritative = true;
                            }
                            cal_pos
                        } else if cal_pos == prev_est {
                            cal_pos
                        } else {
                            let diff = prev_est.saturating_sub(cal_pos);
                            // Only pull backward in startup for unmistakable buffer stalls / restarts (>= 1.2s),
                            // never for routine quantized/lagged SMTC updates (120..1199ms).
                            if diff >= STARTUP_QUANTIZED_JITTER_MS {
                                authoritative = true;
                                if raw_pos_ms <= 500 {
                                    next_track_started_at = now;
                                }
                                eprintln!(
                                    "[VERSE][SYNC][media_windows] Startup recalibration on '{track_id}': {prev_est}ms -> {cal_pos}ms (raw={raw_pos_ms}ms, diff=-{diff}ms)"
                                );
                                cal_pos
                            } else {
                                prev_est.max(prev.last_pos_ms)
                            }
                        }
                    } else {
                        prev_est.max(prev.last_pos_ms)
                    }
                }
            } else {
                // Locked-in steady state (> 5s): ignore any leftover stale timestamp and enforce strict monotonicity.
                next_startup_active = false;
                let fresh_winrt_pos = if last_updated_100ns != next_ignored_stale {
                    winrt_pos
                } else {
                    None
                };
                let candidate = fresh_winrt_pos.unwrap_or_else(|| prev_est.max(raw_pos_ms));

                // Non-zero backward jump accompanied by a fresh WinRT TimelinePropertiesChanged snapshot
                // is an explicit player scrub -> snap immediately without artificial delay.
                let is_fresh_nonzero_scrub = winrt_snapshot_changed
                    && raw_pos_ms > 500
                    && raw_pos_ms.saturating_add(1500) < prev.raw_pos_ms;

                let is_backward_jump = raw_pos_ms.saturating_add(1800) < prev.raw_pos_ms
                    || (winrt_timestamp_changed && candidate.saturating_add(1_800) < prev_est)
                    || (prev.last_pos_ms > 4500
                        && candidate.saturating_add(2400) < prev_est
                        && raw_pos_ms < prev.raw_pos_ms)
                    || prev.pending_backward.as_ref().is_some_and(|pb| {
                        raw_pos_ms.abs_diff(pb.raw_pos_ms) <= 1500
                            && candidate.saturating_add(1500) < prev_est
                    });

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
                        let effective_delta = if last_updated_100ns != next_ignored_stale {
                            safe_delta.filter(|&d| d < 2500).unwrap_or(0)
                        } else {
                            0
                        };
                        let adjusted = raw_pos_ms.saturating_add(effective_delta.max(catchup_ms));
                        eprintln!(
                            "[VERSE][SYNC][media_windows] Confirmed backward seek on '{track_id}': {prev_est}ms -> {adjusted}ms (raw {}ms -> {raw_pos_ms}ms, delta={effective_delta}ms, catchup=+{catchup_ms}ms)",
                            prev.raw_pos_ms
                        );
                        if raw_pos_ms <= 500 {
                            next_track_started_at = now;
                            next_startup_active = true;
                        }
                        authoritative = true;
                        if raw_pos_ms <= AUDIO_START_MOTION_THRESHOLD_MS
                            && end_ms > 0
                            && wasapi_audio_active != Some(true)
                        {
                            next_awaiting_audio_start = true;
                            resolved_status = PlaybackPlayState::Buffering;
                            0
                        } else {
                            adjusted
                        }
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
            let had_prev_track = tracker.is_some();
            authoritative = true;
            next_track_started_at = now;

            let same_as_prev_ts = last_updated_100ns.is_some()
                && last_updated_100ns == prev_last_updated_100ns;
            let is_carryover = had_prev_track && same_as_prev_ts && raw_pos_ms > 5_000;
            let needs_motion_gate = (raw_pos_ms <= AUDIO_START_MOTION_THRESHOLD_MS || is_carryover)
                && end_ms > 0
                && wasapi_audio_active != Some(true);

            let resolved = if needs_motion_gate {
                next_startup_active = true;
                next_awaiting_audio_start = true;
                resolved_status = PlaybackPlayState::Buffering;
                let stale_delta = safe_delta.is_some_and(|d| d > STARTUP_MAX_FRESH_DELTA_MS);
                if same_as_prev_ts || stale_delta {
                    next_ignored_stale = last_updated_100ns;
                }
                0
            } else if had_prev_track || raw_pos_ms <= STARTUP_CALIBRATION_MS {
                next_startup_active = true;
                let stale_delta = safe_delta.is_some_and(|d| d > STARTUP_MAX_FRESH_DELTA_MS);
                if is_carryover {
                    next_ignored_stale = last_updated_100ns;
                    0
                } else if same_as_prev_ts || stale_delta {
                    next_ignored_stale = last_updated_100ns;
                    raw_pos_ms
                } else if let Some(d) = safe_delta {
                    raw_pos_ms.saturating_add(d)
                } else {
                    raw_pos_ms
                }
            } else {
                // Opening VERSE mid-song on an already-playing track: allow bounded catchup (< 300s).
                next_startup_active = false;
                safe_delta
                    .filter(|&d| d < 300_000)
                    .map_or(raw_pos_ms, |d| raw_pos_ms.saturating_add(d))
            };

            eprintln!(
                "[VERSE][SYNC][media_windows] Track transition -> '{track_id}': raw={raw_pos_ms}ms, delta={winrt_delta_ms:?}ms, stale_ignored={}, awaiting_audio={}, resolved={resolved}ms",
                next_ignored_stale.is_some(),
                next_awaiting_audio_start
            );
            resolved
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
        ignored_stale_timestamp: next_ignored_stale,
        track_started_at: next_track_started_at,
        startup_calibration_active: next_startup_active,
        awaiting_audio_start: next_awaiting_audio_start,
        observed_at: now,
        was_playing: resolved_status == PlaybackPlayState::Playing,
        regression_streak: next_streak,
        pending_backward: next_pending_backward,
    });
    (clamped, resolved_status, authoritative)
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{
        is_apple_music_app_id, normalize_apple_music_metadata, resolve_timeline_position,
        TimelineTracker,
    };
    use crate::models::{
        next_sync_seq, unix_timestamp_ms, PlaybackPlayState, PlaybackSource, PlaybackState,
        SharedStr,
    };
    use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
    use std::sync::{mpsc, Mutex};
    use std::time::{Duration, Instant};
    use windows::core::Interface;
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
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, AudioSessionStateActive, IAudioSessionControl2,
        IAudioSessionEnumerator, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    struct ComInitGuard {
        should_uninit: bool,
    }

    impl ComInitGuard {
        fn init_multithreaded() -> Option<Self> {
            const RPC_E_CHANGED_MODE_CODE: i32 = -2147417850_i32; // 0x80010106
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if hr.is_ok() {
                Some(Self { should_uninit: true })
            } else if hr.0 == RPC_E_CHANGED_MODE_CODE {
                Some(Self {
                    should_uninit: false,
                })
            } else {
                None
            }
        }
    }

    impl Drop for ComInitGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn query_apple_music_wasapi_active() -> Option<bool> {
        let _com = ComInitGuard::init_multithreaded()?;
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.ok()?;
        let device = unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) }.ok()?;
        let session_mgr: IAudioSessionManager2 = unsafe { device.Activate(CLSCTX_ALL, None) }.ok()?;
        let sessions: IAudioSessionEnumerator = unsafe { session_mgr.GetSessionEnumerator() }.ok()?;
        let count = unsafe { sessions.GetCount() }.ok()?;

        let mut found_apple_session = false;
        for i in 0..count {
            let Ok(ctrl) = (unsafe { sessions.GetSession(i) }) else {
                continue;
            };
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                continue;
            };
            let Ok(id_pwstr) = (unsafe { ctrl2.GetSessionIdentifier() }) else {
                continue;
            };
            let id = unsafe { id_pwstr.to_string() }.unwrap_or_default();
            unsafe { CoTaskMemFree(Some(id_pwstr.0.cast())) };

            let lower = id.to_ascii_lowercase();
            if !(lower.contains("applemusic")
                || lower.contains("amplibraryagent")
                || lower.contains("apple.music"))
            {
                continue;
            }

            found_apple_session = true;
            if unsafe { ctrl2.GetState() }.ok() != Some(AudioSessionStateActive) {
                continue;
            }
            if let Ok(meter) = ctrl2.cast::<IAudioMeterInformation>() {
                if unsafe { meter.GetPeakValue() }.unwrap_or(0.0) > 0.0005 {
                    return Some(true);
                }
            }
        }

        if found_apple_session {
            Some(false)
        } else {
            None
        }
    }

    struct ArtworkCacheEntry {
        title: String,
        artist: String,
        album: String,
        data_uri: SharedStr,
    }

    static ARTWORK_CACHE: Mutex<Vec<ArtworkCacheEntry>> = Mutex::new(Vec::new());
    static ARTWORK_INFLIGHT: Mutex<Vec<String>> = Mutex::new(Vec::new());
    static WATCHER_WAKE_TX: Mutex<Option<mpsc::SyncSender<()>>> = Mutex::new(None);
    static TIMELINE_TRACKER: Mutex<Option<TimelineTracker>> = Mutex::new(None);
    static SESSION_MANAGER: Mutex<Option<GlobalSystemMediaTransportControlsSessionManager>> =
        Mutex::new(None);

    const MAX_ARTWORK_CACHE_ENTRIES: usize = 24;
    const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
    const MAX_THUMBNAIL_BYTES: u64 = 1024 * 1024;

    pub async fn query_media() -> Result<Option<PlaybackState>, String> {
        tokio::task::spawn_blocking(query_media_sync)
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

    fn query_media_sync() -> Result<Option<PlaybackState>, String> {
        let manager = get_or_init_manager(false)?;
        match query_with_manager(&manager) {
            Ok(res) => Ok(res),
            Err(_) => {
                // Cached COM proxy may have disconnected; re-acquire once and retry.
                invalidate_manager();
                let fresh = get_or_init_manager(true)?;
                query_with_manager(&fresh)
            }
        }
    }

    fn query_with_manager(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Result<Option<PlaybackState>, String> {
        let Some((session, known_status)) = find_apple_music_session(manager)? else {
            return Ok(None);
        };

        read_session_state(&session, known_status)
    }

    fn find_apple_music_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Result<
        Option<(
            GlobalSystemMediaTransportControlsSession,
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
                return Ok(Some((session, status)));
            }
            if fallback.is_none() {
                fallback = Some((session, status));
            }
        }

        Ok(fallback)
    }

    fn read_session_state(
        session: &GlobalSystemMediaTransportControlsSession,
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

        if title.is_empty() {
            return Ok(None);
        }

        let (artist, album) = normalize_apple_music_metadata(&artist, album);
        let track_id = format!(
            "apple-music:{}:{}",
            title.to_ascii_lowercase(),
            artist.to_ascii_lowercase()
        );
        // Sample timeline immediately (0ms artwork wait); cache misses hydrate off-thread.
        let timeline_sampled_at = Instant::now();
        let (duration_ms, position_ms, playback_status, timeline_authoritative, sync_seq) =
            read_timeline(session, &track_id, raw_playback_status);
        let is_playing = playback_status == PlaybackPlayState::Playing;
        let sample_age_ms = timeline_sampled_at.elapsed().as_millis() as u64;
        let artwork_base64 = read_cached_or_fresh_thumbnail(
            &title,
            &artist,
            album.as_deref().unwrap_or(""),
            &props,
        );

        Ok(Some(PlaybackState {
            source: PlaybackSource::AppleMusic,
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
            source_app: Some("Apple Music".to_string()),
            status_message: Some("Live via Apple Music (Windows Media Session)".to_string()),
            sync_seq,
            timeline_authoritative,
        }))
    }

    fn read_timeline(
        session: &GlobalSystemMediaTransportControlsSession,
        track_id: &str,
        raw_status: PlaybackPlayState,
    ) -> (u64, u64, PlaybackPlayState, bool, u64) {
        let Ok(timeline) = session.GetTimelineProperties() else {
            return (0, 0, raw_status, false, next_sync_seq());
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

        let needs_wasapi_probe = raw_status == PlaybackPlayState::Playing
            && (raw_pos_ms <= 500
                || TIMELINE_TRACKER
                    .lock()
                    .ok()
                    .is_some_and(|g| match g.as_ref() {
                        None => true,
                        Some(p) => p.track_id != track_id || p.awaiting_audio_start,
                    }));
        let wasapi_audio_active = if needs_wasapi_probe {
            query_apple_music_wasapi_active()
        } else {
            None
        };

        let (pos_ms, resolved_status, authoritative, sync_seq) =
            if let Ok(mut guard) = TIMELINE_TRACKER.lock() {
                let (p, st, auth) = resolve_timeline_position(
                    &mut guard,
                    track_id,
                    raw_status,
                    raw_pos_ms,
                    end_ms,
                    winrt_delta_ms,
                    last_updated_100ns,
                    Instant::now(),
                    wasapi_audio_active,
                );
                // Stamp sync_seq atomically under TIMELINE_TRACKER.lock() so concurrent watcher/poll calls
                // never invert sequence order relative to timeline updates.
                (p, st, auth, next_sync_seq())
            } else {
                let fallback = raw_pos_ms.saturating_add(winrt_delta_ms.unwrap_or(0));
                let pos = if end_ms > 0 { fallback.min(end_ms) } else { fallback };
                (pos, raw_status, false, next_sync_seq())
            };

        (end_ms, pos_ms, resolved_status, authoritative, sync_seq)
    }

    pub fn spawn_media_watcher<F>(on_update: F)
    where
        F: Fn(Option<PlaybackState>) + Send + Sync + 'static,
    {
        let _ = std::thread::Builder::new()
            .name("verse-gsmtc-watcher".to_string())
            .spawn(move || {
                let (tx, rx) = mpsc::sync_channel::<()>(16);
                if let Ok(mut wake_guard) = WATCHER_WAKE_TX.lock() {
                    *wake_guard = Some(tx.clone());
                }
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
                        let selected = find_apple_music_session(mgr).ok().flatten();

                        match selected {
                            Some((session, known_status)) => {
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

                                match read_session_state(&session, known_status) {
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

                    // Wake immediately (<1ms) on any WinRT session/timeline/playback event,
                    // poll at 50ms while waiting on WASAPI hardware audio start, 80ms for pending backward restarts,
                    // or run a 450ms safety check.
                    let wait_ms = TIMELINE_TRACKER
                        .lock()
                        .ok()
                        .and_then(|g| {
                            g.as_ref().map(|t| {
                                if t.awaiting_audio_start {
                                    50
                                } else if t.pending_backward.is_some() {
                                    80
                                } else {
                                    450
                                }
                            })
                        })
                        .unwrap_or(450);
                    let _ = rx.recv_timeout(Duration::from_millis(wait_ms));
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

        // Cache miss: load thumbnail asynchronously off-thread so read_session_state emits in <15ms.
        let inflight_key = format!("{title}\0{artist}\0{album}");
        if let Ok(mut inflight) = ARTWORK_INFLIGHT.lock() {
            if inflight.iter().any(|k| k == &inflight_key) {
                return None;
            }
            inflight.push(inflight_key.clone());
        }

        let props_owned = props.clone();
        let title_owned = title.to_string();
        let artist_owned = artist.to_string();
        let album_owned = album.to_string();

        let _ = std::thread::Builder::new()
            .name("verse-artwork-fetch".to_string())
            .spawn(move || {
                let fetched = props_owned
                    .Thumbnail()
                    .ok()
                    .and_then(|thumb| read_thumbnail_data_uri(&thumb))
                    .map(SharedStr::from);

                if let Some(ref data_uri) = fetched {
                    if let Ok(mut guard) = ARTWORK_CACHE.lock() {
                        if let Some(pos) = guard.iter().position(|e| {
                            e.title == title_owned
                                && e.artist == artist_owned
                                && e.album == album_owned
                        }) {
                            guard.remove(pos);
                        } else if guard.len() >= MAX_ARTWORK_CACHE_ENTRIES {
                            guard.remove(0);
                        }
                        guard.push(ArtworkCacheEntry {
                            title: title_owned,
                            artist: artist_owned,
                            album: album_owned,
                            data_uri: data_uri.clone(),
                        });
                    }
                }

                if let Ok(mut inflight) = ARTWORK_INFLIGHT.lock() {
                    if let Some(pos) = inflight.iter().position(|k| k == &inflight_key) {
                        inflight.remove(pos);
                    }
                }

                if fetched.is_some() {
                    if let Ok(wake) = WATCHER_WAKE_TX.lock() {
                        if let Some(tx) = wake.as_ref() {
                            let _ = tx.try_send(());
                        }
                    }
                }
            });

        None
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
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use crate::models::PlaybackState;

    #[allow(dead_code)]
    pub async fn query_media() -> Result<Option<PlaybackState>, String> {
        Ok(None)
    }

    #[allow(dead_code)]
    pub fn spawn_media_watcher<F>(_on_update: F)
    where
        F: Fn(Option<PlaybackState>) + Send + Sync + 'static,
    {
    }
}

/// Queries specifically for an Apple Music Windows GSMTC session.
pub async fn get_apple_music_media() -> Result<Option<PlaybackState>, String> {
    imp::query_media().await
}

/// Starts the background WinRT GSMTC event watcher on Windows for Apple Music instant push sync.
pub fn spawn_media_watcher<F>(on_update: F)
where
    F: Fn(Option<PlaybackState>) + Send + Sync + 'static,
{
    imp::spawn_media_watcher(on_update);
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
    fn normalizes_apple_music_em_dash_and_en_dash_metadata() {
        let (artist, album) = normalize_apple_music_metadata(
            "Rich Gang \u{2014} Take Kare (feat. Young Thug & Lil Wayne) - Single",
            None,
        );
        assert_eq!(artist, "Rich Gang");
        assert_eq!(
            album.as_deref(),
            Some("Take Kare (feat. Young Thug & Lil Wayne) - Single")
        );

        let (artist2, album2) =
            normalize_apple_music_metadata("Frank Ocean \u{2013} Blonde", Some("Blonde".to_string()));
        assert_eq!(artist2, "Frank Ocean");
        assert_eq!(album2.as_deref(), Some("Blonde"));

        let (artist3, album3) = normalize_apple_music_metadata("Daft Punk", None);
        assert_eq!(artist3, "Daft Punk");
        assert!(album3.is_none());
    }

    #[test]
    fn startup_heartbeat_does_not_reset_first_second_back_to_zero() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Track begins at 0ms -> Zero-Motion Guard holds at 0ms / Buffering until audio moves > 250ms.
        let (p0, st0, auth0) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1000),
            t0,
            None,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Buffering);
        assert!(auth0);

        // First real audio movement (300ms) unlocks playback clock.
        let t_start = t0 + Duration::from_millis(300);
        let (p_start, st_start, auth_start) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(2000),
            t_start,
            None,
        );
        assert_eq!(p_start, 300);
        assert_eq!(st_start, PlaybackPlayState::Playing);
        assert!(auth_start);

        // 1000ms later, player emits Position=300 + LastUpdatedTime=NOW (winrt_delta=0) -> stays monotonic at 1300ms.
        let (p1, st1, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(10_001_000),
            t_start + Duration::from_millis(1000),
            None,
        );
        assert_eq!(st1, PlaybackPlayState::Playing);
        assert_eq!(p1, 1300);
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
            None,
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
            None,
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
            None,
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
            None,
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
            None,
        );
        assert_eq!(p_glitch1, 40_200);

        let (p_confirmed, st_confirmed, conf_auth) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(6000),
            t0 + Duration::from_millis(1020),
            None,
        );
        assert_eq!(p_confirmed, 0);
        assert_eq!(st_confirmed, PlaybackPlayState::Buffering);
        assert!(conf_auth);

        // First audio motion after restart unlocks playback smoothly.
        let (p_started, st_started, start_auth) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            320,
            200_000,
            Some(20),
            Some(7000),
            t0 + Duration::from_millis(1340),
            None,
        );
        assert_eq!(p_started, 340);
        assert_eq!(st_started, PlaybackPlayState::Playing);
        assert!(start_auth);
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
            None,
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
            None,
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
            None,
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
            None,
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
            None,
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
            None,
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
            None,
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
            None,
        );
        assert_eq!(st2, PlaybackPlayState::Playing);
        assert_eq!(p2, 42_500);
    }

    #[test]
    fn normal_new_song_with_slightly_lagged_smtc_ticks_stays_in_sync_without_jumping_back() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, st0, auth0) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1000),
            t0,
            None,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Buffering);
        assert!(auth0);

        let t_start = t0 + Duration::from_millis(300);
        let (p_start, st_start, auth_start) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(1500),
            t_start,
            None,
        );
        assert_eq!(p_start, 300);
        assert_eq!(st_start, PlaybackPlayState::Playing);
        assert!(auth_start);

        // Quantized integer-second SMTC updates 300ms late (1000ms at +1300ms, 2000ms at +2300ms) -> never snap backwards!
        let (p1, _, auth1) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            1_000,
            200_000,
            Some(0),
            Some(2000),
            t_start + Duration::from_millis(1_000),
            None,
        );
        assert_eq!(p1, 1_300);
        assert!(!auth1);

        let (p2, _, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-fresh",
            PlaybackPlayState::Playing,
            2_000,
            200_000,
            Some(0),
            Some(3000),
            t_start + Duration::from_millis(2_000),
            None,
        );
        assert_eq!(p2, 2_300);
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
            None,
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
            None,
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
                None,
            );
            assert!(
                pn >= prev_pos,
                "Timeline moved backward at step {step}: {pn} < {prev_pos}"
            );
            prev_pos = pn;
        }
    }

    #[test]
    fn song_transition_with_stale_4s_last_updated_holds_then_calibrates_on_fresh_timestamp() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Previous track was playing near end.
        let (p_prev, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            180_000,
            185_000,
            Some(0),
            Some(10_000),
            t0,
            None,
        );
        assert_eq!(p_prev, 180_000);

        // Next track begins with raw_pos_ms = 0 and a 4000ms-stale LastUpdatedTime (stale_ts = 10_000).
        let t1 = t0 + Duration::from_millis(500);
        let (p0, st0, auth0) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(4_000),
            Some(10_000),
            t1,
            None,
        );
        assert_eq!(p0, 0, "Must ignore stale 4000ms delta on track transition");
        assert_eq!(st0, PlaybackPlayState::Buffering);
        assert!(auth0);

        // Tick 2: still at raw_pos_ms = 0 with stale ts -> stays Buffering at 0ms (no dead-air advance!).
        let (p1, st1, auth1) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(4_220),
            Some(10_000),
            t1 + Duration::from_millis(220),
            None,
        );
        assert_eq!(p1, 0, "Zero-motion guard keeps clock at 0ms while raw_pos_ms <= 250");
        assert_eq!(st1, PlaybackPlayState::Buffering);
        assert!(!auth1);

        // First audio motion arrives with fresh timestamp -> starts Playing accurately at 330ms.
        let (p2, st2, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            300,
            210_000,
            Some(30),
            Some(20_000),
            t1 + Duration::from_millis(1600),
            None,
        );
        assert_eq!(p2, 330);
        assert_eq!(st2, PlaybackPlayState::Playing);
        assert!(auth2);
    }

    #[test]
    fn mid_startup_buffer_correction_within_5s_snaps_backward_authoritatively() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Track starts at 0ms -> Zero-Motion Guard holds at 0ms / Buffering until audio moves > 250ms.
        let (p0, st0, _) = resolve_timeline_position(
            &mut tracker,
            "track-buf",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1_000),
            t0,
            None,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Buffering);

        // Audio begins at t0 + 300ms (raw_pos_ms = 300ms).
        let t_start = t0 + Duration::from_millis(300);
        let (p_start, st_start, auth_start) = resolve_timeline_position(
            &mut tracker,
            "track-buf",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(1_500),
            t_start,
            None,
        );
        assert_eq!(p_start, 300);
        assert_eq!(st_start, PlaybackPlayState::Playing);
        assert!(auth_start);

        // Clock advances smoothly to 2800ms while player hasn't emitted a new snapshot yet.
        let (p1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-buf",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(1_500),
            t_start + Duration::from_millis(2_500),
            None,
        );
        assert_eq!(p1, 2_800);

        // At t_start+3s (inside 5s window), fresh TimelinePropertiesChanged arrives: raw_pos_ms=400ms + delta=30ms (>= 1200ms diff).
        let (p2, _, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-buf",
            PlaybackPlayState::Playing,
            400,
            200_000,
            Some(30),
            Some(2_000),
            t_start + Duration::from_millis(3_000),
            None,
        );
        assert_eq!(p2, 430);
        assert!(auth2);
    }

    #[test]
    fn post_5s_lock_in_ignores_routine_400ms_quantized_lag_monotonically() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, st0, _) = resolve_timeline_position(
            &mut tracker,
            "track-lock",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1_000),
            t0,
            None,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Buffering);

        let t_start = t0 + Duration::from_millis(300);
        let (p_start, st_start, _) = resolve_timeline_position(
            &mut tracker,
            "track-lock",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(1_500),
            t_start,
            None,
        );
        assert_eq!(p_start, 300);
        assert_eq!(st_start, PlaybackPlayState::Playing);

        // Advance smoothly past the 5s startup window (to 6000ms).
        let (p1, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-lock",
            PlaybackPlayState::Playing,
            6_000,
            200_000,
            Some(0),
            Some(2_000),
            t_start + Duration::from_millis(5_700),
            None,
        );
        assert_eq!(p1, 6_000);

        // 800ms later (est=6800ms), quantized SMTC reports 6400ms (-400ms lag) -> stay strictly monotonic!
        let (p2, _, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-lock",
            PlaybackPlayState::Playing,
            6_400,
            200_000,
            Some(0),
            Some(3_000),
            t_start + Duration::from_millis(6_500),
            None,
        );
        assert_eq!(p2, 6_800);
        assert!(!auth2);
    }

    #[test]
    fn routine_400_to_850ms_quantized_startup_lag_never_drags_song_backward() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p0, st0, _) = resolve_timeline_position(
            &mut tracker,
            "track-quant",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(1_000),
            t0,
            None,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Buffering);

        let t_start = t0 + Duration::from_millis(300);
        let (p_start, st_start, _) = resolve_timeline_position(
            &mut tracker,
            "track-quant",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(1_500),
            t_start,
            None,
        );
        assert_eq!(p_start, 300);
        assert_eq!(st_start, PlaybackPlayState::Playing);

        // 400ms later (est=700ms), lagged SMTC emits raw_pos=300 (-400ms behind) -> must NOT snap back to 300!
        let (p1, _, auth1) = resolve_timeline_position(
            &mut tracker,
            "track-quant",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(0),
            Some(2_000),
            t_start + Duration::from_millis(400),
            None,
        );
        assert_eq!(p1, 700);
        assert!(!auth1);

        // At +1700ms (est=2000ms), quantized SMTC reports raw_pos=1300ms (-700ms behind, < 1200ms) -> stays monotonic!
        let (p2, _, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-quant",
            PlaybackPlayState::Playing,
            1_300,
            200_000,
            Some(0),
            Some(3_000),
            t_start + Duration::from_millis(1_700),
            None,
        );
        assert_eq!(p2, 2_000);
        assert!(!auth2);
    }

    #[test]
    fn confirmed_song_restart_snaps_without_double_counting_and_rearms_5s_window() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Playing mid-song at 60_000ms (> 5s startup window).
        let (p0, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-restart",
            PlaybackPlayState::Playing,
            60_000,
            200_000,
            Some(0),
            Some(1_000),
            t0,
            None,
        );
        assert_eq!(p0, 60_000);

        let t_past = t0 + Duration::from_millis(6_000);
        let (p_steady, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-restart",
            PlaybackPlayState::Playing,
            66_000,
            200_000,
            Some(0),
            Some(2_000),
            t_past,
            None,
        );
        assert_eq!(p_steady, 66_000);

        // Poll 1: user hits Previous/Restart -> raw_pos=0ms. Pending confirmation.
        let t_r1 = t_past + Duration::from_millis(200);
        let (p_r1, _, auth_r1) = resolve_timeline_position(
            &mut tracker,
            "track-restart",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(0),
            Some(3_000),
            t_r1,
            None,
        );
        assert_eq!(p_r1, 66_200);
        assert!(!auth_r1);

        // Poll 2 (220ms later): raw_pos=0ms confirms restart and enters Zero-Motion Buffering at 0ms.
        let t_r2 = t_r1 + Duration::from_millis(220);
        let (p_r2, st_r2, auth_r2) = resolve_timeline_position(
            &mut tracker,
            "track-restart",
            PlaybackPlayState::Playing,
            0,
            200_000,
            Some(220),
            Some(3_000),
            t_r2,
            None,
        );
        assert_eq!(p_r2, 0);
        assert_eq!(st_r2, PlaybackPlayState::Buffering);
        assert!(auth_r2);

        // Audio moves -> unlocks cleanly at 320ms without double-counting, and 5s startup window is re-armed!
        let t_r3 = t_r2 + Duration::from_millis(300);
        let (p_r3, st_r3, auth_r3) = resolve_timeline_position(
            &mut tracker,
            "track-restart",
            PlaybackPlayState::Playing,
            300,
            200_000,
            Some(20),
            Some(3_500),
            t_r3,
            None,
        );
        assert_eq!(p_r3, 320);
        assert_eq!(st_r3, PlaybackPlayState::Playing);
        assert!(auth_r3);

        // Verify 5s startup window was re-armed: +1s later a forward catchup is authoritative!
        let (p_r4, st_r4, auth_r4) = resolve_timeline_position(
            &mut tracker,
            "track-restart",
            PlaybackPlayState::Playing,
            1_500,
            200_000,
            Some(20),
            Some(4_000),
            t_r3 + Duration::from_millis(1_000),
            None,
        );
        assert_eq!(p_r4, 1_520);
        assert_eq!(st_r4, PlaybackPlayState::Playing);
        assert!(auth_r4);
    }

    #[test]
    fn track_transition_with_same_prev_ts_and_repeated_leftover_180s_position_stays_monotonic() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p_prev, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            180_000,
            185_000,
            Some(0),
            Some(10_000),
            t0,
            None,
        );
        assert_eq!(p_prev, 180_000);

        // Tick 1: Track B arrives with Track A's exact timestamp (10_000) and leftover raw_pos_ms=180_000.
        let t1 = t0 + Duration::from_millis(220);
        let (p0, st0, auth0) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            180_000,
            210_000,
            Some(220),
            Some(10_000),
            t1,
            None,
        );
        assert_eq!(p0, 0, "Must reset Track A leftover position to 0ms");
        assert_eq!(st0, PlaybackPlayState::Buffering);
        assert!(auth0);

        // Tick 2: GSMTC STILL reports repeated leftover raw_pos_ms=180_000 + stale ts 10_000 -> must NOT jump to 180_000ms!
        let t2 = t1 + Duration::from_millis(220);
        let (p1, st1, auth1) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            180_000,
            210_000,
            Some(440),
            Some(10_000),
            t2,
            None,
        );
        assert_eq!(p1, 0, "Zero-motion guard holds Track A carryover at 0ms / Buffering");
        assert_eq!(st1, PlaybackPlayState::Buffering);
        assert!(!auth1);

        // Tick 3: GSMTC resets raw_pos_ms=0 + fresh ts 20_000 -> stays buffered at 0ms until audio moves > 250ms.
        let t3 = t2 + Duration::from_millis(220);
        let (p2, st2, auth2) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(20),
            Some(20_000),
            t3,
            None,
        );
        assert_eq!(p2, 0);
        assert_eq!(st2, PlaybackPlayState::Buffering);
        assert!(!auth2);

        // Tick 4: Real audio motion (> 250ms) starts Track B cleanly!
        let (p3, st3, auth3) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            320,
            210_000,
            Some(20),
            Some(30_000),
            t3 + Duration::from_millis(320),
            None,
        );
        assert_eq!(p3, 340);
        assert_eq!(st3, PlaybackPlayState::Playing);
        assert!(auth3);
    }

    #[test]
    fn valid_900ms_initial_delta_with_fresh_timestamp_is_honored_once_audio_moves() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        let (p_prev, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            180_000,
            185_000,
            Some(0),
            Some(10_000),
            t0,
            None,
        );
        assert_eq!(p_prev, 180_000);

        // Next track arrives already past 250ms motion threshold with fresh LastUpdatedTime (20_000 != 10_000).
        let (p_next, st_next, auth_next) = resolve_timeline_position(
            &mut tracker,
            "track-b",
            PlaybackPlayState::Playing,
            300,
            210_000,
            Some(600),
            Some(20_000),
            t0 + Duration::from_millis(1_000),
            None,
        );
        assert_eq!(p_next, 900);
        assert_eq!(st_next, PlaybackPlayState::Playing);
        assert!(auth_next);
    }

    #[test]
    fn wifi_7s_zero_motion_stall_stays_buffered_then_starts_cleanly_when_audio_moves() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Previous track was playing cleanly.
        let (p_prev, _, _) = resolve_timeline_position(
            &mut tracker,
            "track-a",
            PlaybackPlayState::Playing,
            195_000,
            200_000,
            Some(0),
            Some(10_000),
            t0,
            None,
        );
        assert_eq!(p_prev, 195_000);

        // Next track starts while Wi-Fi is dead -> GSMTC reports raw_pos_ms=0.
        let t_switch = t0 + Duration::from_millis(300);
        let (p0, st0, auth0) = resolve_timeline_position(
            &mut tracker,
            "track-wifi",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(0),
            Some(20_000),
            t_switch,
            None,
        );
        assert_eq!(p0, 0);
        assert_eq!(st0, PlaybackPlayState::Buffering);
        assert!(auth0);

        // Dead Wi-Fi stalls for 7 full seconds with GSMTC stuck at raw_pos_ms=0.
        // VERSE must stay Buffering at 0ms and NEVER synthesize 0 -> 7000ms.
        for sec in 1..=7 {
            let (p_stall, st_stall, auth_stall) = resolve_timeline_position(
                &mut tracker,
                "track-wifi",
                PlaybackPlayState::Playing,
                0,
                210_000,
                Some(sec * 1_000),
                Some(20_000),
                t_switch + Duration::from_secs(sec),
                None,
            );
            assert_eq!(p_stall, 0, "Stalled second {sec} must hold at 0ms");
            assert_eq!(st_stall, PlaybackPlayState::Buffering);
            assert!(!auth_stall);
        }

        // At t = 7.35s, Wi-Fi reconnects and audio actually begins moving (> 250ms).
        let t_audio_start = t_switch + Duration::from_millis(7_350);
        let (p_live, st_live, auth_live) = resolve_timeline_position(
            &mut tracker,
            "track-wifi",
            PlaybackPlayState::Playing,
            320,
            210_000,
            Some(30),
            Some(30_000),
            t_audio_start,
            None,
        );
        assert_eq!(p_live, 350);
        assert_eq!(st_live, PlaybackPlayState::Playing);
        assert!(auth_live);

        // 1000ms after real audio start, clock advances monotonically to 1350ms.
        let (p_follow, st_follow, _) = resolve_timeline_position(
            &mut tracker,
            "track-wifi",
            PlaybackPlayState::Playing,
            1_350,
            210_000,
            Some(0),
            Some(31_000),
            t_audio_start + Duration::from_millis(1_000),
            None,
        );
        assert_eq!(st_follow, PlaybackPlayState::Playing);
        assert_eq!(p_follow, 1_350);
    }

    #[test]
    fn steady_state_buffer_stall_at_same_raw_pos_recovers_via_pending_backward_seek() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Track playing smoothly past 5s startup window.
        resolve_timeline_position(
            &mut tracker,
            "track-steady",
            PlaybackPlayState::Playing,
            20_000,
            200_000,
            Some(0),
            Some(1_000),
            t0,
            None,
        );
        let t_past = t0 + Duration::from_millis(6_000);
        resolve_timeline_position(
            &mut tracker,
            "track-steady",
            PlaybackPlayState::Playing,
            26_000,
            200_000,
            Some(0),
            Some(2_000),
            t_past,
            None,
        );

        // Player stalls for 2.4s while raw_pos_ms remains quantized at 26_000, then emits fresh LastUpdatedTime.
        let t_s1 = t_past + Duration::from_millis(2_400);
        let (p_s1, _, auth_s1) = resolve_timeline_position(
            &mut tracker,
            "track-steady",
            PlaybackPlayState::Playing,
            26_000,
            200_000,
            Some(0),
            Some(3_000),
            t_s1,
            None,
        );
        assert_eq!(p_s1, 28_400);
        assert!(!auth_s1);

        // Poll 2 confirms persistent 26_000ms stall -> recovers authoritatively to 26_150ms.
        let t_s2 = t_s1 + Duration::from_millis(150);
        let (p_s2, _, auth_s2) = resolve_timeline_position(
            &mut tracker,
            "track-steady",
            PlaybackPlayState::Playing,
            26_000,
            200_000,
            Some(0),
            Some(4_000),
            t_s2,
            None,
        );
        assert_eq!(p_s2, 26_150);
        assert!(auth_s2);
    }

    #[test]
    fn wasapi_audio_gate_unlocks_immediately_at_zero_when_active_and_holds_when_silent() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Scenario 1: Track starts at raw_pos_ms = 0ms while speakers ALREADY output audio (Some(true))
        // -> skips awaiting_audio_start and unlocks Playing immediately at 0ms + valid delta!
        let (p_imm, st_imm, auth_imm) = resolve_timeline_position(
            &mut tracker,
            "track-instant",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(40),
            Some(10_000),
            t0,
            Some(true),
        );
        assert_eq!(p_imm, 40);
        assert_eq!(st_imm, PlaybackPlayState::Playing);
        assert!(auth_imm);

        // Scenario 2: New track starts over dead Wi-Fi with silent WASAPI (Some(false))
        // -> enters Buffering at 0ms and stays held across silent polls...
        let t1 = t0 + Duration::from_millis(500);
        let (p_buf, st_buf, auth_buf) = resolve_timeline_position(
            &mut tracker,
            "track-silent",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(0),
            Some(20_000),
            t1,
            Some(false),
        );
        assert_eq!(p_buf, 0);
        assert_eq!(st_buf, PlaybackPlayState::Buffering);
        assert!(auth_buf);

        let (p_hold, st_hold, auth_hold) = resolve_timeline_position(
            &mut tracker,
            "track-silent",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(1_500),
            Some(20_000),
            t1 + Duration::from_millis(1_500),
            Some(false),
        );
        assert_eq!(p_hold, 0);
        assert_eq!(st_hold, PlaybackPlayState::Buffering);
        assert!(!auth_hold);

        // ...then speaker peak jumps (Some(true)) even while raw_pos_ms is still 0ms -> unlocks immediately!
        let t_peak = t1 + Duration::from_millis(1_550);
        let (p_unlock, st_unlock, auth_unlock) = resolve_timeline_position(
            &mut tracker,
            "track-silent",
            PlaybackPlayState::Playing,
            0,
            210_000,
            Some(25),
            Some(30_000),
            t_peak,
            Some(true),
        );
        assert_eq!(p_unlock, 25);
        assert_eq!(st_unlock, PlaybackPlayState::Playing);
        assert!(auth_unlock);
    }

    #[test]
    fn steady_state_buffer_stall_at_same_raw_pos_and_unchanged_poll2_ts_recovers() {
        let t0 = Instant::now();
        let mut tracker: Option<TimelineTracker> = None;

        // Track playing smoothly past 5s startup window.
        resolve_timeline_position(
            &mut tracker,
            "track-stall-ts",
            PlaybackPlayState::Playing,
            39_000,
            240_000,
            Some(0),
            Some(1_000),
            t0,
            None,
        );
        let t_past = t0 + Duration::from_millis(6_000);
        resolve_timeline_position(
            &mut tracker,
            "track-stall-ts",
            PlaybackPlayState::Playing,
            45_000,
            240_000,
            Some(0),
            Some(2_000),
            t_past,
            None,
        );

        // 5s later (prev_est = 50_000), WinRT emits new LastUpdatedTime (3_000) still at raw_pos_ms = 45_000.
        let t_s1 = t_past + Duration::from_millis(5_000);
        let (p_s1, st_s1, auth_s1) = resolve_timeline_position(
            &mut tracker,
            "track-stall-ts",
            PlaybackPlayState::Playing,
            45_000,
            240_000,
            Some(0),
            Some(3_000),
            t_s1,
            None,
        );
        assert_eq!(p_s1, 50_000);
        assert_eq!(st_s1, PlaybackPlayState::Playing);
        assert!(!auth_s1);

        // 80ms later on Poll 2: exact same timestamp (3_000, winrt_timestamp_changed == false) & raw_pos_ms = 45_000!
        // PendingBackwardSeek must stay active and snap cleanly to ~45_080ms.
        let t_s2 = t_s1 + Duration::from_millis(80);
        let (p_s2, st_s2, auth_s2) = resolve_timeline_position(
            &mut tracker,
            "track-stall-ts",
            PlaybackPlayState::Playing,
            45_000,
            240_000,
            Some(80),
            Some(3_000),
            t_s2,
            None,
        );
        assert_eq!(p_s2, 45_080);
        assert_eq!(st_s2, PlaybackPlayState::Playing);
        assert!(auth_s2);
    }
}
