import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Maximize2,
  Minimize2,
  Minus,
  Network,
  PictureInPicture2,
  Pin,
  PinOff,
  SlidersHorizontal,
  Square,
  Tv,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { rgbToCss } from "../lib/colorExtract";
import { cycleVisualMode, getModeMeta, VISUAL_MODES } from "../lib/modes";
import {
  closeWindow,
  isTauriRuntime,
  minimizeWindow,
  startWindowDragging,
  toggleMaximizeWindow,
} from "../lib/tauri";
import type { ColorPalette, ResolvedTheme, VisualMode } from "../types/verse";

interface TitleBarProps {
  visualMode: VisualMode;
  theme: ResolvedTheme;
  palette: ColorPalette;
  isIdle: boolean;
  isWindowFocused: boolean;
  isMaximized: boolean;
  isFullscreen: boolean;
  alwaysOnTop: boolean;
  compactMode: boolean;
  settingsOpen: boolean;
  onSelectMode: (mode: VisualMode) => void;
  onToggleCompact: () => void;
  onToggleAlwaysOnTop: () => void;
  onToggleFullscreen: () => void;
  onToggleSettings: () => void;
}

export function getModeIcon(id: VisualMode) {
  switch (id) {
    case "neural":
      return Network;
    case "retro":
    default:
      return Tv;
  }
}

export function TitleBar({
  visualMode,
  theme,
  palette,
  isIdle,
  isWindowFocused,
  isMaximized,
  isFullscreen,
  alwaysOnTop,
  compactMode,
  settingsOpen,
  onSelectMode,
  onToggleCompact,
  onToggleAlwaysOnTop,
  onToggleFullscreen,
  onToggleSettings,
}: TitleBarProps) {
  const [galleryOpen, setGalleryOpen] = useState(false);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);

  const isLight = theme === "light";
  const inTauri = isTauriRuntime();
  const faded = isIdle && !settingsOpen && !galleryOpen;

  const activeMeta = getModeMeta(visualMode);
  const ActiveIcon = getModeIcon(visualMode);

  useEffect(() => {
    if (!galleryOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        stageWrapperRef.current &&
        !stageWrapperRef.current.contains(e.target as Node)
      ) {
        setGalleryOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setGalleryOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [galleryOpen]);

  const surfaceText = isLight ? "text-zinc-800" : "text-zinc-100";
  const mutedBtn = isLight
    ? "text-zinc-600 hover:bg-black/6 hover:text-zinc-950"
    : "text-zinc-400 hover:bg-white/10 hover:text-white";

  return (
    <>
      {/* Persistent top drag strip so the frameless window stays draggable even when chrome auto-fades */}
      {inTauri && !isFullscreen && (
        <div
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button === 0 && e.detail === 1) {
              void startWindowDragging();
            }
          }}
          onDoubleClick={() => void toggleMaximizeWindow()}
          className="fixed inset-x-0 top-0 z-20 h-3.5"
        />
      )}

      <header
        data-tauri-drag-region
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest("button, [role='dialog']")) return;
          if (e.button === 0 && e.detail === 1) {
            void startWindowDragging();
          }
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button, [role='dialog']")) return;
          if (inTauri) void toggleMaximizeWindow();
        }}
        className={`fixed inset-x-0 top-0 z-30 flex h-12 items-center justify-between px-3.5 transition-all duration-500 sm:px-5 ${
          faded
            ? "pointer-events-none -translate-y-1 opacity-0"
            : isWindowFocused
            ? "translate-y-0 opacity-100"
            : "translate-y-0 opacity-75"
        }`}
      >
        {/* Left: VERSE wordmark */}
        <div data-tauri-drag-region className="flex items-center gap-2.5 pr-2">
          <span
            className="h-2 w-2 rounded-full transition-colors duration-500"
            style={{
              backgroundColor: rgbToCss(palette.accent, 0.95),
              boxShadow: `0 0 10px ${rgbToCss(palette.glow, 0.7)}`,
            }}
          />
          <span
            data-tauri-drag-region
            className={`font-display text-lg font-semibold tracking-[0.22em] ${surfaceText}`}
          >
            VERSE
          </span>
        </div>

        {/* Center: Active Stage Pill + Stage Gallery Popover */}
        <div ref={stageWrapperRef} className="relative flex items-center">
          <div
            className={`flex items-center rounded-full border p-0.5 backdrop-blur-xl transition-colors ${
              isLight
                ? "border-black/10 bg-white/70"
                : "border-white/12 bg-black/50"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectMode(cycleVisualMode(visualMode, -1))}
              title="Previous Visual Stage ([)"
              aria-label="Previous Visual Stage"
              className={`rounded-full p-1 transition-colors ${mutedBtn}`}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              aria-expanded={galleryOpen}
              aria-haspopup="dialog"
              onClick={() => setGalleryOpen((prev) => !prev)}
              title="Open Visual Stage Gallery (Keys 1–2)"
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium tracking-wide transition-colors sm:px-3 ${
                isLight
                  ? "text-zinc-900 hover:bg-black/5"
                  : "text-zinc-100 hover:bg-white/10"
              }`}
            >
              <ActiveIcon
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: rgbToCss(palette.accent, 0.95) }}
              />
              <span className="hidden sm:inline">{activeMeta.label}</span>
              <span className="inline sm:hidden">{activeMeta.shortLabel}</span>
              <kbd className="hidden rounded border border-current/15 px-1 font-time text-[9px] opacity-65 sm:inline-block">
                {activeMeta.shortcut}
              </kbd>
              <ChevronDown
                className={`h-3 w-3 opacity-60 transition-transform duration-200 ${
                  galleryOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            <button
              type="button"
              onClick={() => onSelectMode(cycleVisualMode(visualMode, 1))}
              title="Next Visual Stage (])"
              aria-label="Next Visual Stage"
              className={`rounded-full p-1 transition-colors ${mutedBtn}`}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Floating Visual Stage Gallery Popover */}
          {galleryOpen && (
            <div
              role="dialog"
              aria-label="Visual Stage Gallery"
              className={`verse-scroll fixed left-1/2 top-13 z-50 max-h-[calc(100vh-76px)] w-[min(430px,calc(100vw-24px))] -translate-x-1/2 overflow-y-auto rounded-2xl border p-3 shadow-2xl backdrop-blur-2xl ${
                isLight
                  ? "border-black/10 bg-[#faf7f0]/95 text-zinc-900 shadow-black/15"
                  : "border-white/12 bg-[#0b0d14]/94 text-zinc-100 shadow-black/80"
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between px-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] opacity-55">
                <span>Visual Stages</span>
                <span className="font-time">1–{VISUAL_MODES.length}</span>
              </div>
              <div className="space-y-1">
                {VISUAL_MODES.map((m) => {
                  const Icon = getModeIcon(m.id);
                  const active = m.id === visualMode;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        onSelectMode(m.id);
                        setGalleryOpen(false);
                      }}
                      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition ${
                        active
                          ? isLight
                            ? "border-zinc-900 bg-zinc-900 text-white"
                            : "border-white/25 bg-white/12 text-white"
                          : "border-transparent hover:bg-current/5"
                      }`}
                    >
                      <Icon
                        className="h-4 w-4 shrink-0"
                        style={{
                          color: active
                            ? undefined
                            : rgbToCss(palette.accent, 0.9),
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold">{m.label}</div>
                        <div className="truncate text-[11px] opacity-65">
                          {m.tagline}
                        </div>
                      </div>
                      <kbd className="rounded border border-current/20 px-1.5 py-0.5 font-time text-[10px] opacity-70">
                        {m.shortcut}
                      </kbd>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right: Utility & Native Window Controls */}
        <div className="flex items-center gap-1">
          {inTauri && (
            <>
              <button
                type="button"
                aria-pressed={compactMode}
                onClick={onToggleCompact}
                title="Compact Floating Window (M)"
                className={`rounded-full p-1.5 transition-colors ${
                  compactMode
                    ? isLight
                      ? "bg-zinc-900 text-white"
                      : "bg-white/18 text-white"
                    : mutedBtn
                }`}
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                aria-pressed={alwaysOnTop}
                onClick={onToggleAlwaysOnTop}
                title="Always on Top (T)"
                className={`rounded-full p-1.5 transition-colors ${
                  alwaysOnTop
                    ? isLight
                      ? "bg-zinc-900 text-white"
                      : "bg-white/18 text-white"
                    : mutedBtn
                }`}
              >
                {alwaysOnTop ? (
                  <Pin className="h-3.5 w-3.5" />
                ) : (
                  <PinOff className="h-3.5 w-3.5" />
                )}
              </button>
            </>
          )}

          <button
            type="button"
            aria-pressed={isFullscreen}
            onClick={onToggleFullscreen}
            title="Fullscreen (F / F11)"
            className={`rounded-full p-1.5 transition-colors ${
              isFullscreen
                ? isLight
                  ? "bg-zinc-900 text-white"
                  : "bg-white/18 text-white"
                : mutedBtn
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            aria-pressed={settingsOpen}
            onClick={onToggleSettings}
            title="Settings (S or Ctrl/Cmd+,)"
            className={`rounded-full p-1.5 transition-colors ${
              settingsOpen
                ? isLight
                  ? "bg-zinc-900 text-white"
                  : "bg-white/18 text-white"
                : mutedBtn
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          {inTauri && (
            <div className="ml-1 flex items-center gap-0.5 border-l border-current/10 pl-1.5">
              <button
                type="button"
                onClick={() => void minimizeWindow()}
                title="Minimize"
                aria-label="Minimize window"
                className={`rounded-full p-1.5 transition-colors ${mutedBtn}`}
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void toggleMaximizeWindow()}
                title={isMaximized ? "Restore Down" : "Maximize"}
                aria-label={isMaximized ? "Restore window" : "Maximize window"}
                className={`hidden rounded-full p-1.5 transition-colors sm:inline-flex ${mutedBtn}`}
              >
                {isMaximized ? (
                  <Copy className="h-3 w-3" />
                ) : (
                  <Square className="h-3 w-3" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void closeWindow()}
                title="Close"
                aria-label="Close window"
                className={`rounded-full p-1.5 transition-colors ${
                  isLight
                    ? "text-zinc-600 hover:bg-rose-500/15 hover:text-rose-700"
                    : "text-zinc-400 hover:bg-rose-500/20 hover:text-rose-300"
                }`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>
    </>
  );
}
