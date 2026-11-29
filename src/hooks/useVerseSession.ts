import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_PALETTE,
  extractPaletteFromArtwork,
  rgbTupleString,
} from "../lib/colorExtract";
import { samplePlaybackClockMs } from "../lib/lyricSync";
import { cycleVisualMode, normalizeVisualMode, VISUAL_MODES } from "../lib/modes";
import {
  applyLyricsCandidate,
  DEFAULT_SETTINGS,
  disconnectSpotify,
  fetchLyrics,
  getArtworkSrc,
  getPlaybackState,
  getPlatformCapabilities,
  getSettings,
  getSpotifyStatus,
  getSystemTheme,
  isIdlePlayback,
  isTauriRuntime,
  isWindowFullscreen,
  isWindowMaximized,
  listenPlaybackStateChanged,
  listenSpotifyStatusChanged,
  listenSystemThemeChanged,
  listenWindowFocusChanged,
  listenWindowResized,
  saveSettings,
  setPlaybackSource,
  setWindowAlwaysOnTop,
  setWindowFullscreen,
  setWindowSize,
  startSpotifyAuth,
} from "../lib/tauri";
import type {
  AppSettings,
  ColorPalette,
  LyricsCandidate,
  LyricsResult,
  PlaybackClock,
  PlaybackPlayState,
  PlaybackSource,
  PlaybackState,
  PlatformCapabilities,
  PreferSource,
  ResolvedTheme,
  SpotifyStatus,
  ThemeMode,
  VisualMode,
} from "../types/verse";

const IDLE_TIMEOUT_MS = 3200;
const POLL_INTERVAL_MS = 450;
const BACKUP_POLL_INTERVAL_MS = 2000;
const UI_PROGRESS_TICK_MS = 100;

export interface VerseSession {
  playback: PlaybackState;
  positionMs: number;
  syncedPositionMs: number;
  playbackClockRef: React.MutableRefObject<PlaybackClock>;
  lyrics: LyricsResult | null;
  lyricsLoading: boolean;
  settings: AppSettings;
  resolvedTheme: ResolvedTheme;
  palette: ColorPalette;
  spotifyStatus: SpotifyStatus;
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
  adjustLyricOffset: (deltaMs: number) => void;
  setVisualMode: (mode: VisualMode) => void;
  toggleCameraAngle: () => void;
  toggleTheme: () => void;
  toggleAlwaysOnTop: () => void;
  toggleFullscreen: () => void;
  toggleCompactMode: () => void;
  changePreferSource: (source: PreferSource) => Promise<void>;
  connectSpotify: (clientId: string) => Promise<void>;
  disconnectSpotifyAuth: () => Promise<void>;
  retryLyrics: () => void;
  selectLyricsCandidate: (candidate: LyricsCandidate) => Promise<void>;
  wakeChrome: () => void;
}

const INITIAL_PLAYBACK: PlaybackState = {
  source: "systemMedia",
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

export function useVerseSession(): VerseSession {
  const [playback, setPlayback] = useState<PlaybackState>(INITIAL_PLAYBACK);
  const [positionMs, setPositionMs] = useState<number>(0);
  const [lyrics, setLyrics] = useState<LyricsResult | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState<boolean>(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [palette, setPalette] = useState<ColorPalette>(DEFAULT_PALETTE);
  const [spotifyStatus, setSpotifyStatus] = useState<SpotifyStatus>({
    configured: false,
    connected: false,
    expiresAtUnix: null,
    lastError: null,
    redirectUri: "http://127.0.0.1:43821/callback",
  });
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
  const playbackSourceRef = useRef<PlaybackSource>(INITIAL_PLAYBACK.source);
  const latestPlaybackRef = useRef<PlaybackState>(INITIAL_PLAYBACK);
  latestPlaybackRef.current = playback;
  const activeTrackKeyRef = useRef<string>("");
  const activeSongMetaRef = useRef<string>("");
  const loadedTrackKeyRef = useRef<string>("");
  const inFlightTrackMetaRef = useRef<string>("");
  const blockedRegressionsTotalRef = useRef<number>(0);
  const idleClearTimerRef = useRef<number | null>(null);
  const artistDebounceTimerRef = useRef<number | null>(null);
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
    root.style.setProperty("--verse-dominant-rgb", rgbTupleString(palette.dominant));
    root.style.setProperty("--verse-accent-rgb", rgbTupleString(palette.accent));
    root.style.setProperty("--verse-glow-rgb", rgbTupleString(palette.glow));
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
          : reqStartPerf !== undefined && next.source !== "spotify"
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

      playbackSourceRef.current = next.source;
      setPlayback(next);

      const clock = playbackClockRef.current;
      const trackChanged = nextTrackKey !== activeTrackKeyRef.current;
      const sameSong = hasTrack && nextSongMeta !== "" && nextSongMeta === clock.songMetaKey;
      const predictedNow = samplePlaybackClockMs(clock, anchorPerf);
      const delta = next.positionMs - predictedNow;
      const absDrift = Math.abs(delta);

      // Update dev/verification telemetry without cluttering UI
      if (typeof window !== "undefined") {
        (window as unknown as Record<string, unknown>).__VERSE_SYNC_TELEMETRY__ = {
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
      // Rust owns startup calibration, Wi-Fi buffering hold, and backward-seek confirmation.
      if (delta < -90) {
        if (delta < -3000) {
          // Safety fallback for non-Windows platforms on large unflagged backward seeks
          playbackClockRef.current = {
            ...clock,
            basePosMs: next.positionMs,
            anchorPerfMs: anchorPerf,
            durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
            seq: clock.seq + 1,
          };
          setPositionMs(next.positionMs);
          return;
        }
        // Ignore routine negative GSMTC quantization jitter unconditionally
        blockedRegressionsTotalRef.current += 1;
        return;
      }

      if (delta > 120) {
        playbackClockRef.current = {
          ...clock,
          basePosMs: next.positionMs,
          anchorPerfMs: anchorPerf,
          durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
          seq: clock.seq + 1,
        };
        setPositionMs(next.positionMs);
      } else if (delta > 25) {
        const nudged = predictedNow + delta * 0.65;
        playbackClockRef.current = {
          ...clock,
          basePosMs: nudged,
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
    let unlistenSpotify: (() => void) | null = null;
    let unlistenTheme: (() => void) | null = null;
    let unlistenResize: (() => void) | null = null;
    let unlistenFocus: (() => void) | null = null;
    let resizeSyncTimer: number | null = null;

    const triggerImmediateSync = (snap = false) => {
      const reqStarted = performance.now();
      const mySeq = ++pollSeqRef.current;
      void getPlaybackState()
        .then((pb) => {
          if (!cancelled) applyPlaybackState(pb, snap, reqStarted, mySeq);
        })
        .catch(() => {
          // Ignore transient sync error on focus/resize
        });
    };

    const onVisibilitySnap = () => {
      if (document.visibilityState === "visible") {
        // Gentle non-destructive sync check only after returning from hidden/minimized state
        void getPlaybackState()
          .then((pb) => {
            if (!cancelled) applyPlaybackState(pb, false);
          })
          .catch(() => {});
      }
    };
    const onBrowserFocus = () => setIsWindowFocused(true);
    const onBrowserBlur = () => setIsWindowFocused(false);
    document.addEventListener("visibilitychange", onVisibilitySnap);
    window.addEventListener("focus", onBrowserFocus);
    window.addEventListener("blur", onBrowserBlur);

    async function init() {
      try {
        const [
          loadedSettings,
          status,
          caps,
          initialPlayback,
          initialOsTheme,
          initialMax,
          initialFullscreen,
        ] = await Promise.all([
          getSettings(),
          getSpotifyStatus(),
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
        setSpotifyStatus(status);
        setCapabilities(caps);
        setOsTheme(initialOsTheme);
        setIsMaximized(initialMax);
        setIsFullscreen(inTauri ? true : initialFullscreen);
        const mySeq = ++pollSeqRef.current;
        applyPlaybackState(initialPlayback, true, undefined, mySeq);

        if (startupSettings.alwaysOnTop) {
          void setWindowAlwaysOnTop(true);
        }
        if (inTauri) {
          if (!initialFullscreen) {
            void setWindowFullscreen(true);
          }
        } else if (startupSettings.compactMode) {
          void setWindowSize(460, 280);
        }

        // Permanent Rust push-event stream (stays synced while minimized, unfocused, or resizing)
        unlistenPlayback = await listenPlaybackStateChanged((pb) => {
          if (!cancelled) {
            applyPlaybackState(pb, false);
          }
        });

        unlistenSpotify = await listenSpotifyStatusChanged((nextStatus) => {
          if (!cancelled) {
            setSpotifyStatus(nextStatus);
            triggerImmediateSync(true);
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
          if (!cancelled) setIsWindowFocused(focused);
        });
      } catch (err) {
        console.warn("Initialization error:", err);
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
      if (unlistenSpotify) unlistenSpotify();
      if (unlistenTheme) unlistenTheme();
      if (unlistenResize) unlistenResize();
      if (unlistenFocus) unlistenFocus();
    };
  }, [applyPlaybackState]);

  useEffect(() => {
    if (!isWindowVisible) return;
    let active = true;
    let timeoutId: number | null = null;

    // Sequential backup poll: 2000ms when Tauri WinRT push events drive local players (non-Spotify),
    // or 450ms when Spotify PKCE or browser preview relies on polling.
    const scheduleNext = () => {
      if (!active) return;
      const intervalMs =
        isTauriRuntime() && playbackSourceRef.current !== "spotify"
          ? BACKUP_POLL_INTERVAL_MS
          : POLL_INTERVAL_MS;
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
        loadedTrackKeyRef.current = metaKey;
        setLyrics(res);
        setLyricsLoading(false);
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
      }
    },
    [playback.title, playback.artist]
  );

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void saveSettings(next);
      return next;
    });
  }, []);

  const adjustLyricOffset = useCallback(
    (deltaMs: number) => {
      const current = settingsRef.current.lyricOffsetMs ?? 0;
      const nextOffset = Math.max(-5000, Math.min(5000, current + deltaMs));
      updateSettings({ lyricOffsetMs: nextOffset });
    },
    [updateSettings]
  );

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

  const changePreferSource = useCallback(
    async (preferSource: PreferSource) => {
      updateSettings({ preferSource });
      try {
        const next = await setPlaybackSource(preferSource);
        applyPlaybackState(next, true);
      } catch (err) {
        console.warn("setPlaybackSource error:", err);
      }
    },
    [updateSettings, applyPlaybackState]
  );

  const connectSpotify = useCallback(
    async (clientId: string) => {
      updateSettings({ spotifyClientId: clientId });
      const status = await startSpotifyAuth(clientId);
      setSpotifyStatus(status);
      const next = await getPlaybackState();
      applyPlaybackState(next, true);
    },
    [updateSettings, applyPlaybackState]
  );

  const disconnectSpotifyAuth = useCallback(async () => {
    const status = await disconnectSpotify();
    setSpotifyStatus(status);
    const next = await getPlaybackState();
    applyPlaybackState(next, true);
  }, [applyPlaybackState]);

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
          setVisualMode(cycleVisualMode(settingsRef.current.visualMode, -1));
          break;
        case "]":
          setVisualMode(cycleVisualMode(settingsRef.current.visualMode, 1));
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

  const syncedPositionMs = Math.max(0, positionMs + (settings.lyricOffsetMs ?? 0));

  return useMemo(
    () => ({
      playback,
      positionMs,
      syncedPositionMs,
      playbackClockRef,
      lyrics,
      lyricsLoading,
      settings,
      resolvedTheme,
      palette,
      spotifyStatus,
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
      adjustLyricOffset,
      setVisualMode,
      toggleCameraAngle,
      toggleTheme,
      toggleAlwaysOnTop,
      toggleFullscreen,
      toggleCompactMode,
      changePreferSource,
      connectSpotify,
      disconnectSpotifyAuth,
      retryLyrics,
      selectLyricsCandidate,
      wakeChrome,
    }),
    [
      playback,
      positionMs,
      syncedPositionMs,
      lyrics,
      lyricsLoading,
      settings,
      resolvedTheme,
      palette,
      spotifyStatus,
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
      adjustLyricOffset,
      setVisualMode,
      toggleCameraAngle,
      toggleTheme,
      toggleAlwaysOnTop,
      toggleFullscreen,
      toggleCompactMode,
      changePreferSource,
      connectSpotify,
      disconnectSpotifyAuth,
      retryLyrics,
      selectLyricsCandidate,
      wakeChrome,
    ]
  );
}
