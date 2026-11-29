import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { normalizeVisualMode } from "./modes";
import type {
  AppSettings,
  CameraAngle,
  CinematicIntensity,
  DemoControlAction,
  LyricLine,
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

// ---------------------------------------------------------------------------
// Browser Preview Demo Fallback (Never fakes live Spotify / GSMTC / Apple Music)
// ---------------------------------------------------------------------------

function makeArtworkSvg(
  c1: string,
  c2: string,
  c3: string,
  monogram: string
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <defs>
      <radialGradient id="g1" cx="28%" cy="25%" r="85%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="52%" stop-color="${c2}"/>
        <stop offset="100%" stop-color="${c3}"/>
      </radialGradient>
      <radialGradient id="g2" cx="78%" cy="76%" r="60%">
        <stop offset="0%" stop-color="${c1}" stop-opacity="0.55"/>
        <stop offset="100%" stop-color="${c3}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="512" height="512" fill="url(#g1)"/>
    <rect width="512" height="512" fill="url(#g2)"/>
    <circle cx="256" cy="256" r="168" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
    <circle cx="256" cy="256" r="118" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>
    <text x="256" y="274" text-anchor="middle" fill="rgba(255,255,255,0.82)" font-family="Georgia, serif" font-size="68" font-style="italic" letter-spacing="8">${monogram}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildWordTimings(
  index: number,
  startMs: number,
  endMs: number,
  text: string
): LyricLine {
  const rawWords = text.split(/\s+/).filter(Boolean);
  const span = Math.max(800, endMs - startMs - 250);
  const perWord = span / Math.max(1, rawWords.length);
  return {
    index,
    timeMs: startMs,
    endMs,
    text,
    words: rawWords.map((w, idx) => ({
      timeMs: Math.round(startMs + idx * perWord),
      endMs: Math.round(startMs + (idx + 0.92) * perWord),
      text: idx < rawWords.length - 1 ? `${w} ` : w,
      isEstimated: true,
    })),
  };
}

interface PreviewDemoTrack {
  trackId: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl: string;
  lyrics: LyricLine[];
}

const PREVIEW_DEMO_TRACKS: PreviewDemoTrack[] = [
  {
    trackId: "demo-nocturne-amber",
    title: "Midnight in Monochrome",
    artist: "VERSE Ensemble",
    album: "Nocturne Studies (Demo)",
    durationMs: 74000,
    artworkUrl: makeArtworkSvg("#d9985f", "#3f2233", "#0b0d14", "I"),
    lyrics: [
      buildWordTimings(0, 1500, 7200, "Streetlights dissolve into obsidian glass"),
      buildWordTimings(1, 7800, 14200, "Every quiet frequency begins to breathe"),
      buildWordTimings(2, 14800, 21400, "Silver rain holds the cadence of the room"),
      buildWordTimings(3, 22000, 28600, "Letters float suspended in the amber haze"),
      buildWordTimings(4, 29200, 36000, "Nothing rushes when the night is wide awake"),
      buildWordTimings(5, 36600, 43400, "Hold the chord until the horizon turns gold!"),
      buildWordTimings(6, 44000, 51200, "Echoes trace constellations across the dark"),
      buildWordTimings(7, 51800, 59000, "Hold the chord until the horizon turns gold!"),
      buildWordTimings(8, 59600, 68000, "Fade into the warmth of the final refrain"),
    ],
  },
  {
    trackId: "demo-cobalt-orbit",
    title: "Glass Horizon",
    artist: "Klara & The Tide",
    album: "Deep Water Telemetry (Demo)",
    durationMs: 68000,
    artworkUrl: makeArtworkSvg("#59a5d8", "#1f3258", "#070b14", "II"),
    lyrics: [
      buildWordTimings(0, 1200, 6800, "Cold blue currents under silent satellites"),
      buildWordTimings(1, 7400, 13800, "We measure distance by the shimmer on the sea"),
      buildWordTimings(2, 14400, 21000, "Paper lanterns drifting past the harbor wall"),
      buildWordTimings(3, 21600, 28400, "Stay inside the pulse of slow electricity"),
      buildWordTimings(4, 29000, 36200, "Weightless syllables suspended in the frame"),
      buildWordTimings(5, 36800, 44000, "Every shadow bends toward a clearer light"),
      buildWordTimings(6, 44600, 52000, "Let the tide erase the noise of yesterday"),
      buildWordTimings(7, 52600, 62000, "We are only listening to the space between"),
    ],
  },
  {
    trackId: "demo-crimson-velvet",
    title: "Velvet Telemetry",
    artist: "Soren Hale",
    album: "Late Tape Sessions (Demo)",
    durationMs: 64000,
    artworkUrl: makeArtworkSvg("#e05a6d", "#4a1728", "#0a070c", "III"),
    lyrics: [
      buildWordTimings(0, 1400, 7200, "Crimson neon hums behind the velvet curtain"),
      buildWordTimings(1, 7800, 14400, "Analog needles catching dust and memory"),
      buildWordTimings(2, 15000, 21800, "Speak the verse softly so the walls remember"),
      buildWordTimings(3, 22400, 29400, "Slow motion frames in a cinema for one"),
      buildWordTimings(4, 30000, 37200, "Ruby embers rise and vanish in the dark"),
      buildWordTimings(5, 37800, 45200, "Keep the tempo steady while the city sleeps"),
      buildWordTimings(6, 45800, 55000, "One last echo lingers after tape runs out"),
    ],
  },
];

const PREVIEW_SETTINGS_KEY = "verse.preview.settings.v1";

const previewState = {
  isPlaying: true,
  trackIndex: 0,
  positionMs: 3200,
  lastTickAt: Date.now(),
  preferSource: "auto" as PreferSource,
  spotifyClientId: "",
};

function advancePreviewClock() {
  const now = Date.now();
  const track = PREVIEW_DEMO_TRACKS[previewState.trackIndex];
  if (previewState.isPlaying) {
    const delta = Math.max(0, now - previewState.lastTickAt);
    previewState.positionMs += delta;
    if (previewState.positionMs >= track.durationMs) {
      previewState.trackIndex =
        (previewState.trackIndex + 1) % PREVIEW_DEMO_TRACKS.length;
      previewState.positionMs = 0;
    }
  }
  previewState.lastTickAt = now;
}

function getPreviewPlaybackState(): PlaybackState {
  advancePreviewClock();
  const prefer = previewState.preferSource;
  if (prefer === "spotify" || prefer === "system" || prefer === "apple_music") {
    const label =
      prefer === "apple_music"
        ? "Apple Music"
        : prefer === "spotify"
        ? "Spotify"
        : "System Media";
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
      title: `${label} Not Active`,
      artist: label,
      album: null,
      durationMs: 0,
      positionMs: 0,
      sampleAgeMs: 0,
      artworkUrl: null,
      artworkBase64: null,
      timestampUnixMs: Date.now(),
      sourceApp: label,
      statusMessage: `Browser preview cannot access ${label}. Launch the VERSE desktop app for live playback, or switch source to Auto / Demo.`,
      demoTrackIndex: null,
      demoTrackCount: PREVIEW_DEMO_TRACKS.length,
    };
  }

  const active = PREVIEW_DEMO_TRACKS[previewState.trackIndex];
  return {
    source: "demo",
    isPlaying: previewState.isPlaying,
    playbackStatus: previewState.isPlaying ? "playing" : "paused",
    trackId: active.trackId,
    title: active.title,
    artist: active.artist,
    album: active.album,
    durationMs: active.durationMs,
    positionMs: Math.round(previewState.positionMs),
    sampleAgeMs: 0,
    artworkUrl: active.artworkUrl,
    artworkBase64: null,
    timestampUnixMs: Date.now(),
    sourceApp: "VERSE Demo",
    statusMessage: "Previewing curated Demo Mode in browser",
    demoTrackIndex: previewState.trackIndex,
    demoTrackCount: PREVIEW_DEMO_TRACKS.length,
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

export async function controlDemoPlayback(
  action: DemoControlAction,
  valueMs?: number,
  trackIndex?: number
): Promise<PlaybackState> {
  if (!isTauriRuntime()) {
    advancePreviewClock();
    if (action === "toggle") {
      previewState.isPlaying = !previewState.isPlaying;
    } else if (action === "play") {
      previewState.isPlaying = true;
    } else if (action === "pause") {
      previewState.isPlaying = false;
    } else if (action === "seek" && typeof valueMs === "number") {
      const dur = PREVIEW_DEMO_TRACKS[previewState.trackIndex].durationMs;
      previewState.positionMs = Math.max(0, Math.min(dur, valueMs));
    } else if (action === "next") {
      previewState.trackIndex =
        (previewState.trackIndex + 1) % PREVIEW_DEMO_TRACKS.length;
      previewState.positionMs = 0;
    } else if (action === "prev") {
      previewState.trackIndex =
        (previewState.trackIndex - 1 + PREVIEW_DEMO_TRACKS.length) %
        PREVIEW_DEMO_TRACKS.length;
      previewState.positionMs = 0;
    } else if (action === "select" && typeof trackIndex === "number") {
      previewState.trackIndex =
        ((trackIndex % PREVIEW_DEMO_TRACKS.length) + PREVIEW_DEMO_TRACKS.length) %
        PREVIEW_DEMO_TRACKS.length;
      previewState.positionMs = 0;
    }
    previewState.lastTickAt = Date.now();
    return getPreviewPlaybackState();
  }
  return invoke<PlaybackState>("control_demo_playback", {
    action,
    valueMs: valueMs ?? null,
    trackIndex: trackIndex ?? null,
  });
}

export async function setPlaybackSource(
  source: PreferSource
): Promise<PlaybackState> {
  if (!isTauriRuntime()) {
    previewState.preferSource = source;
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
    const found = PREVIEW_DEMO_TRACKS.find(
      (t) =>
        t.title.toLowerCase() === params.title.toLowerCase() &&
        t.artist.toLowerCase() === params.artist.toLowerCase()
    );
    if (found) {
      return {
        status: "synced",
        sourceName: "Demo Embedded LRC",
        trackTitle: found.title,
        artistName: found.artist,
        syncedLines: found.lyrics,
        plainLines: found.lyrics.map((l) => l.text),
        message: null,
        fromCache: true,
      };
    }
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
    const q = query.trim().toLowerCase();
    return PREVIEW_DEMO_TRACKS.filter(
      (t) =>
        !q ||
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q)
    ).map((t) => ({
      id: t.trackId,
      sourceName: "Demo",
      trackTitle: t.title,
      artistName: t.artist,
      albumName: t.album,
      durationMs: t.durationMs,
      hasSynced: true,
      isWordSynced: false,
      preview: t.lyrics
        .slice(0, 2)
        .map((l) => l.text)
        .join(" · "),
      rawSynced: null,
      rawPlain: null,
      neteaseId: null,
    }));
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
    const found = PREVIEW_DEMO_TRACKS.find((t) => t.trackId === params.candidate.id);
    if (found) {
      return {
        status: "synced",
        sourceName: "Demo",
        trackTitle: found.title,
        artistName: found.artist,
        syncedLines: found.lyrics,
        plainLines: found.lyrics.map((l) => l.text),
        message: null,
        fromCache: false,
      };
    }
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
        "Browser preview runs Demo Mode only; launch the VERSE desktop app for Apple Music, Windows GSMTC, and Spotify PKCE.",
      ],
    };
  }
  return invoke<PlatformCapabilities>("get_platform_capabilities");
}
