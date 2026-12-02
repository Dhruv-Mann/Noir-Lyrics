export type PlaybackSource = "appleMusic";

export type PlaybackPlayState = "playing" | "paused" | "buffering" | "idle";

export type VisualMode = "neural";

export type CameraAngle = "closeup" | "orbital";

export type CinematicIntensity = "low" | "medium" | "insane";

export type ThemeMode = "system" | "dark" | "light";

export type ResolvedTheme = "dark" | "light";

export type LyricsStatus = "synced" | "plain" | "instrumental" | "notFound" | "error";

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
  syncSeq?: number;
  timelineAuthoritative?: boolean;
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
  matchedDurationMs?: number | null;
  durationDiffMs?: number | null;
  lowConfidence?: boolean;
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
  showWordSync: boolean;
  fontScale: number;
  lyricOffsetMs: number;
  audioLatencyMs: number;
  startWithWindows: boolean;
  onboardingCompleted: boolean;
}

export interface CacheStats {
  lyricsEntries: number;
  lyricsBytes: number;
  artworkEntries: number;
  artworkBytes: number;
  dbBytes: number;
  totalCacheBytes: number;
}

export interface PlatformCapabilities {
  os: string;
  appleMusicSupported: boolean;
  appDataDir: string;
  limitations: string[];
}

export interface ColorPalette {
  dominant: [number, number, number];
  accent: [number, number, number];
  glow: [number, number, number];
}
