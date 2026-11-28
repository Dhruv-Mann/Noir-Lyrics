import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_PALETTE,
  extractPaletteFromArtwork,
  rgbTupleString,
} from "../lib/colorExtract";
import { cycleVisualMode, normalizeVisualMode, VISUAL_MODES } from "../lib/modes";
import {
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
  LyricsResult,
  PlaybackState,
  PlatformCapabilities,
  PreferSource,
  ResolvedTheme,
  SpotifyStatus,
  ThemeMode,
  VisualMode,
} from "../types/verse";

const IDLE_TIMEOUT_MS = 3200;
const POLL_INTERVAL_MS = 650;

export interface VerseSession {
  playback: PlaybackState;
  positionMs: number;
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

  const anchorPosRef = useRef<number>(0);
  const anchorPerfRef = useRef<number>(performance.now());
  const activeTrackKeyRef = useRef<string>("");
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

  const applyPlaybackState = useCallback((next: PlaybackState, forceSnap = false) => {
    setPlayback(next);
    const nowPerf = performance.now();
    const hasTrack = !isIdlePlayback(next);
    const nextTrackKey = hasTrack
      ? `${next.trackId}::${next.title}::${next.artist}`
      : "";
    const trackChanged = nextTrackKey !== activeTrackKeyRef.current;

    const currentEstimated = next.isPlaying
      ? anchorPosRef.current + (nowPerf - anchorPerfRef.current)
      : anchorPosRef.current;
    const drift = Math.abs(next.positionMs - currentEstimated);

    if (forceSnap || trackChanged || !next.isPlaying || drift > 480) {
      anchorPosRef.current = next.positionMs;
      anchorPerfRef.current = nowPerf;
      setPositionMs(next.positionMs);
    }
  }, []);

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
        applyPlaybackState(initialPlayback, true);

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
    const poll = async () => {
      try {
        const next = await getPlaybackState();
        if (active) applyPlaybackState(next);
      } catch {
        // Ignore transient poll hiccups
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isWindowVisible, applyPlaybackState]);

  const hasActiveTrack = !isIdlePlayback(playback);

  useEffect(() => {
    if (!playback.isPlaying || !isWindowVisible || !hasActiveTrack) {
      return;
    }
    anchorPosRef.current = positionMs;
    anchorPerfRef.current = performance.now();

    let rafId = 0;
    const duration = playback.durationMs || Number.MAX_SAFE_INTEGER;

    const tick = (now: number) => {
      const elapsed = Math.max(0, now - anchorPerfRef.current);
      const nextPos = Math.min(duration, anchorPosRef.current + elapsed);
      setPositionMs(nextPos);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback.isPlaying, isWindowVisible, hasActiveTrack, playback.trackId]);

  const loadTrackAssets = useCallback(async (pb: PlaybackState) => {
    if (isIdlePlayback(pb)) {
      activeTrackKeyRef.current = "";
      setLyrics(null);
      setLyricsLoading(false);
      setPalette(DEFAULT_PALETTE);
      return;
    }

    const key = `${pb.trackId}::${pb.title}::${pb.artist}`;
    activeTrackKeyRef.current = key;
    const seq = ++lyricsSeqRef.current;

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
      });
      if (seq === lyricsSeqRef.current) {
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
    void loadTrackAssets(playback);
  }, [loadTrackAssets, playback]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void saveSettings(next);
      return next;
    });
  }, []);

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

  return useMemo(
    () => ({
      playback,
      positionMs,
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
      wakeChrome,
    }),
    [
      playback,
      positionMs,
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
      wakeChrome,
    ]
  );
}
