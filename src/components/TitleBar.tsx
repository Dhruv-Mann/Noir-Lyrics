import {
  Copy,
  Maximize2,
  Minimize2,
  Minus,
  PictureInPicture2,
  Pin,
  PinOff,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getModeMeta, VISUAL_MODES } from "../lib/modes";
import {
  closeWindow,
  isTauriRuntime,
  minimizeWindow,
  startWindowDragging,
  toggleMaximizeWindow,
} from "../lib/tauri";
import type { ResolvedTheme, VisualMode } from "../types/noirLyrics";

interface TitleBarProps {
  visualMode: VisualMode;
  theme: ResolvedTheme;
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

export function TitleBar({
  visualMode,
  theme,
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
        {/* Left: Invisible drag spacer */}
        <div data-tauri-drag-region className="hidden min-w-0 sm:block sm:flex-1" />

        {/* Center: Clean Mode Name Pill + Minimal Mode Selector Popover */}
        <div ref={stageWrapperRef} className="relative flex items-center">
          <button
            type="button"
            aria-expanded={galleryOpen}
            aria-haspopup="dialog"
            onClick={() => setGalleryOpen((prev) => !prev)}
            title="Select visual mode"
            className={`rounded-full border px-3.5 py-1 text-[11px] font-medium tracking-wide backdrop-blur-xl transition-colors ${
              isLight
                ? "border-black/10 bg-white/70 text-zinc-900 hover:bg-white/90"
                : "border-[#F2EDE4]/12 bg-[#0A0A0B]/70 text-[#F2EDE4] hover:border-[#C9A96A]/45"
            }`}
          >
            <span className="hidden sm:inline">{activeMeta.label}</span>
            <span className="inline sm:hidden">{activeMeta.shortLabel}</span>
          </button>

          {galleryOpen && (
            <div
              role="dialog"
              aria-label="Visual Stage Selector"
              className={`noir-scroll fixed left-1/2 top-13 z-50 max-h-[calc(100vh-76px)] w-56 -translate-x-1/2 overflow-y-auto rounded-2xl border p-1.5 shadow-2xl backdrop-blur-2xl ${
                isLight
                  ? "border-black/10 bg-[#faf7f0]/95 text-zinc-900 shadow-black/15"
                  : "border-[#F2EDE4]/12 bg-[#0A0A0B]/95 text-[#F2EDE4] shadow-black/80"
              }`}
            >
              <div className="space-y-0.5">
                {VISUAL_MODES.map((m) => {
                  const active = m.id === visualMode;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        onSelectMode(m.id);
                        setGalleryOpen(false);
                      }}
                      className={`w-full rounded-xl px-3 py-2 text-center text-xs font-medium transition ${
                        active
                          ? isLight
                            ? "bg-zinc-900 text-white"
                            : "bg-white/14 text-white"
                          : "hover:bg-current/5"
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right: Utility & Native Window Controls */}
        <div className="flex flex-1 items-center justify-end gap-1">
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
