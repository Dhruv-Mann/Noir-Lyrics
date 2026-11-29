import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { normalizeVisualMode } from "./modes";
import type {
  AppSettings,
  CameraAngle,
  CinematicIntensity,
  LyricsCandidate,
  LyricsResult,
  PlaybackSource,
  PlaybackState,
  PlatformCapabilities,
  PreferSource,
  ResolvedTheme,
  SpotifyStatus,
} from "../types/verse";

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
  preferSource: "auto",
  spotifyClientId: "",
  showWordSync: true,
  fontScale: 1.0,
  lyricOffsetMs: 0,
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

export async function listenSpotifyStatusChanged(
  callback: (status: SpotifyStatus) => void
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await listen<SpotifyStatus>("spotify-status-changed", (event) => {
      callback(event.payload);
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

const PREVIEW_SETTINGS_KEY = "verse.preview.settings.v1";

const previewState = {
  preferSource: "auto" as PreferSource,
  spotifyClientId: "",
};

function normalizePreferSource(source?: string | null): PreferSource {
  switch ((source ?? "").trim().toLowerCase()) {
    case "system":
      return "system";
    case "spotify":
      return "spotify";
    case "apple_music":
      return "apple_music";
    default:
      return "auto";
  }
}

function getPreviewPlaybackState(): PlaybackState {
  const prefer = previewState.preferSource;
  const label =
    prefer === "apple_music"
      ? "Apple Music"
      : prefer === "spotify"
      ? "Spotify"
      : prefer === "system"
      ? "System Media"
      : "Desktop Audio";
  const source: PlaybackSource =
    prefer === "apple_music"
      ? "appleMusic"
      : prefer === "spotify"
      ? "spotify"
      : "systemMedia";
  return {
    source,
    isPlaying: false,
    playbackStatus: "idle",
    trackId: `idle:${source}`,
    title: "Waiting for Desktop Playback",
    artist: label,
    album: null,
    durationMs: 0,
    positionMs: 0,
    sampleAgeMs: 0,
    artworkUrl: null,
    artworkBase64: null,
    timestampUnixMs: Date.now(),
    sourceApp: label,
    statusMessage: `Launch the VERSE desktop app to sync live playback from ${label}.`,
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

export async function setPlaybackSource(
  source: PreferSource
): Promise<PlaybackState> {
  if (!isTauriRuntime()) {
    previewState.preferSource = normalizePreferSource(source);
    return getPreviewPlaybackState();
  }
  return invoke<PlaybackState>("set_playback_source", { source });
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
    };
  }
  return invoke<LyricsResult>("apply_lyrics_candidate", {
    trackTitle: params.trackTitle,
    trackArtist: params.trackArtist,
    candidate: params.candidate,
  });
}

const STUDIO_FX_KEY = "verse.studio.fx.v1";

interface StudioFxPrefs {
  cameraAngle: CameraAngle;
  cinematicIntensity: CinematicIntensity;
  particleIntensity: number;
  visualEffectsEnabled: boolean;
}

function loadStudioFxPrefs(): Partial<StudioFxPrefs> {
  try {
    const raw = localStorage.getItem(STUDIO_FX_KEY);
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
      const raw = localStorage.getItem(PREVIEW_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppSettings>;
        const merged: AppSettings = {
          ...DEFAULT_SETTINGS,
          ...parsed,
          ...fx,
          preferSource: normalizePreferSource(parsed.preferSource),
          visualMode: normalizeVisualMode(parsed.visualMode),
        };
        previewState.preferSource = merged.preferSource;
        previewState.spotifyClientId = merged.spotifyClientId;
        return merged;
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
    preferSource: normalizePreferSource(loaded.preferSource),
    visualMode: normalizeVisualMode(loaded.visualMode),
  };
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  const normalized: AppSettings = {
    ...settings,
    preferSource: normalizePreferSource(settings.preferSource),
    visualMode: normalizeVisualMode(settings.visualMode),
  };
  saveStudioFxPrefs({
    cameraAngle: normalized.cameraAngle,
    cinematicIntensity: normalized.cinematicIntensity,
    particleIntensity: normalized.particleIntensity,
    visualEffectsEnabled: normalized.visualEffectsEnabled,
  });

  if (!isTauriRuntime()) {
    previewState.preferSource = normalized.preferSource;
    previewState.spotifyClientId = normalized.spotifyClientId;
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

export async function getSpotifyStatus(): Promise<SpotifyStatus> {
  if (!isTauriRuntime()) {
    return {
      configured: Boolean(previewState.spotifyClientId.trim()),
      connected: false,
      expiresAtUnix: null,
      lastError: null,
      redirectUri: "http://127.0.0.1:43821/callback",
    };
  }
  return invoke<SpotifyStatus>("get_spotify_status");
}

export async function startSpotifyAuth(clientId: string): Promise<SpotifyStatus> {
  if (!isTauriRuntime()) {
    previewState.spotifyClientId = clientId.trim();
    return {
      configured: Boolean(previewState.spotifyClientId),
      connected: false,
      expiresAtUnix: null,
      lastError:
        "Spotify OAuth PKCE callback listener (127.0.0.1:43821) requires running inside the VERSE Tauri desktop app.",
      redirectUri: "http://127.0.0.1:43821/callback",
    };
  }
  return invoke<SpotifyStatus>("start_spotify_auth", { clientId });
}

export async function disconnectSpotify(): Promise<SpotifyStatus> {
  if (!isTauriRuntime()) {
    return {
      configured: Boolean(previewState.spotifyClientId),
      connected: false,
      expiresAtUnix: null,
      lastError: null,
      redirectUri: "http://127.0.0.1:43821/callback",
    };
  }
  return invoke<SpotifyStatus>("disconnect_spotify");
}

export async function getPlatformCapabilities(): Promise<PlatformCapabilities> {
  if (!isTauriRuntime()) {
    return {
      os: "browser-preview",
      gsmtcSupported: false,
      appleMusicSupported: false,
      spotifyPkceSupported: false,
      appDataDir: "Browser localStorage (Preview)",
      limitations: [
        "Browser preview does not support native OS media hooks; launch the VERSE desktop app for Apple Music, Windows GSMTC, and Spotify PKCE.",
      ],
    };
  }
  return invoke<PlatformCapabilities>("get_platform_capabilities");
}
