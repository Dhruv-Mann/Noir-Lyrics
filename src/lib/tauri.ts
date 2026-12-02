import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { normalizeVisualMode } from "./modes";
import type {
  AppSettings,
  CacheStats,
  CameraAngle,
  CinematicIntensity,
  LyricsCandidate,
  LyricsResult,
  PlaybackState,
  PlatformCapabilities,
  ResolvedTheme,
} from "../types/noirLyrics";

export const DEFAULT_SETTINGS: AppSettings = {
  visualMode: "neural",
  cameraAngle: "closeup",
  theme: "dark",
  animationIntensity: 1.0,
  cinematicIntensity: "medium",
  particleIntensity: 0.75,
  visualEffectsEnabled: true,
  reducedMotion: false,
  alwaysOnTop: false,
  compactMode: false,
  showWordSync: true,
  fontScale: 1.0,
  lyricOffsetMs: 0,
  audioLatencyMs: 0,
  startWithWindows: false,
  onboardingCompleted: false,
};

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export function getArtworkSrc(playback: Pick<PlaybackState, "artworkBase64" | "artworkUrl">): string | null {
  return playback.artworkBase64 || playback.artworkUrl || null;
}

export function isIdlePlayback(playback: PlaybackState): boolean {
  return !playback.trackId || playback.trackId.startsWith("idle:");
}

// ---------------------------------------------------------------------------
// Window Controls (Tauri v2 with graceful browser preview fallback)
// ---------------------------------------------------------------------------

export async function setWindowAlwaysOnTop(alwaysOnTop: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setAlwaysOnTop(alwaysOnTop);
  } catch (err) {
    console.warn("setAlwaysOnTop failed:", err);
  }
}

export async function setWindowFullscreen(fullscreen: boolean): Promise<void> {
  if (!isTauriRuntime()) {
    try {
      if (fullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!fullscreen && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Browser fullscreen may require direct user gesture
    }
    return;
  }
  try {
    await getCurrentWindow().setFullscreen(fullscreen);
  } catch (err) {
    console.warn("setFullscreen failed:", err);
  }
}

export async function isWindowFullscreen(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return Boolean(document.fullscreenElement);
  }
  try {
    return await getCurrentWindow().isFullscreen();
  } catch {
    return false;
  }
}

export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().startDragging();
  } catch {
    // Ignore drag errors
  }
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().minimize();
  } catch (err) {
    console.warn("minimize failed:", err);
  }
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return await win.isMaximized();
  } catch (err) {
    console.warn("toggleMaximize failed:", err);
    return false;
  }
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().close();
  } catch (err) {
    console.warn("close failed:", err);
  }
}

export async function setWindowSize(width: number, height: number): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const win = getCurrentWindow();
    const isFs = await win.isFullscreen();
    if (isFs) {
      await win.setFullscreen(false);
    }
    await win.setSize(new LogicalSize(width, height));
  } catch (err) {
    console.warn("setSize failed:", err);
  }
}

export async function isWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

export async function getSystemTheme(): Promise<ResolvedTheme> {
  if (isTauriRuntime()) {
    try {
      const t = await getCurrentWindow().theme();
      if (t === "light" || t === "dark") return t;
    } catch {
      // Fallback to CSS media query
    }
  }
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  return "dark";
}

export async function listenSystemThemeChanged(
  callback: (theme: ResolvedTheme) => void
): Promise<() => void> {
  const cleanups: (() => void)[] = [];

  if (isTauriRuntime()) {
    try {
      const unlisten = await getCurrentWindow().onThemeChanged(({ payload }) => {
        if (payload === "light" || payload === "dark") {
          callback(payload);
        }
      });
      cleanups.push(unlisten);
    } catch {
      // Fallback to matchMedia below
    }
  }

  if (typeof window !== "undefined" && window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (e: MediaQueryListEvent) => {
      callback(e.matches ? "light" : "dark");
    };
    mq.addEventListener("change", onChange);
    cleanups.push(() => mq.removeEventListener("change", onChange));
  }

  return () => {
    cleanups.forEach((fn) => fn());
  };
}

export async function listenWindowResized(
  callback: () => void
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await getCurrentWindow().onResized(() => callback());
  } catch {
    return null;
  }
}

export async function listenWindowFocusChanged(
  callback: (focused: boolean) => void
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await getCurrentWindow().onFocusChanged(({ payload }) => {
      callback(payload);
    });
  } catch {
    return null;
  }
}

export async function listenPlaybackStateChanged(
  callback: (state: PlaybackState) => void
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await listen<PlaybackState>("playback-state", (event) => {
      callback(event.payload);
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Browser Preview Idle Fallback (Desktop features require Tauri runtime)
// ---------------------------------------------------------------------------

const PREVIEW_SETTINGS_KEY = "noir-lyrics.preview.settings.v1";
const LEGACY_PREVIEW_SETTINGS_KEY = "verse.preview.settings.v1";

function getPreviewPlaybackState(): PlaybackState {
  return {
    source: "appleMusic",
    isPlaying: false,
    playbackStatus: "idle",
    trackId: "idle:appleMusic",
    title: "Waiting for Apple Music",
    artist: "Apple Music",
    album: null,
    durationMs: 0,
    positionMs: 0,
    sampleAgeMs: 0,
    artworkUrl: null,
    artworkBase64: null,
    timestampUnixMs: Date.now(),
    sourceApp: "Apple Music",
    statusMessage: "Launch the Noir-Lyrics desktop app and play a song in Apple Music to visualize lyrics.",
  };
}

// ---------------------------------------------------------------------------
// Typed IPC Commands
// ---------------------------------------------------------------------------

export async function getPlaybackState(): Promise<PlaybackState> {
  if (!isTauriRuntime()) {
    return getPreviewPlaybackState();
  }
  return invoke<PlaybackState>("get_playback_state");
}

export async function fetchLyrics(params: {
  title: string;
  artist: string;
  album?: string | null;
  durationMs?: number;
  forceRefresh?: boolean;
}): Promise<LyricsResult> {
  if (!isTauriRuntime()) {
    return {
      status: "notFound",
      sourceName: "Preview",
      trackTitle: params.title,
      artistName: params.artist,
      syncedLines: [],
      plainLines: [],
      message: null,
      fromCache: false,
      matchedDurationMs: null,
      durationDiffMs: null,
      lowConfidence: false,
    };
  }
  return invoke<LyricsResult>("fetch_lyrics", {
    title: params.title,
    artist: params.artist,
    album: params.album ?? null,
    durationMs: params.durationMs ?? null,
    forceRefresh: params.forceRefresh ?? false,
  });
}

export async function searchLyricsCandidates(
  query: string,
  durationMs?: number
): Promise<LyricsCandidate[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<LyricsCandidate[]>("search_lyrics", {
    query,
    durationMs: durationMs ?? null,
  });
}

export async function applyLyricsCandidate(params: {
  trackTitle: string;
  trackArtist: string;
  candidate: LyricsCandidate;
}): Promise<LyricsResult> {
  if (!isTauriRuntime()) {
    return {
      status: "notFound",
      sourceName: "Preview",
      trackTitle: params.trackTitle,
      artistName: params.trackArtist,
      syncedLines: [],
      plainLines: [],
      message: null,
      fromCache: false,
      matchedDurationMs: null,
      durationDiffMs: null,
      lowConfidence: false,
    };
  }
  return invoke<LyricsResult>("apply_lyrics_candidate", {
    trackTitle: params.trackTitle,
    trackArtist: params.trackArtist,
    candidate: params.candidate,
  });
}

const STUDIO_FX_KEY = "noir-lyrics.studio.fx.v1";
const LEGACY_STUDIO_FX_KEY = "verse.studio.fx.v1";

interface StudioFxPrefs {
  cameraAngle: CameraAngle;
  cinematicIntensity: CinematicIntensity;
  particleIntensity: number;
  visualEffectsEnabled: boolean;
}

function loadStudioFxPrefs(): Partial<StudioFxPrefs> {
  try {
    const raw =
      localStorage.getItem(STUDIO_FX_KEY) ??
      localStorage.getItem(LEGACY_STUDIO_FX_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<StudioFxPrefs>;
  } catch {
    return {};
  }
}

function saveStudioFxPrefs(prefs: StudioFxPrefs): void {
  try {
    localStorage.setItem(STUDIO_FX_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

export async function getSettings(): Promise<AppSettings> {
  const fx = loadStudioFxPrefs();
  if (!isTauriRuntime()) {
    try {
      const raw =
        localStorage.getItem(PREVIEW_SETTINGS_KEY) ??
        localStorage.getItem(LEGACY_PREVIEW_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppSettings>;
        return {
          ...DEFAULT_SETTINGS,
          ...parsed,
          ...fx,
          visualMode: normalizeVisualMode(parsed.visualMode),
        };
      }
    } catch {
      // Ignore storage errors
    }
    return { ...DEFAULT_SETTINGS, ...fx };
  }
  const loaded = await invoke<AppSettings>("get_settings");
  return {
    ...DEFAULT_SETTINGS,
    ...loaded,
    ...fx,
    visualMode: normalizeVisualMode(loaded.visualMode),
  };
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  const normalized: AppSettings = {
    ...settings,
    visualMode: normalizeVisualMode(settings.visualMode),
  };
  saveStudioFxPrefs({
    cameraAngle: normalized.cameraAngle,
    cinematicIntensity: normalized.cinematicIntensity,
    particleIntensity: normalized.particleIntensity,
    visualEffectsEnabled: normalized.visualEffectsEnabled,
  });

  if (!isTauriRuntime()) {
    try {
      localStorage.setItem(PREVIEW_SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage errors
    }
    return normalized;
  }
  const saved = await invoke<AppSettings>("save_settings", { settings: normalized });
  return {
    ...normalized,
    ...saved,
    visualMode: normalizeVisualMode(saved.visualMode),
    cameraAngle: normalized.cameraAngle,
    cinematicIntensity: normalized.cinematicIntensity,
    particleIntensity: normalized.particleIntensity,
    visualEffectsEnabled: normalized.visualEffectsEnabled,
  };
}

const TRACK_OFFSET_PREVIEW_PREFIX = "noir-lyrics.track_offset.v1:";

function buildTrackOffsetPreviewKey(
  sourceName: string,
  title: string,
  artist: string,
  durationMs?: number | null
): string {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const durSec = durationMs && durationMs > 0 ? Math.round(durationMs / 1000) : 0;
  return `${TRACK_OFFSET_PREVIEW_PREFIX}${norm(sourceName)}::${norm(artist)}::${norm(title)}::${durSec}`;
}

export async function getTrackOffset(params: {
  sourceName: string;
  title: string;
  artist: string;
  durationMs?: number | null;
}): Promise<number> {
  if (!isTauriRuntime()) {
    try {
      const raw = localStorage.getItem(
        buildTrackOffsetPreviewKey(params.sourceName, params.title, params.artist, params.durationMs)
      );
      return raw ? parseInt(raw, 10) || 0 : 0;
    } catch {
      return 0;
    }
  }
  return invoke<number>("get_track_offset", {
    sourceName: params.sourceName,
    title: params.title,
    artist: params.artist,
    durationMs: params.durationMs ?? null,
  });
}

export async function saveTrackOffset(params: {
  sourceName: string;
  title: string;
  artist: string;
  durationMs?: number | null;
  offsetMs: number;
}): Promise<number> {
  const clamped = Math.max(-10000, Math.min(10000, Math.round(params.offsetMs)));
  if (!isTauriRuntime()) {
    try {
      const key = buildTrackOffsetPreviewKey(
        params.sourceName,
        params.title,
        params.artist,
        params.durationMs
      );
      if (clamped === 0) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, String(clamped));
      }
    } catch {
      // Ignore storage errors
    }
    return clamped;
  }
  return invoke<number>("save_track_offset", {
    sourceName: params.sourceName,
    title: params.title,
    artist: params.artist,
    durationMs: params.durationMs ?? null,
    offsetMs: clamped,
  });
}

export async function exportSyncTrace(): Promise<string> {
  if (!isTauriRuntime()) {
    return "Unavailable in browser preview (desktop runtime only)";
  }
  return invoke<string>("export_sync_trace");
}

export async function openLogsFolder(): Promise<string> {
  if (!isTauriRuntime()) {
    return "Unavailable in browser preview (desktop runtime only)";
  }
  return invoke<string>("open_logs_folder");
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await openUrl(url);
}

export async function markWindowReady(frontendReadyMs?: number): Promise<number> {
  if (!isTauriRuntime()) {
    return frontendReadyMs ?? 0;
  }
  return invoke<number>("mark_window_ready", {
    frontendReadyMs: frontendReadyMs ?? null,
  });
}

export async function getCacheStats(): Promise<CacheStats> {
  if (!isTauriRuntime()) {
    return {
      lyricsEntries: 0,
      lyricsBytes: 0,
      artworkEntries: 0,
      artworkBytes: 0,
      dbBytes: 0,
      totalCacheBytes: 0,
    };
  }
  return invoke<CacheStats>("get_cache_stats");
}

export async function clearCache(): Promise<CacheStats> {
  if (!isTauriRuntime()) {
    return getCacheStats();
  }
  return invoke<CacheStats>("clear_cache");
}

export async function resetAppData(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    try {
      localStorage.removeItem(PREVIEW_SETTINGS_KEY);
      localStorage.removeItem(STUDIO_FX_KEY);
    } catch {
      // Ignore storage errors
    }
    return { ...DEFAULT_SETTINGS };
  }
  try {
    localStorage.removeItem(STUDIO_FX_KEY);
  } catch {
    // Ignore storage errors
  }
  return invoke<AppSettings>("reset_app_data");
}

export async function getPlatformCapabilities(): Promise<PlatformCapabilities> {
  if (!isTauriRuntime()) {
    return {
      os: "browser-preview",
      appleMusicSupported: false,
      appDataDir: "Browser localStorage (Preview)",
      limitations: [
        "Browser preview does not support native OS media hooks; launch the Noir-Lyrics desktop app for live Apple Music sync.",
      ],
    };
  }
  return invoke<PlatformCapabilities>("get_platform_capabilities");
}
