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
  controlDemoPlayback,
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
  isWindowFullscreen,
  isWindowMaximized,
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
  DemoControlAction,
  LyricsCandidate,
  LyricsResult,
  PlaybackClock,
  PlaybackPlayState,
  PlaybackState,
  PlatformCapabilities,
  PreferSource,
  ResolvedTheme,
  SpotifyStatus,
  ThemeMode,
  VisualMode,
} from "../types/verse";

const IDLE_TIMEOUT_MS = 3200;
const POLL_INTERVAL_MS = 220;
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
  toggleTheme: () => void;
  toggleAlwaysOnTop: () => void;
  toggleFullscreen: () => void;
  toggleCompactMode: () => void;
  demoControl: (action: DemoControlAction, valueMs?: number, trackIndex?: number) => Promise<void>;
  changePreferSource: (source: PreferSource) => Promise<void>;
  connectSpotify: (clientId: string) => Promise<void>;
  disconnectSpotifyAuth: () => Promise<void>;
  retryLyrics: () => void;
  selectLyricsCandidate: (candidate: LyricsCandidate) => Promise<void>;
  wakeChrome: () => void;
}

const INITIAL_PLAYBACK: PlaybackState = {
  source: "demo",
  isPlaying: false,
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
  demoTrackIndex: 0,
  demoTrackCount: 3,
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
  const activeTrackKeyRef = useRef<string>("");
  const activeSongMetaRef = useRef<string>("");
  const loadedTrackKeyRef = useRef<string>("");
  const backwardRegressionStreakRef = useRef<number>(0);
  const blockedRegressionsTotalRef = useRef<number>(0);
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

      setPlayback(next);
      const nowPerf = performance.now();
      const rttMs = reqStartPerf !== undefined ? Math.max(0, nowPerf - reqStartPerf) : 0;
      const sampleAgeMs = Math.min(50, next.sampleAgeMs ?? 0);
      // Spotify already compensates HTTP RTT/2 in Rust; local IPC splits local COM/IPC latency
      const anchorPerf =
        reqStartPerf !== undefined && next.source !== "spotify" && next.source !== "demo"
          ? nowPerf - sampleAgeMs - Math.min(25, rttMs * 0.5)
          : nowPerf - sampleAgeMs;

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

      // Explicit state transitions (new song, forced control action, pause, resume, buffering)
      const stateTransition =
        forceSnap ||
        (trackChanged && !sameSong) ||
        clock.status !== nextStatus ||
        clock.isPlaying !== nextIsPlaying;

      if (stateTransition) {
        backwardRegressionStreakRef.current = 0;
        playbackClockRef.current = {
          basePosMs: next.positionMs,
          anchorPerfMs: anchorPerf,
          durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
          isPlaying: nextIsPlaying,
          status: nextStatus,
          songMetaKey: nextSongMeta,
          seq: clock.seq + 1,
        };
        setPositionMs(next.positionMs);
        return;
      }

      if (!nextIsPlaying) {
        // While paused or buffering, reflect explicit scrubs directly.
        if (absDrift > 50) {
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

      // Continuous forward playback on the same song: enforce strict monotonicity!
      if (delta < -90) {
        if (Math.abs(delta) >= 2200) {
          // Genuine backward seek / song restart (>= 2.2s drop)
          console.info(
            `[VERSE][SYNC] Explicit backward seek: ${Math.round(predictedNow)}ms -> ${next.positionMs}ms`
          );
          backwardRegressionStreakRef.current = 0;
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

        // Unexplained sub-2.2s backward timestamp glitch (e.g. ~0.5s GSMTC quantization / startup pulse):
        // Block backward jump and log for diagnostics.
        backwardRegressionStreakRef.current += 1;
        blockedRegressionsTotalRef.current += 1;
        console.warn(
          `[VERSE][SYNC] Blocked backward jump (${Math.round(delta)}ms, streak=${backwardRegressionStreakRef.current}, predicted=${Math.round(predictedNow)}ms, reported=${next.positionMs}ms)`
        );
        return;
      }

      backwardRegressionStreakRef.current = 0;

      if (absDrift > 220) {
        // Large forward jump (forward seek) -> snap monotonically forward.
        playbackClockRef.current = {
          ...clock,
          basePosMs: Math.max(predictedNow, next.positionMs),
          anchorPerfMs: anchorPerf,
          durationMs: next.durationMs || Number.MAX_SAFE_INTEGER,
          seq: clock.seq + 1,
        };
        setPositionMs(playbackClockRef.current.basePosMs);
      } else if (delta > 30) {
        // Smooth monotonic forward PLL catch-up (never jumps backwards)
        const nudged = predictedNow + delta * 0.35;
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
    let unlistenSpotify: (() => void) | null = null;
    let unlistenTheme: (() => void) | null = null;
    let unlistenResize: (() => void) | null = null;
    let unlistenFocus: (() => void) | null = null;

    const onBrowserFocus = () => setIsWindowFocused(true);
    const onBrowserBlur = () => setIsWindowFocused(false);
    window.addEventListener("focus", onBrowserFocus);
    window.addEventListener("blur", onBrowserBlur);

    async function init() {
      try {
        const [loadedSettings, status, caps, initialPlayback, initialOsTheme, initialMax] =
          await Promise.all([
            getSettings(),
            getSpotifyStatus(),
            getPlatformCapabilities(),
            getPlaybackState(),
            getSystemTheme(),
            isWindowMaximized(),
          ]);
        if (cancelled) return;
        setSettings(loadedSettings);
        setSpotifyStatus(status);
        setCapabilities(caps);
        setOsTheme(initialOsTheme);
        setIsMaximized(initialMax);
        const mySeq = ++pollSeqRef.current;
    applyPlaybackState(initialPlayback, true, undefined, mySeq);

        if (loadedSettings.alwaysOnTop) {
          void setWindowAlwaysOnTop(true);
        }
        if (loadedSettings.compactMode) {
          void setWindowSize(460, 280);
        }

        unlistenSpotify = await listenSpotifyStatusChanged((nextStatus) => {
          if (!cancelled) {
            setSpotifyStatus(nextStatus);
            void getPlaybackState().then((pb) => applyPlaybackState(pb, true));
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
      window.removeEventListener("focus", onBrowserFocus);
      window.removeEventListener("blur", onBrowserBlur);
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

    // Sequential non-overlapping poll loop with sequence numbers so stale IPC replies cannot overwrite newer state.
    const scheduleNext = () => {
      if (!active) return;
      timeoutId = window.setTimeout(() => {
        void runPoll();
      }, POLL_INTERVAL_MS);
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
    if (!forceRefresh && loadedTrackKeyRef.current === metaKey && metaKey !== "") {
      activeTrackKeyRef.current = key;
      activeSongMetaRef.current = metaKey;
      return;
    }

    const isNewSong = !forceRefresh && loadedTrackKeyRef.current !== metaKey;
    activeTrackKeyRef.current = key;
    activeSongMetaRef.current = metaKey;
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
    }
  }, []);

  const trackIdentity = hasActiveTrack
    ? `${playback.trackId}::${playback.title}::${playback.artist}`
    : "";

  const artworkIdentity = getArtworkSrc(playback) ?? "";

  useEffect(() => {
    void loadTrackAssets(playback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackIdentity, loadTrackAssets]);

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

  const demoControl = useCallback(
    async (action: DemoControlAction, valueMs?: number, trackIndex?: number) => {
      const next = await controlDemoPlayback(action, valueMs, trackIndex);
      applyPlaybackState(next, true);
    },
    [applyPlaybackState]
  );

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
        case " ":
          e.preventDefault();
          if (playback.source === "demo") {
            void demoControl("toggle");
          }
          break;
        case "ArrowLeft":
        case "p":
        case "P":
          if (playback.source === "demo") {
            e.preventDefault();
            void demoControl("prev");
          }
          break;
        case "ArrowRight":
        case "n":
        case "N":
          if (playback.source === "demo") {
            e.preventDefault();
            void demoControl("next");
          }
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
    demoControl,
    isFullscreen,
    playback.source,
    setVisualMode,
    settingsOpen,
    toggleAlwaysOnTop,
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
      toggleTheme,
      toggleAlwaysOnTop,
      toggleFullscreen,
      toggleCompactMode,
      demoControl,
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
      toggleTheme,
      toggleAlwaysOnTop,
      toggleFullscreen,
      toggleCompactMode,
      demoControl,
      changePreferSource,
      connectSpotify,
      disconnectSpotifyAuth,
      retryLyrics,
      selectLyricsCandidate,
      wakeChrome,
    ]
  );
}
