import { AudioLines, Pause, Play, Search, SkipBack, SkipForward, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatTimeMs } from "../lib/lyricSync";
import { getArtworkSrc, isIdlePlayback } from "../lib/tauri";
import type {
  DemoControlAction,
  PlaybackSource,
  PlaybackState,
  ResolvedTheme,
} from "../types/verse";

interface NowPlayingDockProps {
  playback: PlaybackState;
  positionMs: number;
  theme: ResolvedTheme;
  isIdle: boolean;
  compactMode: boolean;
  settingsOpen: boolean;
  lyricOffsetMs?: number;
  onAdjustLyricOffset?: (deltaMs: number) => void;
  onOpenSettings?: () => void;
  onOpenLyricsSearch?: () => void;
  onDemoControl: (action: DemoControlAction, valueMs?: number) => void;
}

function SourceIcon({
  source,
  isLight,
}: {
  source: PlaybackSource;
  isLight: boolean;
}) {
  if (source === "spotify") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`h-3.5 w-3.5 ${
          isLight ? "text-emerald-700/80" : "text-emerald-400/85"
        }`}
      >
        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.75" />
        <path
          d="M7.5 9.8c2.9-.8 6.4-.5 9 .9M8.3 12.8c2.4-.6 5.1-.4 7.3.7M9.1 15.6c1.8-.4 3.8-.3 5.4.5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (source === "appleMusic") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`h-3.5 w-3.5 ${
          isLight ? "text-rose-600/85" : "text-rose-400/85"
        }`}
      >
        <path
          d="M9 17.5a2.5 2.5 0 1 1-1.8-2.4V7.2l10-2.2v9.5a2.5 2.5 0 1 1-1.8-2.4V8.3l-6.4 1.4v7.8Z"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (source === "systemMedia") {
    return (
      <AudioLines
        aria-hidden="true"
        className={`h-3.5 w-3.5 ${isLight ? "text-zinc-600" : "text-zinc-400"}`}
      />
    );
  }

  return (
    <Sparkles
      aria-hidden="true"
      className={`h-3.5 w-3.5 ${isLight ? "text-zinc-600" : "text-zinc-400"}`}
    />
  );
}

function getSourceTitle(source: PlaybackSource): string {
  switch (source) {
    case "spotify":
      return "Spotify — Playback Settings (S)";
    case "appleMusic":
      return "Apple Music — Playback Settings (S)";
    case "systemMedia":
      return "System Media — Playback Settings (S)";
    default:
      return "Demo Mode — Playback Settings (S)";
  }
}

export function NowPlayingDock({
  playback,
  positionMs,
  theme,
  isIdle,
  compactMode,
  settingsOpen,
  lyricOffsetMs = 0,
  onAdjustLyricOffset,
  onOpenSettings,
  onOpenLyricsSearch,
  onDemoControl,
}: NowPlayingDockProps) {
  const [hovered, setHovered] = useState(false);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);

  const artworkSrc = getArtworkSrc(playback);

  useEffect(() => {
    setArtworkFailed(false);
  }, [artworkSrc]);

  if (isIdlePlayback(playback)) return null;

  const isLight = theme === "light";
  const isDemo = playback.source === "demo";
  const showArtwork = Boolean(artworkSrc && !artworkFailed);
  const durationMs = Math.max(1000, playback.durationMs || 180000);
  const progressPct = Math.max(0, Math.min(100, (positionMs / durationMs) * 100));

  const shouldFade = isIdle && playback.isPlaying && !settingsOpen && !hovered;

  const handleSeekClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDemo || !barRef.current) return;
    const rect = barRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onDemoControl("seek", Math.round(ratio * durationMs));
  };

  const iconBtn = `rounded-full p-1.5 transition-colors ${
    isLight
      ? "text-zinc-600 hover:bg-black/[0.06] hover:text-zinc-950"
      : "text-zinc-400 hover:bg-white/10 hover:text-white"
  }`;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`fixed inset-x-0 bottom-4 z-30 flex justify-center px-3 transition-all duration-500 sm:bottom-5 sm:px-6 ${
        shouldFade
          ? "pointer-events-none translate-y-2 opacity-0"
          : "translate-y-0 opacity-100"
      }`}
    >
      <div
        className={`flex w-full max-w-xl items-center gap-3 rounded-2xl border px-3.5 py-2.5 shadow-xl backdrop-blur-xl transition-colors ${
          isLight
            ? "border-black/[0.08] bg-[#faf8f3]/80 text-zinc-900 shadow-black/10"
            : "border-white/[0.08] bg-[#0a0b10]/72 text-zinc-100 shadow-black/60"
        }`}
      >
        {showArtwork && artworkSrc && (
          <img
            src={artworkSrc}
            alt={`${playback.title} cover`}
            draggable={false}
            onError={() => setArtworkFailed(true)}
            className={`shrink-0 rounded-lg object-cover ring-1 ${
              compactMode ? "h-9 w-9" : "h-10 w-10"
            } ${isLight ? "ring-black/10" : "ring-white/10"}`}
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium leading-tight">
                {playback.title}
              </p>
              <p
                className={`truncate text-[11px] leading-tight ${
                  isLight ? "text-zinc-500" : "text-zinc-400"
                }`}
              >
                {playback.artist}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {!compactMode && onAdjustLyricOffset && (
                <div
                  className={`mr-1 flex items-center gap-0.5 rounded-full border px-1 py-0.5 ${
                    isLight
                      ? "border-black/10 bg-black/[0.04] text-zinc-700"
                      : "border-white/10 bg-white/[0.05] text-zinc-300"
                  }`}
                  title="Lyric timing offset (- / + keys)"
                >
                  <button
                    type="button"
                    onClick={() => onAdjustLyricOffset(-100)}
                    aria-label="Delay lyrics by 100ms"
                    title="Delay lyrics (-0.1s)"
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none transition-colors ${
                      isLight ? "hover:bg-black/10" : "hover:bg-white/12"
                    }`}
                  >
                    -
                  </button>
                  <span className="font-time min-w-[2.8rem] text-center text-[10px] opacity-80">
                    {(lyricOffsetMs ?? 0) > 0 ? "+" : ""}
                    {((lyricOffsetMs ?? 0) / 1000).toFixed(1)}s
                  </span>
                  <button
                    type="button"
                    onClick={() => onAdjustLyricOffset(100)}
                    aria-label="Advance lyrics by 100ms"
                    title="Advance lyrics (+0.1s)"
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none transition-colors ${
                      isLight ? "hover:bg-black/10" : "hover:bg-white/12"
                    }`}
                  >
                    +
                  </button>
                </div>
              )}

              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title={getSourceTitle(playback.source)}
                  aria-label={getSourceTitle(playback.source)}
                  className={iconBtn}
                >
                  <SourceIcon source={playback.source} isLight={isLight} />
                </button>
              )}

              {onOpenLyricsSearch && (
                <button
                  type="button"
                  onClick={onOpenLyricsSearch}
                  title="Search / Match Lyrics"
                  aria-label="Search or match lyrics"
                  className={iconBtn}
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
              )}

              {isDemo && (
                <div className="ml-0.5 flex items-center gap-0.5 border-l border-current/10 pl-1">
                  <button
                    type="button"
                    onClick={() => onDemoControl("prev")}
                    title="Previous Demo Track (P / Left)"
                    aria-label="Previous demo track"
                    className={iconBtn}
                  >
                    <SkipBack className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDemoControl("toggle")}
                    title={playback.isPlaying ? "Pause Demo (Space)" : "Play Demo (Space)"}
                    aria-label={playback.isPlaying ? "Pause demo" : "Play demo"}
                    className={`rounded-full p-1.5 transition-colors ${
                      isLight
                        ? "text-zinc-900 hover:bg-black/10"
                        : "text-white hover:bg-white/12"
                    }`}
                  >
                    {playback.isPlaying ? (
                      <Pause className="h-3.5 w-3.5 fill-current" />
                    ) : (
                      <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDemoControl("next")}
                    title="Next Demo Track (N / Right)"
                    aria-label="Next demo track"
                    className={iconBtn}
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="mt-1.5 flex items-center gap-2">
            <span
              className={`font-time text-[10px] ${
                isLight ? "text-zinc-500" : "text-zinc-500"
              }`}
            >
              {formatTimeMs(positionMs)}
            </span>

            <div
              ref={barRef}
              role={isDemo ? "slider" : undefined}
              aria-label={isDemo ? "Demo playback position" : undefined}
              aria-valuemin={isDemo ? 0 : undefined}
              aria-valuemax={isDemo ? durationMs : undefined}
              aria-valuenow={isDemo ? Math.round(positionMs) : undefined}
              onClick={handleSeekClick}
              className={`relative h-[3px] flex-1 overflow-hidden rounded-full transition-[height] ${
                isDemo ? "cursor-pointer hover:h-1" : "cursor-default"
              } ${isLight ? "bg-black/12" : "bg-white/15"}`}
            >
              <div
                className={`h-full rounded-full transition-[width] duration-150 ${
                  isLight ? "bg-zinc-900/80" : "bg-white/85"
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <span
              className={`font-time text-[10px] ${
                isLight ? "text-zinc-500" : "text-zinc-500"
              }`}
            >
              {formatTimeMs(durationMs)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
