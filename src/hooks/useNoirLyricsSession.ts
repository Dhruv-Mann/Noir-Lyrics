import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearPaletteCache,
  DEFAULT_PALETTE,
  extractPaletteFromArtwork,
  rgbTupleString,
} from "../lib/colorExtract";
import { samplePlaybackClockMs } from "../lib/lyricSync";
import { normalizeVisualMode, VISUAL_MODES } from "../lib/modes";
import {
  applyLyricsCandidate,
  clearCache,
  DEFAULT_SETTINGS,
  exportSyncTrace,
  fetchLyrics,
  getArtworkSrc,
  getCacheStats,
  getPlaybackState,
  getPlatformCapabilities,
  getSettings,
  getSystemTheme,
  getTrackOffset,
  isIdlePlayback,
  isTauriRuntime,
  isWindowFullscreen,
  isWindowMaximized,
  listenPlaybackStateChanged,
  listenSystemThemeChanged,
  listenWindowFocusChanged,
  listenWindowResized,
  markWindowReady,
  resetAppData,
  saveSettings,
  saveTrackOffset,
  setWindowAlwaysOnTop,
  setWindowFullscreen,
  setWindowSize,
} from "../lib/tauri";
import type {
  AppSettings,
  CacheStats,
  ColorPalette,
  LyricsCandidate,
  LyricsResult,
  PlaybackClock,
  PlaybackPlayState,
  PlaybackState,
  PlatformCapabilities,
  ResolvedTheme,
  ThemeMode,
  VisualMode,
} from "../types/noirLyrics";

const IDLE_TIMEOUT_MS = 3200;
const BACKUP_POLL_INTERVAL_MS = 2000;
const PREVIEW_POLL_INTERVAL_MS = 1000;
const UI_PROGRESS_TICK_MS = 100;

export interface NoirLyricsSession {
  appReady: boolean;
  playback: PlaybackState;
  positionMs: number;
  syncedPositionMs: number;
  trackOffsetMs: number;
  effectiveOffsetMs: number;
  playbackClockRef: React.MutableRefObject<PlaybackClock>;
  lyrics: LyricsResult | null;
  lyricsLoading: boolean;
  settings: AppSettings;
  cacheStats: CacheStats | null;
  resolvedTheme: ResolvedTheme;
  palette: ColorPalette;
  capabilities: PlatformCapabilities | null;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  isIdle: boolean;
  isWindowVisible: boolean;
  isWindowFocused: boolean;
  isMaximized: boolean;
  isFullscreen: boolean;
  alwaysOnTop: boolean;
  osReducedMotion: boolean;
  effectiveReducedMotion: boolean;
  updateSettings: (patch: Partial<AppSettings>) => void;
  refreshCacheStats: () => Promise<void>;
  clearAppCache: () => Promise<void>;
  resetAllAppData: () => Promise<void>;
  adjustLyricOffset: (deltaMs: number) => void;
  resetTrackOffset: () => void;
  exportSyncTraceLog: () => Promise<string>;
  setVisualMode: (mode: VisualMode) => void;
  toggleCameraAngle: () => void;
  toggleTheme: () => void;
  toggleAlwaysOnTop: () => void;
  toggleFullscreen: () => void;
  toggleCompactMode: () => void;
  retryLyrics: () => void;
  selectLyricsCandidate: (candidate: LyricsCandidate) => Promise<void>;
  wakeChrome: () => void;
}

const INITIAL_PLAYBACK: PlaybackState = {
  source: "appleMusic",
  isPlaying: false,
  playbackStatus: "idle",
  trackId: "",
  title: "",
  artist: "",
  album: null,
  durationMs: 0,
  positionMs: 0,
  artworkUrl: null,
  artworkBase64: null,
  timestampUnixMs: Date.now(),
  sourceApp: null,
  statusMessage: null,
};

export function useNoirLyricsSession(): NoirLyricsSession {
  const [appReady, setAppReady] = useState<boolean>(false);
  const [playback, setPlayback] = useState<PlaybackState>(INITIAL_PLAYBACK);
  const [positionMs, setPositionMs] = useState<number>(0);
  const [lyrics, setLyrics] = useState<LyricsResult | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState<boolean>(false);
  const [trackOffsetMs, setTrackOffsetMs] = useState<number>(0);
  const trackOffsetRef = useRef<number>(0);
  trackOffsetRef.current = trackOffsetMs;
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [palette, setPalette] = useState<ColorPalette>(DEFAULT_PALETTE);
  const [capabilities, setCapabilities] = useState<PlatformCapabilities | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [isIdle, setIsIdle] = useState<boolean>(false);
  const [isWindowVisible, setIsWindowVisible] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.visibilityState === "visible" : true
  );
  const [isWindowFocused, setIsWindowFocused] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hasFocus() : true
  );
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [osTheme, setOsTheme] = useState<ResolvedTheme>("dark");
  const [osReducedMotion, setOsReducedMotion] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  const playbackClockRef = useRef<PlaybackClock>({
    basePosMs: 0,
    anchorPerfMs: typeof performance !== "undefined" ? performance.now() : 0,
    durationMs: 0,
    isPlaying: false,
    status: "idle",
    songMetaKey: "",
    seq: 0,
  });
  const pollSeqRef = useRef<number>(0);
  const lastAppliedSeqRef = useRef<number>(0);
  const lastBackendSyncSeqRef = useRef<number>(0);
  const latestPlaybackRef = useRef<PlaybackState>(INITIAL_PLAYBACK);
  latestPlaybackRef.current = playback;
  const latestLyricsRef = useRef<LyricsResult | null>(null);
  latestLyricsRef.current = lyrics;
  const activeTrackKeyRef = useRef<string>("");
  const activeSongMetaRef = useRef<string>("");
  const loadedTrackKeyRef = useRef<string>("");
  const inFlightTrackMetaRef = useRef<string>("");
  const blockedRegressionsTotalRef = useRef<number>(0);
  const idleClearTimerRef = useRef<number | null>(null);
  const artistDebounceTimerRef = useRef<number | null>(null);
  const lyricsRetryTimerRef = useRef<number | null>(null);
  const lyricsRetryAttemptRef = useRef<number>(0);
  const lastWakeResyncPerfRef = useRef<number>(0);
  const lyricsSeqRef = useRef<number>(0);
  const idleTimerRef = useRef<number | null>(null);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;

  const resolvedTheme: ResolvedTheme =
    settings.theme === "system" ? osTheme : settings.theme;
  const resolvedThemeRef = useRef<ResolvedTheme>(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;

  const effectiveReducedMotion = settings.reducedMotion || osReducedMotion;

  useEffect(() => {
    const root = document.documentElement;
    if (resolvedTheme === "light") {
      root.classList.add("light");
      root.classList.remove("dark");
    } else {
      root.classList.add("dark");
      root.classList.remove("light");
    }
    root.setAttribute("data-reduced-motion", effectiveReducedMotion ? "true" : "false");
  }, [resolvedTheme, effectiveReducedMotion]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--noir-dominant-rgb", rgbTupleString(palette.dominant));
    root.style.setProperty("--noir-accent-rgb", rgbTupleString(palette.accent));
    root.style.setProperty("--noir-glow-rgb", rgbTupleString(palette.glow));
  }, [palette]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e: MediaQueryListEvent) => setOsReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      setIsWindowVisible(document.visibilityState === "visible");
    };
    const onFullscreenChange = () => {
      void isWindowFullscreen().then(setIsFullscreen);
    };
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  const wakeChrome = useCallback(() => {
    setIsIdle(false);
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
    }
    if (settingsOpen) return;
    idleTimerRef.current = window.setTimeout(() => {
      setIsIdle(true);
    }, IDLE_TIMEOUT_MS);
  }, [settingsOpen]);

  useEffect(() => {
    if (settingsOpen) {
      setIsIdle(false);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
      return;
    }
    wakeChrome();
    const onMove = () => wakeChrome();
    const onMouseDown = () => wakeChrome();
    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mousedown", onMouseDown, { passive: true });
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mousedown", onMouseDown);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
    };
  }, [settingsOpen, wakeChrome]);

  const applyPlaybackState = useCallback(
    (next: PlaybackState, forceSnap = false, reqStartPerf?: number, pollSeq?: number) => {
      if (pollSeq !== undefined && pollSeq < lastAppliedSeqRef.current) {
        return;
      }
      if (pollSeq !== undefined) {
        lastAppliedSeqRef.current = pollSeq;
      }

      const nowPerf = performance.now();
      const rttMs = reqStartPerf !== undefined ? Math.max(0, nowPerf - reqStartPerf) : 0;
      const sampleAgeMs = Math.min(1500, next.sampleAgeMs ?? 0);
      // Cancel IPC queueing/resize/background-throttle delay using Rust's exact kernel timestamp
      const rawIpcLag = next.timestampUnixMs > 0 ? Date.now() - next.timestampUnixMs : 0;
      const ipcAgeMs =
        rawIpcLag >= 0 && rawIpcLag <= 1500
          ? rawIpcLag
          : reqStartPerf !== undefined
          ? Math.min(25, rttMs * 0.5)
          : 0;
      const anchorPerf = nowPerf - sampleAgeMs - ipcAgeMs;

      const hasTrack = !isIdlePlayback(next);
      const nextTrackKey = hasTrack
        ? `${next.trackId}::${next.title}::${next.artist}`
        : "";
      const nextSongMeta = hasTrack
        ? `${next.title.trim().toLowerCase()}::${next.artist.trim().toLowerCase()}`
        : "";
      const nextStatus: PlaybackPlayState = hasTrack
        ? next.playbackStatus ?? (next.isPlaying ? "playing" : "paused")
        : "idle";
      const nextIsPlaying = nextStatus === "playing" && next.isPlaying;

      if (next.syncSeq && next.syncSeq < lastBackendSyncSeqRef.current) {
        const seqLag = lastBackendSyncSeqRef.current - next.syncSeq;
        // Allow concurrent authoritative startup/restart packets (up to 2 seqs behind when position <= 1500ms)
        const allowStartupAuthoritative =
          Boolean(next.timelineAuthoritative) && seqLag <= 2 && next.positionMs <= 1500;
        if (!allowStartupAuthoritative) {
          return;
        }
      }
      if (next.syncSeq && next.syncSeq > lastBackendSyncSeqRef.current) {
        lastBackendSyncSeqRef.current = next.syncSeq;
      }

      setPlayback(next);

      const clock = playbackClockRef.current;
      const trackChanged = nextTrackKey !== activeTrackKeyRef.current;
      const sameSong = hasTrack && nextSongMeta !== "" && nextSongMeta === clock.songMetaKey;
      const predictedNow = samplePlaybackClockMs(clock, anchorPerf);
      const delta = next.positionMs - predictedNow;
      const absDrift = Math.abs(delta);

      // Update dev verification telemetry without polluting production globals
      if (import.meta.env.DEV && typeof window !== "undefined") {
        (window as unknown as Record<string, unknown>).__NOIR_LYRICS_SYNC_TELEMETRY__ = {
          source: next.source,
          status: nextStatus,
          rttMs: Math.round(rttMs),
          sampleAgeMs,
          driftMs: Math.round(delta),
          blockedRegressions: blockedRegressionsTotalRef.current,
          clockPosMs: Math.round(predictedNow),
          reportedPosMs: next.positionMs,
        };
      }

      // Authoritative state transitions (Rust timelineAuthoritative, song switch, or play/pause/buffer transition)
      const stateTransition =
        forceSnap ||
        Boolean(next.timelineAuthoritative) ||
        (trackChanged && !sameSong) ||
        clock.status !== nextStatus ||
        clock.isPlaying !== nextIsPlaying;

      if (stateTransition) {
        // Hold monotonic clock ONLY when pausing/buffering mid-track receives a transient <500ms zero dip
        const resolvedPos =
          !forceSnap &&
          !next.timelineAuthoritative &&
          !nextIsPlaying &&
          sameSong &&
          clock.basePosMs > 1500 &&
          next.positionMs < 500
            ? clock.basePosMs
            : next.positionMs;

        playbackClockRef.current = {
          basePosMs: resolvedPos,
          anchorPerfMs: anchorPerf,
          durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
          isPlaying: nextIsPlaying,
          status: nextStatus,
          songMetaKey: hasTrack ? nextSongMeta : "",
          seq: clock.seq + 1,
        };
        setPositionMs(resolvedPos);
        return;
      }

      if (!nextIsPlaying) {
        if (absDrift > 50 && !(clock.basePosMs > 1500 && next.positionMs < 500)) {
          playbackClockRef.current = {
            ...clock,
            basePosMs: next.positionMs,
            anchorPerfMs: anchorPerf,
            durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
            seq: clock.seq + 1,
          };
          setPositionMs(next.positionMs);
        }
        return;
      }

      // Steady playing on the same song without timelineAuthoritative:
      // Rust runs a symmetric median-residual slewing clock (`0.10–0.25 ms/ms`), so follow it symmetrically
      // in both directions without an asymmetric forward ratchet.
      if (absDrift <= 20) {
        return;
      }

      if (absDrift > 400) {
        playbackClockRef.current = {
          ...clock,
          basePosMs: next.positionMs,
          anchorPerfMs: anchorPerf,
          durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
          seq: clock.seq + 1,
        };
        setPositionMs(next.positionMs);
      } else {
        // Gentle symmetric convergence (`±50%` blend) to mirror Rust's slewed anchor smoothly without jumps
        const blended = Math.max(0, predictedNow + delta * 0.5);
        playbackClockRef.current = {
          ...clock,
          basePosMs: blended,
          anchorPerfMs: anchorPerf,
          durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
          seq: clock.seq + 1,
        };
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    let unlistenPlayback: (() => void) | null = null;
    let unlistenTheme: (() => void) | null = null;
    let unlistenResize: (() => void) | null = null;
    let unlistenFocus: (() => void) | null = null;
    let resizeSyncTimer: number | null = null;

    const triggerWakeResync = () => {
      const now = performance.now();
      if (now - lastWakeResyncPerfRef.current < 250) return;
      lastWakeResyncPerfRef.current = now;

      // Gentle non-destructive sync check when returning from minimize, Alt+Tab, or Virtual Desktop switch
      void getPlaybackState()
        .then((pb) => {
          if (!cancelled) applyPlaybackState(pb, false);
        })
        .catch(() => {});

      const curPb = latestPlaybackRef.current;
      if (
        latestLyricsRef.current?.status === "error" &&
        !isIdlePlayback(curPb) &&
        !inFlightTrackMetaRef.current
      ) {
        void loadTrackAssets(curPb, true);
      }
    };

    const onVisibilitySnap = () => {
      if (document.visibilityState === "visible") {
        triggerWakeResync();
      }
    };
    const onBrowserFocus = () => {
      setIsWindowFocused(true);
      triggerWakeResync();
    };
    const onBrowserBlur = () => setIsWindowFocused(false);
    document.addEventListener("visibilitychange", onVisibilitySnap);
    window.addEventListener("focus", onBrowserFocus);
    window.addEventListener("blur", onBrowserBlur);

    async function init() {
      try {
        const [
          loadedSettings,
          caps,
          initialPlayback,
          initialOsTheme,
          initialMax,
          initialFullscreen,
        ] = await Promise.all([
          getSettings(),
          getPlatformCapabilities(),
          getPlaybackState(),
          getSystemTheme(),
          isWindowMaximized(),
          isWindowFullscreen(),
        ]);
        if (cancelled) return;
        const inTauri = isTauriRuntime();
        const startupSettings =
          inTauri && loadedSettings.compactMode
            ? { ...loadedSettings, compactMode: false }
            : loadedSettings;
        setSettings(startupSettings);
        if (inTauri && loadedSettings.compactMode) {
          void saveSettings(startupSettings);
        }
        setCapabilities(caps);
        setOsTheme(initialOsTheme);
        setIsMaximized(initialMax);
        setIsFullscreen(initialFullscreen);
        const mySeq = ++pollSeqRef.current;
        applyPlaybackState(initialPlayback, true, undefined, mySeq);

        if (startupSettings.alwaysOnTop) {
          void setWindowAlwaysOnTop(true);
        }
        if (!inTauri && startupSettings.compactMode) {
          void setWindowSize(460, 280);
        }
        setAppReady(true);
        if (inTauri && typeof window !== "undefined") {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const ms = Math.round(performance.now());
              (window as unknown as Record<string, unknown>).__NOIR_STARTUP_MS__ = ms;
              void markWindowReady(ms).catch(() => {});
            });
          });
        }

        // Permanent Rust push-event stream (stays synced while minimized, unfocused, or resizing)
        unlistenPlayback = await listenPlaybackStateChanged((pb) => {
          if (!cancelled) {
            applyPlaybackState(pb, false);
          }
        });

        unlistenTheme = await listenSystemThemeChanged((nextTheme) => {
          if (!cancelled) setOsTheme(nextTheme);
        });

        unlistenResize = await listenWindowResized(() => {
          if (!cancelled) {
            void isWindowMaximized().then(setIsMaximized);
            void isWindowFullscreen().then(setIsFullscreen);
          }
        });

        unlistenFocus = await listenWindowFocusChanged((focused) => {
          if (!cancelled) {
            setIsWindowFocused(focused);
            if (focused) {
              triggerWakeResync();
            }
          }
        });
      } catch (err) {
        console.warn("Initialization error:", err);
        setAppReady(true);
        if (isTauriRuntime()) {
          void markWindowReady().catch(() => {});
        }
      }
    }
    void init();
    return () => {
      cancelled = true;
      if (resizeSyncTimer !== null) window.clearTimeout(resizeSyncTimer);
      document.removeEventListener("visibilitychange", onVisibilitySnap);
      window.removeEventListener("focus", onBrowserFocus);
      window.removeEventListener("blur", onBrowserBlur);
      if (unlistenPlayback) unlistenPlayback();
      if (unlistenTheme) unlistenTheme();
      if (unlistenResize) unlistenResize();
      if (unlistenFocus) unlistenFocus();
    };
  }, [applyPlaybackState]);

  useEffect(() => {
    if (!isWindowVisible) return;
    let active = true;
    let timeoutId: number | null = null;

    // Sequential backup poll: 2000ms in Tauri WinRT push mode, 1000ms in browser preview
    const scheduleNext = () => {
      if (!active) return;
      const intervalMs = isTauriRuntime()
        ? BACKUP_POLL_INTERVAL_MS
        : PREVIEW_POLL_INTERVAL_MS;
      timeoutId = window.setTimeout(() => {
        void runPoll();
      }, intervalMs);
    };

    const runPoll = async () => {
      const mySeq = ++pollSeqRef.current;
      try {
        const reqStarted = performance.now();
        const next = await getPlaybackState();
        if (active) applyPlaybackState(next, false, reqStarted, mySeq);
      } catch {
        // Ignore transient poll hiccups
      } finally {
        scheduleNext();
      }
    };

    scheduleNext();
    return () => {
      active = false;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [isWindowVisible, applyPlaybackState]);

  const hasActiveTrack = !isIdlePlayback(playback);

  // Throttled 10Hz UI clock for NowPlayingDock scrubber & live caption accessibility
  // (3D WebGL visualizer reads playbackClockRef directly inside useFrame at vsync with zero React delay!)
  useEffect(() => {
    if (!playback.isPlaying || !isWindowVisible || !hasActiveTrack) {
      return;
    }
    const timer = window.setInterval(() => {
      setPositionMs(samplePlaybackClockMs(playbackClockRef.current));
    }, UI_PROGRESS_TICK_MS);
    return () => window.clearInterval(timer);
  }, [playback.isPlaying, isWindowVisible, hasActiveTrack, playback.trackId]);

  const loadTrackAssets = useCallback(async (pb: PlaybackState, forceRefresh = false) => {
    if (isIdlePlayback(pb)) {
      inFlightTrackMetaRef.current = "";
      activeTrackKeyRef.current = "";
      activeSongMetaRef.current = "";
      loadedTrackKeyRef.current = "";
      setLyrics(null);
      setLyricsLoading(false);
      setPalette(DEFAULT_PALETTE);
      return;
    }

    const key = `${pb.trackId}::${pb.title}::${pb.artist}`;
    const metaKey = `${pb.title.trim().toLowerCase()}::${pb.artist.trim().toLowerCase()}`;
    activeTrackKeyRef.current = key;
    activeSongMetaRef.current = metaKey;

    if (!forceRefresh && loadedTrackKeyRef.current === metaKey && metaKey !== "") {
      return;
    }
    if (!forceRefresh && inFlightTrackMetaRef.current === metaKey && metaKey !== "") {
      return;
    }

    inFlightTrackMetaRef.current = metaKey;
    const isNewSong = !forceRefresh && loadedTrackKeyRef.current !== metaKey;
    const seq = ++lyricsSeqRef.current;

    if (isNewSong) {
      setLyrics(null);
    }
    setLyricsLoading(true);
    const seed = `${pb.trackId}-${pb.title}-${pb.artist}`;
    const artworkSrc = getArtworkSrc(pb);

    void extractPaletteFromArtwork(artworkSrc, seed).then((pal) => {
      if (seq === lyricsSeqRef.current) {
        setPalette(pal);
      }
    });

    try {
      const res = await fetchLyrics({
        title: pb.title,
        artist: pb.artist,
        album: pb.album,
        durationMs: pb.durationMs,
        forceRefresh,
      });
      if (seq === lyricsSeqRef.current) {
        if (res.status !== "error") {
          loadedTrackKeyRef.current = metaKey;
        }
        setLyrics(res);
        setLyricsLoading(false);
        if (res.status === "synced") {
          void getTrackOffset({
            sourceName: res.sourceName,
            title: pb.title,
            artist: pb.artist,
            durationMs: pb.durationMs,
          })
            .then((savedOffset) => {
              if (seq === lyricsSeqRef.current) {
                setTrackOffsetMs(savedOffset);
              }
            })
            .catch(() => {});
        } else {
          setTrackOffsetMs(0);
        }
      }
    } catch (err) {
      if (seq === lyricsSeqRef.current) {
        setLyrics({
          status: "error",
          sourceName: "Error",
          trackTitle: pb.title,
          artistName: pb.artist,
          syncedLines: [],
          plainLines: [],
          message: err instanceof Error ? err.message : "Failed to fetch lyrics",
          fromCache: false,
        });
        setLyricsLoading(false);
      }
    } finally {
      if (inFlightTrackMetaRef.current === metaKey) {
        inFlightTrackMetaRef.current = "";
      }
    }
  }, []);

  const songMetaIdentity = hasActiveTrack
    ? `${playback.title.trim().toLowerCase()}::${playback.artist.trim().toLowerCase()}`
    : "";

  const artworkIdentity = getArtworkSrc(playback) ?? "";

  useEffect(() => {
    if (idleClearTimerRef.current !== null) {
      window.clearTimeout(idleClearTimerRef.current);
      idleClearTimerRef.current = null;
    }
    if (artistDebounceTimerRef.current !== null) {
      window.clearTimeout(artistDebounceTimerRef.current);
      artistDebounceTimerRef.current = null;
    }

    if (songMetaIdentity === "") {
      idleClearTimerRef.current = window.setTimeout(() => {
        idleClearTimerRef.current = null;
        void loadTrackAssets(latestPlaybackRef.current);
      }, 1200);
      return () => {
        if (idleClearTimerRef.current !== null) {
          window.clearTimeout(idleClearTimerRef.current);
          idleClearTimerRef.current = null;
        }
      };
    }

    if (!playback.artist.trim()) {
      artistDebounceTimerRef.current = window.setTimeout(() => {
        artistDebounceTimerRef.current = null;
        void loadTrackAssets(latestPlaybackRef.current);
      }, 150);
      return () => {
        if (artistDebounceTimerRef.current !== null) {
          window.clearTimeout(artistDebounceTimerRef.current);
          artistDebounceTimerRef.current = null;
        }
      };
    }

    void loadTrackAssets(playback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songMetaIdentity, loadTrackAssets]);

  // Reset network retry counter on track switch
  useEffect(() => {
    lyricsRetryAttemptRef.current = 0;
  }, [songMetaIdentity]);

  // Automatic Wi-Fi / network recovery for failed lyric fetches (exponential backoff + online listener)
  useEffect(() => {
    if (lyricsRetryTimerRef.current !== null) {
      window.clearTimeout(lyricsRetryTimerRef.current);
      lyricsRetryTimerRef.current = null;
    }

    if (!hasActiveTrack || lyrics?.status !== "error") {
      if (lyrics && lyrics.status !== "error") {
        lyricsRetryAttemptRef.current = 0;
      }
      return;
    }

    const BACKOFF_MS = [3000, 8000, 20000];
    const attemptIdx = Math.min(lyricsRetryAttemptRef.current, BACKOFF_MS.length - 1);
    const delayMs = BACKOFF_MS[attemptIdx];

    lyricsRetryTimerRef.current = window.setTimeout(() => {
      lyricsRetryTimerRef.current = null;
      if (inFlightTrackMetaRef.current) return;
      lyricsRetryAttemptRef.current += 1;
      void loadTrackAssets(latestPlaybackRef.current, true);
    }, delayMs);

    const onOnline = () => {
      if (inFlightTrackMetaRef.current) return;
      lyricsRetryAttemptRef.current = 0;
      void loadTrackAssets(latestPlaybackRef.current, true);
    };
    window.addEventListener("online", onOnline);

    return () => {
      window.removeEventListener("online", onOnline);
      if (lyricsRetryTimerRef.current !== null) {
        window.clearTimeout(lyricsRetryTimerRef.current);
        lyricsRetryTimerRef.current = null;
      }
    };
  }, [hasActiveTrack, lyrics, songMetaIdentity, loadTrackAssets]);

  // Also re-extract palette if artwork arrives slightly after track metadata (e.g. GSMTC thumbnail async load)
  useEffect(() => {
    if (!hasActiveTrack || !artworkIdentity) return;
    const seq = lyricsSeqRef.current;
    const seed = `${playback.trackId}-${playback.title}-${playback.artist}`;
    void extractPaletteFromArtwork(artworkIdentity, seed).then((pal) => {
      if (seq === lyricsSeqRef.current) {
        setPalette(pal);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artworkIdentity, hasActiveTrack]);

  const retryLyrics = useCallback(() => {
    void loadTrackAssets(playback, true);
  }, [loadTrackAssets, playback]);

  const selectLyricsCandidate = useCallback(
    async (candidate: LyricsCandidate) => {
      const seq = ++lyricsSeqRef.current;
      const res = await applyLyricsCandidate({
        trackTitle: playback.title,
        trackArtist: playback.artist,
        candidate,
      });
      if (seq === lyricsSeqRef.current) {
        setLyrics(res);
        if (res.status === "synced") {
          void getTrackOffset({
            sourceName: res.sourceName,
            title: playback.title,
            artist: playback.artist,
            durationMs: playback.durationMs,
          })
            .then((savedOffset) => {
              if (seq === lyricsSeqRef.current) {
                setTrackOffsetMs(savedOffset);
              }
            })
            .catch(() => {});
        } else {
          setTrackOffsetMs(0);
        }
      }
    },
    [playback.title, playback.artist, playback.durationMs]
  );

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void saveSettings(next);
      return next;
    });
  }, []);

  const refreshCacheStats = useCallback(async () => {
    try {
      const stats = await getCacheStats();
      setCacheStats(stats);
    } catch {
      // Ignore stats query errors
    }
  }, []);

  const clearAppCache = useCallback(async () => {
    try {
      clearPaletteCache();
      const stats = await clearCache();
      setCacheStats(stats);
    } catch {
      // Ignore clear errors
    }
  }, []);

  const resetAllAppData = useCallback(async () => {
    try {
      clearPaletteCache();
      const fresh = await resetAppData();
      setSettings(fresh);
      setTrackOffsetMs(0);
      loadedTrackKeyRef.current = "";
      inFlightTrackMetaRef.current = "";
      const stats = await getCacheStats();
      setCacheStats(stats);
    } catch {
      // Ignore reset errors
    }
  }, []);

  const persistCurrentTrackOffset = useCallback((nextOffset: number) => {
    const clamped = Math.max(-10000, Math.min(10000, nextOffset));
    setTrackOffsetMs(clamped);
    const pb = latestPlaybackRef.current;
    const lyr = latestLyricsRef.current;
    if (!isIdlePlayback(pb) && lyr) {
      void saveTrackOffset({
        sourceName: lyr.sourceName,
        title: pb.title,
        artist: pb.artist,
        durationMs: pb.durationMs,
        offsetMs: clamped,
      }).catch(() => {});
    }
  }, []);

  const adjustLyricOffset = useCallback(
    (deltaMs: number) => {
      const current = settingsRef.current.lyricOffsetMs ?? 0;
      const nextOffset = Math.max(-3000, Math.min(3000, current + deltaMs));
      updateSettings({ lyricOffsetMs: nextOffset });
    },
    [updateSettings]
  );

  const resetTrackOffset = useCallback(() => {
    persistCurrentTrackOffset(0);
  }, [persistCurrentTrackOffset]);

  const exportSyncTraceLog = useCallback(() => exportSyncTrace(), []);

  const setVisualMode = useCallback(
    (visualMode: VisualMode) => {
      updateSettings({ visualMode: normalizeVisualMode(visualMode) });
    },
    [updateSettings]
  );

  const toggleCameraAngle = useCallback(() => {
    const nextAngle =
      settingsRef.current.cameraAngle === "orbital" ? "closeup" : "orbital";
    updateSettings({ cameraAngle: nextAngle });
  }, [updateSettings]);

  const toggleTheme = useCallback(() => {
    const nextTheme: ThemeMode = resolvedThemeRef.current === "dark" ? "light" : "dark";
    updateSettings({ theme: nextTheme });
  }, [updateSettings]);

  const toggleAlwaysOnTop = useCallback(() => {
    const next = !settingsRef.current.alwaysOnTop;
    updateSettings({ alwaysOnTop: next });
    void setWindowAlwaysOnTop(next);
  }, [updateSettings]);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      void setWindowFullscreen(next);
      return next;
    });
  }, []);

  const toggleCompactMode = useCallback(() => {
    const nextCompact = !settingsRef.current.compactMode;
    updateSettings({ compactMode: nextCompact });
    if (nextCompact) {
      setIsFullscreen(false);
      void setWindowSize(460, 280);
    } else {
      void setWindowSize(1160, 760);
    }
  }, [updateSettings]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        if (e.key === "Escape" && settingsOpen) {
          setSettingsOpen(false);
        }
        return;
      }

      // Standard desktop Cmd/Ctrl shortcuts (Preferences & Mode switch)
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (e.key === ",") {
          e.preventDefault();
          wakeChrome();
          setSettingsOpen((prev) => !prev);
          return;
        }
        const matched = VISUAL_MODES.find((m) => m.shortcut === e.key);
        if (matched) {
          e.preventDefault();
          wakeChrome();
          setVisualMode(matched.id);
          return;
        }
        return;
      }

      if (e.altKey) return;

      wakeChrome();

      const matchedShortcut = VISUAL_MODES.find((m) => m.shortcut === e.key);
      if (matchedShortcut) {
        setVisualMode(matchedShortcut.id);
        return;
      }

      switch (e.key) {
        case "[":
          e.preventDefault();
          adjustLyricOffset(-50);
          break;
        case "]":
          e.preventDefault();
          adjustLyricOffset(50);
          break;
        case "F11":
          e.preventDefault();
          toggleFullscreen();
          break;
        case "f":
        case "F":
          toggleFullscreen();
          break;
        case "t":
        case "T":
          toggleAlwaysOnTop();
          break;
        case "m":
        case "M":
          toggleCompactMode();
          break;
        case "l":
        case "L":
          toggleTheme();
          break;
        case "c":
        case "C":
          toggleCameraAngle();
          break;
        case "-":
        case "_":
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            adjustLyricOffset(-100);
          }
          break;
        case "=":
        case "+":
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            adjustLyricOffset(100);
          }
          break;
        case "s":
        case "S":
          setSettingsOpen((prev) => !prev);
          break;
        case "Escape":
          if (settingsOpen) {
            setSettingsOpen(false);
          } else if (isFullscreen) {
            toggleFullscreen();
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    adjustLyricOffset,
    isFullscreen,
    setVisualMode,
    settingsOpen,
    toggleAlwaysOnTop,
    toggleCameraAngle,
    toggleCompactMode,
    toggleFullscreen,
    toggleTheme,
    wakeChrome,
  ]);

  const effectiveOffsetMs =
    (settings.lyricOffsetMs ?? 0) +
    trackOffsetMs -
    (settings.audioLatencyMs ?? 0);
  const syncedPositionMs = Math.max(0, positionMs + effectiveOffsetMs);

  return useMemo(
    () => ({
      appReady,
      playback,
      positionMs,
      syncedPositionMs,
      trackOffsetMs,
      effectiveOffsetMs,
      playbackClockRef,
      lyrics,
      lyricsLoading,
      settings,
      cacheStats,
      resolvedTheme,
      palette,
      capabilities,
      settingsOpen,
      setSettingsOpen,
      isIdle,
      isWindowVisible,
      isWindowFocused,
      isMaximized,
      isFullscreen,
      alwaysOnTop: settings.alwaysOnTop,
      osReducedMotion,
      effectiveReducedMotion,
      updateSettings,
      refreshCacheStats,
      clearAppCache,
      resetAllAppData,
      adjustLyricOffset,
      resetTrackOffset,
      exportSyncTraceLog,
      setVisualMode,
      toggleCameraAngle,
      toggleTheme,
      toggleAlwaysOnTop,
      toggleFullscreen,
      toggleCompactMode,
      retryLyrics,
      selectLyricsCandidate,
      wakeChrome,
    }),
    [
      appReady,
      playback,
      positionMs,
      syncedPositionMs,
      trackOffsetMs,
      effectiveOffsetMs,
      lyrics,
      lyricsLoading,
      settings,
      cacheStats,
      resolvedTheme,
      palette,
      capabilities,
      settingsOpen,
      isIdle,
      isWindowVisible,
      isWindowFocused,
      isMaximized,
      isFullscreen,
      osReducedMotion,
      effectiveReducedMotion,
      updateSettings,
      refreshCacheStats,
      clearAppCache,
      resetAllAppData,
      adjustLyricOffset,
      resetTrackOffset,
      exportSyncTraceLog,
      setVisualMode,
      toggleCameraAngle,
      toggleTheme,
      toggleAlwaysOnTop,
      toggleFullscreen,
      toggleCompactMode,
      retryLyrics,
      selectLyricsCandidate,
      wakeChrome,
    ]
  );
}
