import {
  Camera,
  Check,
  Maximize2,
  Moon,
  Pause,
  PictureInPicture2,
  Pin,
  Play,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { VISUAL_MODES } from "../lib/modes";
import { isTauriRuntime } from "../lib/tauri";
import type { CameraAngle, ResolvedTheme, VisualMode } from "../types/verse";

interface DesktopContextMenuProps {
  position: { x: number; y: number } | null;
  visualMode: VisualMode;
  cameraAngle: CameraAngle;
  theme: ResolvedTheme;
  isDemo: boolean;
  isPlaying: boolean;
  alwaysOnTop: boolean;
  compactMode: boolean;
  isFullscreen: boolean;
  onClose: () => void;
  onSelectMode: (mode: VisualMode) => void;
  onToggleCameraAngle: () => void;
  onToggleTheme: () => void;
  onToggleDemoPlay: () => void;
  onDemoPrev: () => void;
  onDemoNext: () => void;
  onToggleAlwaysOnTop: () => void;
  onToggleCompact: () => void;
  onToggleFullscreen: () => void;
  onOpenSettings: () => void;
}

export function DesktopContextMenu({
  position,
  visualMode,
  cameraAngle,
  theme,
  isDemo,
  isPlaying,
  alwaysOnTop,
  compactMode,
  isFullscreen,
  onClose,
  onSelectMode,
  onToggleCameraAngle,
  onToggleTheme,
  onToggleDemoPlay,
  onDemoPrev,
  onDemoNext,
  onToggleAlwaysOnTop,
  onToggleCompact,
  onToggleFullscreen,
  onOpenSettings,
}: DesktopContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!position) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [position, onClose]);

  if (!position) return null;

  const isLight = theme === "light";
  const inTauri = isTauriRuntime();

  const menuWidth = 280;
  const maxHeight =
    typeof window !== "undefined" ? Math.max(220, window.innerHeight - 24) : 520;
  const approxHeight = Math.min(maxHeight, isDemo ? 430 : 340);
  const left = Math.max(
    12,
    Math.min(
      position.x,
      (typeof window !== "undefined" ? window.innerWidth : 800) - menuWidth - 12
    )
  );
  const top = Math.max(
    12,
    Math.min(
      position.y,
      (typeof window !== "undefined" ? window.innerHeight : 600) - approxHeight - 12
    )
  );

  const itemClass = `flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition ${
    isLight
      ? "text-zinc-800 hover:bg-black/6"
      : "text-zinc-200 hover:bg-white/10"
  }`;

  const dividerClass = `my-1.5 border-t ${
    isLight ? "border-black/8" : "border-white/10"
  }`;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="VERSE Stage Context Menu"
      style={{ left, top, width: menuWidth, maxHeight }}
      className={`verse-scroll fixed z-50 overflow-y-auto rounded-2xl border p-1.5 shadow-2xl backdrop-blur-2xl ${
        isLight
          ? "border-black/10 bg-[#f8f5ee]/94 text-zinc-900 shadow-black/15"
          : "border-white/12 bg-[#0d1017]/92 text-zinc-100 shadow-black/70"
      }`}
    >
      <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] opacity-50">
        Visual Stage
      </div>

      <div className="grid grid-cols-2 gap-1 px-0.5 pb-0.5">
        {VISUAL_MODES.map((m) => {
          const active = visualMode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => {
                onSelectMode(m.id);
                onClose();
              }}
              className={`rounded-lg px-2 py-1.5 text-left text-[11px] transition ${
                active
                  ? isLight
                    ? "bg-zinc-900 text-white"
                    : "bg-white/16 text-white"
                  : isLight
                  ? "text-zinc-800 hover:bg-black/6"
                  : "text-zinc-300 hover:bg-white/10"
              }`}
            >
              <span className="block truncate">{m.label}</span>
            </button>
          );
        })}
      </div>

      {isDemo && (
        <>
          <div className={dividerClass} />
          <div className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] opacity-50">
            Demo Playback
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onToggleDemoPlay();
              onClose();
            }}
            className={itemClass}
          >
            <span className="flex items-center gap-2">
              {isPlaying ? (
                <Pause className="h-3.5 w-3.5 opacity-75" />
              ) : (
                <Play className="h-3.5 w-3.5 opacity-75" />
              )}
              <span>{isPlaying ? "Pause Demo" : "Play Demo"}</span>
            </span>
            <kbd className="font-time text-[10px] opacity-55">Space</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onDemoPrev();
              onClose();
            }}
            className={itemClass}
          >
            <span className="flex items-center gap-2">
              <SkipBack className="h-3.5 w-3.5 opacity-75" />
              <span>Previous Track</span>
            </span>
            <kbd className="font-time text-[10px] opacity-55">P</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onDemoNext();
              onClose();
            }}
            className={itemClass}
          >
            <span className="flex items-center gap-2">
              <SkipForward className="h-3.5 w-3.5 opacity-75" />
              <span>Next Track</span>
            </span>
            <kbd className="font-time text-[10px] opacity-55">N</kbd>
          </button>
        </>
      )}

      <div className={dividerClass} />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleCameraAngle();
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-2">
          <Camera className="h-3.5 w-3.5 opacity-75" />
          <span>
            Switch to {cameraAngle === "closeup" ? "Wide Orbit" : "Close-Up"} Camera
          </span>
        </span>
        <kbd className="font-time text-[10px] opacity-55">C</kbd>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleTheme();
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-2">
          {isLight ? (
            <Moon className="h-3.5 w-3.5 opacity-75" />
          ) : (
            <Sun className="h-3.5 w-3.5 opacity-75" />
          )}
          <span>Switch to {isLight ? "Dark" : "Light"} Theme</span>
        </span>
        <kbd className="font-time text-[10px] opacity-55">L</kbd>
      </button>

      {inTauri && (
        <>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={alwaysOnTop}
            onClick={() => {
              onToggleAlwaysOnTop();
              onClose();
            }}
            className={itemClass}
          >
            <span className="flex items-center gap-2">
              <Pin className="h-3.5 w-3.5 opacity-75" />
              <span>Always on Top</span>
            </span>
            <span className="flex items-center gap-1.5 text-[10px] opacity-55">
              {alwaysOnTop && <Check className="h-3 w-3" />}
              <kbd className="font-time">T</kbd>
            </span>
          </button>

          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={compactMode}
            onClick={() => {
              onToggleCompact();
              onClose();
            }}
            className={itemClass}
          >
            <span className="flex items-center gap-2">
              <PictureInPicture2 className="h-3.5 w-3.5 opacity-75" />
              <span>Compact Mini-Player</span>
            </span>
            <span className="flex items-center gap-1.5 text-[10px] opacity-55">
              {compactMode && <Check className="h-3 w-3" />}
              <kbd className="font-time">M</kbd>
            </span>
          </button>
        </>
      )}

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={isFullscreen}
        onClick={() => {
          onToggleFullscreen();
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-2">
          <Maximize2 className="h-3.5 w-3.5 opacity-75" />
          <span>{isFullscreen ? "Exit Fullscreen" : "Fullscreen"}</span>
        </span>
        <kbd className="font-time text-[10px] opacity-55">F</kbd>
      </button>

      <div className={dividerClass} />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenSettings();
          onClose();
        }}
        className={itemClass}
      >
        <span className="flex items-center gap-2">
          <SlidersHorizontal className="h-3.5 w-3.5 opacity-75" />
          <span>VERSE Studio Settings…</span>
        </span>
        <kbd className="font-time text-[10px] opacity-55">S</kbd>
      </button>
    </div>
  );
}
