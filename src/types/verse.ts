export type PlaybackSource = "demo" | "systemMedia" | "spotify" | "appleMusic";

export type PlaybackPlayState = "playing" | "paused" | "buffering" | "idle";

export type PreferSource = "auto" | "demo" | "system" | "spotify" | "apple_music";

export type VisualMode = "neural";

export type CameraAngle = "closeup" | "orbital";

export type CinematicIntensity = "low" | "medium" | "insane";

export type ThemeMode = "system" | "dark" | "light";

export type ResolvedTheme = "dark" | "light";

export type LyricsStatus = "synced" | "plain" | "instrumental" | "notFound" | "error";

export type DemoControlAction =
  | "toggle"
  | "play"
  | "pause"
  | "seek"
  | "next"
  | "prev"
  | "select";

export interface PlaybackState {
  source: PlaybackSource;
  isPlaying: boolean;
  playbackStatus?: PlaybackPlayState;
  trackId: string;
  title: string;
  artist: string;
  album?: string | null;
  durationMs: number;
  positionMs: number;
  sampleAgeMs?: number;
  artworkUrl?: string | null;
  artworkBase64?: string | null;
  timestampUnixMs: number;
  sourceApp?: string | null;
  statusMessage?: string | null;
  demoTrackIndex?: number | null;
  demoTrackCount: number;
}

export interface PlaybackClock {
  basePosMs: number;
  anchorPerfMs: number;
  durationMs: number;
  isPlaying: boolean;
  status: PlaybackPlayState;
  songMetaKey: string;
  seq: number;
}

export interface LyricWord {
  timeMs: number;
  endMs: number;
  text: string;
  isEstimated: boolean;
}

export interface LyricLine {
  index: number;
  timeMs: number;
  endMs: number;
  text: string;
  words: LyricWord[];
}

export interface LyricsResult {
  status: LyricsStatus;
  sourceName: string;
  trackTitle: string;
  artistName: string;
  syncedLines: LyricLine[];
  plainLines: string[];
  message?: string | null;
  fromCache: boolean;
}

export interface LyricsCandidate {
  id: string;
  sourceName: string;
  trackTitle: string;
  artistName: string;
  albumName?: string | null;
  durationMs?: number | null;
  hasSynced: boolean;
  isWordSynced: boolean;
  preview: string;
  rawSynced?: string | null;
  rawPlain?: string | null;
  neteaseId?: number | null;
}

export interface AppSettings {
  visualMode: VisualMode;
  cameraAngle: CameraAngle;
  theme: ThemeMode;
  animationIntensity: number;
  cinematicIntensity: CinematicIntensity;
  particleIntensity: number;
  visualEffectsEnabled: boolean;
  reducedMotion: boolean;
  alwaysOnTop: boolean;
  compactMode: boolean;
  preferSource: PreferSource;
  spotifyClientId: string;
  showWordSync: boolean;
  fontScale: number;
  lyricOffsetMs: number;
}

export interface SpotifyStatus {
  configured: boolean;
  connected: boolean;
  expiresAtUnix?: number | null;
  lastError?: string | null;
  redirectUri: string;
}

export interface PlatformCapabilities {
  os: string;
  gsmtcSupported: boolean;
  appleMusicSupported: boolean;
  spotifyPkceSupported: boolean;
  appDataDir: string;
  limitations: string[];
}

export interface ColorPalette {
  dominant: [number, number, number];
  accent: [number, number, number];
  glow: [number, number, number];
}
