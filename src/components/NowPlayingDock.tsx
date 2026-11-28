import { Disc3, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useRef, useState } from "react";
import { rgbToCss } from "../lib/colorExtract";
import { formatTimeMs } from "../lib/lyricSync";
import { getArtworkSrc, isIdlePlayback } from "../lib/tauri";
import type {
  ColorPalette,
  DemoControlAction,
  PlaybackSource,
  PlaybackState,
  ResolvedTheme,
} from "../types/verse";

interface NowPlayingDockProps {
  playback: PlaybackState;
  positionMs: number;
  palette: ColorPalette;
  theme: ResolvedTheme;
  isIdle: boolean;
  compactMode: boolean;
  settingsOpen: boolean;
  onDemoControl: (action: DemoControlAction, valueMs?: number) => void;
}

function SourceBadge({
  source,
  isLight,
}: {
  source: PlaybackSource;
  isLight: boolean;
}) {
  if (source === "appleMusic") {
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] ${
          isLight
            ? "border-[#fb3b5a]/25 bg-[#fb3b5a]/10 text-[#b81d3a]"
            : "border-[#fb3b5a]/30 bg-[#fb3b5a]/15 text-[#ff8599]"
        }`}
      >
        <span
          className="h-1.5 w-1.5 rounded-full ring-1 ring-white/60"
          style={{
            backgroundColor: "#fb3b5a",
            boxShadow: "0 0 8px rgba(251, 59, 90, 0.75)",
          }}
        />
        APPLE MUSIC
      </span>
    );
  }

  if (source === "spotify") {
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] ${
          isLight
            ? "border-emerald-600/25 bg-emerald-500/10 text-emerald-800"
            : "border-emerald-400/25 bg-emerald-400/12 text-emerald-300"
        }`}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]" />
        SPOTIFY LIVE
      </span>
    );
  }

  if (source === "systemMedia") {
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] ${
          isLight
            ? "border-sky-600/25 bg-sky-500/10 text-sky-800"
            : "border-sky-400/25 bg-sky-400/12 text-sky-300"
        }`}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.65)]" />
        SYSTEM MEDIA
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] ${
        isLight
          ? "border-amber-700/25 bg-amber-500/12 text-amber-900"
          : "border-amber-300/25 bg-amber-300/12 text-amber-200"
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
      DEMO MODE
    </span>
  );
}

export function NowPlayingDock({
  playback,
  positionMs,
  palette,
  theme,
  isIdle,
  compactMode,
  settingsOpen,
  onDemoControl,
}: NowPlayingDockProps) {
  const [hovered, setHovered] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);

  if (isIdlePlayback(playback)) return null;

  const isLight = theme === "light";
  const isDemo = playback.source === "demo";
  const artworkSrc = getArtworkSrc(playback);
  const durationMs = Math.max(1000, playback.durationMs || 180000);
  const progressPct = Math.max(0, Math.min(100, (positionMs / durationMs) * 100));

  const shouldFade = isIdle && playback.isPlaying && !settingsOpen && !hovered;

  const handleSeekClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDemo || !barRef.current) return;
    const rect = barRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onDemoControl("seek", Math.round(ratio * durationMs));
  };

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`fixed inset-x-0 bottom-4 z-30 flex justify-center px-3 transition-all duration-500 sm:bottom-6 sm:px-6 ${
        shouldFade
          ? "translate-y-2 opacity-0 pointer-events-none"
          : "translate-y-0 opacity-100"
      }`}
    >
      <div
        className={`flex w-full max-w-2xl items-center gap-3 rounded-2xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-2xl transition-colors sm:gap-4 sm:px-4 ${
          isLight
            ? "border-black/10 bg-[#faf8f3]/80 text-zinc-900 shadow-black/10"
            : "border-white/10 bg-[#0d0f15]/78 text-zinc-100 shadow-black/60"
        }`}
      >
        <div
          className={`relative shrink-0 overflow-hidden rounded-xl border ${
            compactMode ? "h-9 w-9" : "h-11 w-11"
          } ${isLight ? "border-black/10 bg-zinc-200" : "border-white/10 bg-zinc-900"}`}
        >
          {artworkSrc ? (
            <img
              src={artworkSrc}
              alt={`${playback.title} artwork`}
              draggable={false}
              className="h-full w-full object-cover"
            />
          ) : (
            <div
              className="flex h-full w-full items-center justify-center"
              style={{
                background: `radial-gradient(circle, ${rgbToCss(
                  palette.accent,
                  0.45
                )}, ${rgbToCss(palette.dominant, 0.9)})`,
              }}
            >
              <Disc3 className="h-5 w-5 text-white/75" />
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-medium leading-tight">
                  {playback.title}
                </p>
                <span className="hidden shrink-0 sm:inline-flex">
                  <SourceBadge source={playback.source} isLight={isLight} />
                </span>
              </div>
              <p
                className={`truncate text-xs ${
                  isLight ? "text-zinc-600" : "text-zinc-400"
                }`}
              >
                {playback.artist}
              </p>
            </div>

            <div className="shrink-0 sm:hidden">
              <SourceBadge source={playback.source} isLight={isLight} />
            </div>
          </div>

          <div className="mt-1.5 flex items-center gap-2">
            <span
              className={`font-time text-[10px] ${
                isLight ? "text-zinc-500" : "text-zinc-400"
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
              className={`relative h-1.5 flex-1 overflow-hidden rounded-full ${
                isDemo ? "cursor-pointer" : "cursor-default"
              } ${isLight ? "bg-black/10" : "bg-white/12"}`}
            >
              <div
                className="h-full rounded-full transition-[width] duration-150"
                style={{
                  width: `${progressPct}%`,
                  background: `linear-gradient(90deg, ${rgbToCss(
                    palette.accent,
                    0.9
                  )}, ${rgbToCss(palette.glow, 1)})`,
                }}
              />
            </div>

            <span
              className={`font-time text-[10px] ${
                isLight ? "text-zinc-500" : "text-zinc-400"
              }`}
            >
              {formatTimeMs(durationMs)}
            </span>
          </div>
        </div>

        {isDemo && (
          <div className="flex shrink-0 items-center gap-1 border-l border-current/10 pl-2">
            <button
              type="button"
              onClick={() => onDemoControl("prev")}
              title="Previous Demo Track (P / Left)"
              className={`rounded-full p-1.5 transition-colors ${
                isLight
                  ? "text-zinc-700 hover:bg-black/8"
                  : "text-zinc-300 hover:bg-white/12"
              }`}
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onDemoControl("toggle")}
              title={playback.isPlaying ? "Pause Demo (Space)" : "Play Demo (Space)"}
              className={`rounded-full p-2 transition-colors ${
                isLight
                  ? "bg-zinc-900 text-white hover:bg-zinc-800"
                  : "bg-white text-zinc-950 hover:bg-zinc-200"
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
              className={`rounded-full p-1.5 transition-colors ${
                isLight
                  ? "text-zinc-700 hover:bg-black/8"
                  : "text-zinc-300 hover:bg-white/12"
              }`}
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
