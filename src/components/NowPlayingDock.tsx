import { AlertTriangle, Search } from "lucide-react";
import { useState } from "react";
import { formatTimeMs } from "../lib/lyricSync";
import { isIdlePlayback } from "../lib/tauri";
import type {
  LyricsResult,
  PlaybackState,
  ResolvedTheme,
} from "../types/noirLyrics";

interface NowPlayingDockProps {
  playback: PlaybackState;
  positionMs: number;
  lyrics?: LyricsResult | null;
  theme: ResolvedTheme;
  isIdle: boolean;
  compactMode: boolean;
  settingsOpen: boolean;
  globalOffsetMs?: number;
  onSetGlobalOffset?: (offsetMs: number) => void;
  onOpenSettings?: () => void;
  onOpenLyricsSearch?: () => void;
}

function AppleMusicIcon({ isLight }: { isLight: boolean }) {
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

export function NowPlayingDock({
  playback,
  positionMs,
  lyrics,
  theme,
  isIdle,
  compactMode,
  settingsOpen,
  globalOffsetMs = 0,
  onSetGlobalOffset,
  onOpenSettings,
  onOpenLyricsSearch,
}: NowPlayingDockProps) {
  const [hovered, setHovered] = useState(false);

  if (isIdlePlayback(playback)) return null;

  const isLight = theme === "light";
  const durationMs = Math.max(1000, playback.durationMs || 180000);
  const progressPct = Math.max(0, Math.min(100, (positionMs / durationMs) * 100));

  const shouldFade = isIdle && playback.isPlaying && !settingsOpen && !hovered;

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
              {!compactMode && lyrics?.lowConfidence && onOpenLyricsSearch && (
                <button
                  type="button"
                  onClick={onOpenLyricsSearch}
                  title={`Provider (${lyrics.sourceName}) duration differs${
                    lyrics.durationDiffMs
                      ? ` (${lyrics.durationDiffMs > 0 ? "+" : ""}${(
                          lyrics.durationDiffMs / 1000
                        ).toFixed(1)}s)`
                      : ""
                  } — click to pick a better match`}
                  className={`mr-1 flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                    isLight
                      ? "border-amber-600/30 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25"
                      : "border-amber-400/30 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                  }`}
                >
                  <AlertTriangle className="h-3 w-3" />
                  Approx Match
                </button>
              )}

              {!compactMode && onSetGlobalOffset && (
                <div
                  className={`mr-1 flex items-center gap-2 rounded-full border px-2.5 py-1 ${
                    isLight
                      ? "border-black/10 bg-black/[0.04] text-zinc-700"
                      : "border-white/10 bg-white/[0.05] text-zinc-300"
                  }`}
                  title="Global Lyric Timing Offset (-3.0s to +3.0s · [ / ] ±50ms)"
                >
                  <input
                    type="range"
                    min={-3000}
                    max={3000}
                    step={50}
                    value={Math.max(-3000, Math.min(3000, globalOffsetMs))}
                    onChange={(e) => onSetGlobalOffset(parseInt(e.target.value, 10))}
                    aria-label="Global Lyric Timing Offset"
                    className="h-1 w-20 cursor-pointer accent-current sm:w-28"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (globalOffsetMs !== 0) onSetGlobalOffset(0);
                    }}
                    title={
                      globalOffsetMs !== 0
                        ? "Click to reset global offset to 0.00s"
                        : "Global lyric timing offset"
                    }
                    className="font-time min-w-[3rem] text-right text-[10px] opacity-85 hover:opacity-100"
                  >
                    {globalOffsetMs > 0 ? "+" : ""}
                    {(globalOffsetMs / 1000).toFixed(2)}s
                  </button>
                </div>
              )}

              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="Apple Music — Settings (S)"
                  aria-label="Apple Music — Settings (S)"
                  className={iconBtn}
                >
                  <AppleMusicIcon isLight={isLight} />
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
              className={`relative h-[3px] flex-1 overflow-hidden rounded-full cursor-default ${
                isLight ? "bg-black/12" : "bg-white/15"
              }`}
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
