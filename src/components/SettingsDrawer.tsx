import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Database,
  FileDown,
  FolderOpen,
  HelpCircle,
  Info,
  Keyboard,
  Monitor,
  Moon,
  RotateCcw,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { VISUAL_MODES } from "../lib/modes";
import { isIdlePlayback } from "../lib/tauri";
import type {
  AppSettings,
  CacheStats,
  CameraAngle,
  CinematicIntensity,
  PlaybackState,
  PlatformCapabilities,
  ResolvedTheme,
} from "../types/noirLyrics";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface SettingsDrawerProps {
  open: boolean;
  settings: AppSettings;
  cacheStats?: CacheStats | null;
  resolvedTheme: ResolvedTheme;
  playback: PlaybackState;
  capabilities: PlatformCapabilities | null;
  osReducedMotion: boolean;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRefreshCacheStats?: () => Promise<void>;
  onClearCache?: () => Promise<void>;
  onResetAppData?: () => Promise<void>;
  onExportSyncTrace?: () => Promise<string>;
  onOpenLogsFolder?: () => Promise<string>;
  onShowGuide?: () => void;
  onOpenAbout?: () => void;
}

const SHORTCUTS = [
  { keys: "[ / ]", action: "Nudge Song Sync (-50ms / +50ms, saved per song)" },
  { keys: "- / +", action: "Nudge Song Sync (-100ms / +100ms)" },
  { keys: "C", action: "Switch Camera Angle (Close-Up / Orbit)" },
  { keys: "F or F11", action: "Toggle Fullscreen" },
  { keys: "T", action: "Toggle Always on Top" },
  { keys: "M", action: "Toggle Compact Floating Mode" },
  { keys: "L", action: "Toggle Dark / Light Theme" },
  { keys: "S or Ctrl/Cmd+,", action: "Toggle or Close Settings" },
  { keys: "Right-Click", action: "Open Quick Stage Context Menu" },
];

export function SettingsDrawer({
  open,
  settings,
  cacheStats,
  resolvedTheme,
  playback,
  capabilities,
  osReducedMotion,
  onClose,
  onUpdateSettings,
  onRefreshCacheStats,
  onClearCache,
  onResetAppData,
  onExportSyncTrace,
  onOpenLogsFolder,
  onShowGuide,
  onOpenAbout,
}: SettingsDrawerProps) {
  const [traceNotice, setTraceNotice] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  useEffect(() => {
    if (open) {
      setConfirmReset(false);
      void onRefreshCacheStats?.();
    }
  }, [open, onRefreshCacheStats]);
  const isLight = resolvedTheme === "light";
  const panelStyle = isLight
    ? "border-black/10 bg-[#f8f5ee]/94 text-zinc-900"
    : "border-[#F2EDE4]/10 bg-[#0A0A0B]/95 text-[#F2EDE4]";
  const cardStyle = isLight
    ? "border-black/8 bg-black/[0.03]"
    : "border-[#F2EDE4]/8 bg-[#F2EDE4]/[0.03]";
  const mutedText = isLight ? "text-zinc-600" : "text-[#F2EDE4]/60";

  const hasActiveTrack = !isIdlePlayback(playback);
  const isBuffering =
    hasActiveTrack && playback.playbackStatus === "buffering";
  const isPlayingNow =
    hasActiveTrack &&
    playback.isPlaying &&
    playback.playbackStatus !== "buffering";
  const syncBadgeLabel = isPlayingNow
    ? "Playing Now"
    : isBuffering
    ? "Buffering Audio"
    : "Listening";

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            onClick={onClose}
            className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]"
          />

          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label="Noir-Lyrics Settings"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 34 }}
            className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l shadow-2xl backdrop-blur-2xl ${panelStyle}`}
          >
            <div className="flex items-center justify-between border-b border-current/10 px-5 py-4">
              <div>
                <h2 className="font-display text-xl font-semibold tracking-wide">
                  Noir-Lyrics
                </h2>
                <p className={`text-xs ${mutedText}`}>
                  Visual stage, playback source &amp; typography
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-full p-1.5 opacity-70 transition hover:bg-current/10 hover:opacity-100"
                title="Close Settings (Esc)"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="noir-scroll flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm">
              {/* Theme & Visual Mode */}
              <section className={`space-y-3 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-[0.16em] opacity-75">
                    Theme
                  </span>
                  <div className="flex gap-1">
                    {(["system", "dark", "light"] as const).map((t) => {
                      const active = settings.theme === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onUpdateSettings({ theme: t })}
                          className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium capitalize transition ${
                            active
                              ? isLight
                                ? "bg-zinc-900 text-white"
                                : "bg-white text-zinc-950"
                              : "opacity-65 hover:opacity-100"
                          }`}
                        >
                          {t === "system" ? (
                            <Monitor className="h-3 w-3" />
                          ) : t === "dark" ? (
                            <Moon className="h-3 w-3" />
                          ) : (
                            <Sun className="h-3 w-3" />
                          )}
                          {t}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.16em] opacity-75">
                    Visual Stage
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {VISUAL_MODES.map((m) => {
                      const active = settings.visualMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onUpdateSettings({ visualMode: m.id })}
                          className={`rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                            active
                              ? isLight
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-white/30 bg-white/15 text-white"
                              : "border-current/10 opacity-75 hover:opacity-100"
                          }`}
                        >
                          <span className="block truncate">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>

              {/* Living Universe & Typography Controls */}
              <section className={`space-y-4 rounded-2xl border p-4 ${cardStyle}`}>
                <div>
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.14em] opacity-75">
                    Cinematic Intensity
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "low", label: "Low" },
                        { id: "medium", label: "Medium" },
                        { id: "insane", label: "Insane" },
                      ] as { id: CinematicIntensity; label: string }[]
                    ).map((tier) => {
                      const active = settings.cinematicIntensity === tier.id;
                      return (
                        <button
                          key={tier.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            onUpdateSettings({ cinematicIntensity: tier.id })
                          }
                          className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                            active
                              ? isLight
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-white/30 bg-white/16 text-white"
                              : "border-current/10 opacity-70 hover:opacity-100"
                          }`}
                        >
                          {tier.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.14em] opacity-75">
                    Camera Angle
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "closeup", label: "Close-Up" },
                        { id: "orbital", label: "Wide Orbit" },
                      ] as { id: CameraAngle; label: string }[]
                    ).map((opt) => {
                      const active = (settings.cameraAngle ?? "closeup") === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onUpdateSettings({ cameraAngle: opt.id })}
                          className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                            active
                              ? isLight
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-white/30 bg-white/16 text-white"
                              : "border-current/10 opacity-70 hover:opacity-100"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-semibold uppercase tracking-[0.14em] opacity-75">
                      Particle Intensity
                    </span>
                    <span className="font-time opacity-80">
                      {Math.round(settings.particleIntensity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.particleIntensity}
                    onChange={(e) =>
                      onUpdateSettings({
                        particleIntensity: parseFloat(e.target.value),
                      })
                    }
                    className="w-full accent-current"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-semibold uppercase tracking-[0.14em] opacity-75">
                      Font Scale
                    </span>
                    <span className="font-time opacity-80">
                      {Math.round(settings.fontScale * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.75}
                    max={1.45}
                    step={0.05}
                    value={settings.fontScale}
                    onChange={(e) =>
                      onUpdateSettings({
                        fontScale: parseFloat(e.target.value),
                      })
                    }
                    className="w-full accent-current"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-semibold uppercase tracking-[0.14em] opacity-75">
                      Speaker / Output Latency
                    </span>
                    <div className="flex items-center gap-2">
                      {(settings.audioLatencyMs ?? 0) !== 0 && (
                        <button
                          type="button"
                          onClick={() => onUpdateSettings({ audioLatencyMs: 0 })}
                          className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider opacity-70 transition-opacity hover:bg-white/10 hover:opacity-100"
                        >
                          Reset
                        </button>
                      )}
                      <span className="font-time opacity-80">
                        {settings.audioLatencyMs ?? 0}ms
                      </span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={-500}
                    max={1000}
                    step={10}
                    value={settings.audioLatencyMs ?? 0}
                    onChange={(e) =>
                      onUpdateSettings({
                        audioLatencyMs: parseInt(e.target.value, 10),
                      })
                    }
                    className="w-full accent-current"
                  />
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                    {[
                      { label: "Wired (0ms)", val: 0 },
                      { label: "Bluetooth (180ms)", val: 180 },
                      { label: "AirPlay (280ms)", val: 280 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => onUpdateSettings({ audioLatencyMs: preset.val })}
                        className={`rounded-full border px-2 py-0.5 transition ${
                          (settings.audioLatencyMs ?? 0) === preset.val
                            ? isLight
                              ? "border-zinc-900 bg-zinc-900 text-white"
                              : "border-white/30 bg-white/15 text-white"
                            : "border-current/15 opacity-70 hover:opacity-100"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-semibold uppercase tracking-[0.14em] opacity-75">
                      Global Base Offset
                    </span>
                    <div className="flex items-center gap-2">
                      {(settings.lyricOffsetMs ?? 0) !== 0 && (
                        <button
                          type="button"
                          onClick={() => onUpdateSettings({ lyricOffsetMs: 0 })}
                          className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider opacity-70 transition-opacity hover:bg-white/10 hover:opacity-100"
                        >
                          Reset
                        </button>
                      )}
                      <span className="font-time opacity-80">
                        {(settings.lyricOffsetMs ?? 0) > 0 ? "+" : ""}
                        {((settings.lyricOffsetMs ?? 0) / 1000).toFixed(2)}s
                      </span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={-3000}
                    max={3000}
                    step={50}
                    value={settings.lyricOffsetMs ?? 0}
                    onChange={(e) =>
                      onUpdateSettings({
                        lyricOffsetMs: parseInt(e.target.value, 10),
                      })
                    }
                    className="w-full accent-current"
                  />
                  <div className="mt-1 flex justify-between text-[10px] opacity-50">
                    <span>-3.0s Delay</span>
                    <span>Live (0.0s)</span>
                    <span>+3.0s Advance</span>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between">
                  <div>
                    <span className="block text-xs font-medium">
                      Visual Effects
                    </span>
                    <span className={`text-[11px] ${mutedText}`}>
                      Volumetric nebula, starfield &amp; semantic particle bursts
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.visualEffectsEnabled}
                    onChange={(e) =>
                      onUpdateSettings({
                        visualEffectsEnabled: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-current"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between">
                  <div>
                    <span className="block text-xs font-medium">
                      Word-by-Word Highlight
                    </span>
                    <span className={`text-[11px] ${mutedText}`}>
                      Illuminates individual words when timings exist
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.showWordSync}
                    onChange={(e) =>
                      onUpdateSettings({ showWordSync: e.target.checked })
                    }
                    className="h-4 w-4 accent-current"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between">
                  <div>
                    <span className="block text-xs font-medium">
                      Reduced Motion
                    </span>
                    <span className={`text-[11px] ${mutedText}`}>
                      {osReducedMotion
                        ? "OS prefers-reduced-motion is active"
                        : "Disables 3D parallax & depth transitions"}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.reducedMotion}
                    onChange={(e) =>
                      onUpdateSettings({ reducedMotion: e.target.checked })
                    }
                    className="h-4 w-4 accent-current"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between">
                  <div>
                    <span className="block text-xs font-medium">
                      Start with Windows
                    </span>
                    <span className={`text-[11px] ${mutedText}`}>
                      Off by default · launches Noir-Lyrics when signing in
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.startWithWindows ?? false}
                    onChange={(e) =>
                      onUpdateSettings({ startWithWindows: e.target.checked })
                    }
                    className="h-4 w-4 accent-current"
                  />
                </label>
              </section>

              {/* Storage, Bounded Cache & Privacy */}
              <section className={`space-y-3 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] opacity-85">
                    <Database className="h-3.5 w-3.5 text-[#C9A96A]" />
                    Cache &amp; Privacy
                  </span>
                  <span className="font-time text-[11px] opacity-80">
                    {cacheStats ? formatBytes(cacheStats.totalCacheBytes) : "—"}
                  </span>
                </div>

                {cacheStats && (
                  <div className={`grid grid-cols-2 gap-2 rounded-xl border border-current/10 bg-current/[0.03] px-3 py-2 text-[11px] ${mutedText}`}>
                    <div>
                      <span className="block text-[10px] uppercase tracking-wider opacity-70">Lyrics (max 250 / 30d)</span>
                      <span className="font-time font-medium text-current">
                        {cacheStats.lyricsEntries} tracks · {formatBytes(cacheStats.lyricsBytes)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase tracking-wider opacity-70">Artwork (max 100 MB)</span>
                      <span className="font-time font-medium text-current">
                        {cacheStats.artworkEntries} items · {formatBytes(cacheStats.artworkBytes)}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {onClearCache && (
                    <button
                      type="button"
                      onClick={() => {
                        void onClearCache().then(() =>
                          setCacheNotice("Lyrics and artwork caches cleared.")
                        );
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        isLight
                          ? "border-black/15 bg-black/[0.04] hover:bg-black/[0.08]"
                          : "border-white/15 bg-white/[0.05] hover:bg-white/[0.1]"
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Clear Cache
                    </button>
                  )}

                  {onResetAppData && (
                    !confirmReset ? (
                      <button
                        type="button"
                        onClick={() => setConfirmReset(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/20"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reset App Data
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmReset(false);
                            void onResetAppData().then(() =>
                              setCacheNotice("All settings, caches & saved offsets reset.")
                            );
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-rose-500"
                        >
                          Confirm Reset
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmReset(false)}
                          className="rounded-lg border border-current/15 px-2 py-1.5 text-[11px] opacity-75 hover:opacity-100"
                        >
                          Cancel
                        </button>
                      </div>
                    )
                  )}
                </div>

                {cacheNotice && (
                  <p className="text-[11px] text-[#C9A96A]">{cacheNotice}</p>
                )}

                <p className={`text-[11px] leading-relaxed ${mutedText}`}>
                  Zero accounts, zero analytics, zero background telemetry. Only track metadata
                  (title, artist, album, duration) is sent to lyric providers during lookups.
                </p>
              </section>

              {/* Apple Music Exclusive Sync Status */}
              <section className={`space-y-3 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] opacity-85">
                    <span
                      className="h-2 w-2 rounded-full bg-[#C9A96A]"
                      style={{
                        boxShadow: isPlayingNow
                          ? "0 0 8px rgba(201, 169, 106, 0.75)"
                          : undefined,
                      }}
                    />
                    Apple Music Sync
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                      isPlayingNow
                        ? isLight
                          ? "bg-emerald-500/15 text-emerald-700"
                          : "bg-emerald-500/20 text-emerald-300"
                        : isBuffering
                        ? isLight
                          ? "bg-amber-500/15 text-amber-800"
                          : "bg-amber-500/20 text-amber-300"
                        : "bg-current/10 opacity-70"
                    }`}
                  >
                    {syncBadgeLabel}
                  </span>
                </div>

                <p className={`text-[11px] leading-relaxed ${mutedText}`}>
                  Noir-Lyrics reads live Apple Music playback via Windows Media
                  Session and WASAPI hardware audio metering — zero account sign-in
                  needed. Works with Apple Music for Windows. Not affiliated with or
                  endorsed by Apple Inc.
                </p>

                {(onExportSyncTrace || onOpenLogsFolder) && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {onExportSyncTrace && (
                        <button
                          type="button"
                          onClick={() => {
                            void onExportSyncTrace().then(
                              (path) => setTraceNotice(`Saved: ${path}`),
                              (err) => setTraceNotice(`Export failed: ${String(err)}`)
                            );
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                            isLight
                              ? "border-black/15 bg-black/[0.04] hover:bg-black/[0.08]"
                              : "border-white/15 bg-white/[0.05] hover:bg-white/[0.1]"
                          }`}
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          Export Sync Trace (CSV)
                        </button>
                      )}
                      {onOpenLogsFolder && (
                        <button
                          type="button"
                          onClick={() => {
                            void onOpenLogsFolder().then(
                              (path) => setTraceNotice(`Opened: ${path}`),
                              (err) => setTraceNotice(`Open failed: ${String(err)}`)
                            );
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                            isLight
                              ? "border-black/15 bg-black/[0.04] hover:bg-black/[0.08]"
                              : "border-white/15 bg-white/[0.05] hover:bg-white/[0.1]"
                          }`}
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Open Logs Folder
                        </button>
                      )}
                    </div>
                    {traceNotice && (
                      <p className={`break-all font-time text-[10px] ${mutedText}`}>
                        {traceNotice}
                      </p>
                    )}
                  </div>
                )}

                {playback.statusMessage && (
                  <p className="rounded-lg border border-current/10 bg-current/[0.04] px-2.5 py-2 text-[11px] opacity-80">
                    {playback.statusMessage}
                  </p>
                )}
              </section>

              {/* Keyboard Shortcuts */}
              <section className={`space-y-2.5 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] opacity-75">
                  <Keyboard className="h-3.5 w-3.5" />
                  Keyboard Shortcuts
                </div>
                <div className="space-y-1.5">
                  {SHORTCUTS.map((s) => (
                    <div
                      key={s.keys}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className={mutedText}>{s.action}</span>
                      <kbd className="rounded-md border border-current/15 bg-current/5 px-1.5 py-0.5 font-time text-[10px]">
                        {s.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </section>

              {/* Platform Limitations */}
              <section className={`space-y-2 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] opacity-75">
                  <Info className="h-3.5 w-3.5" />
                  Platform Notes
                </div>
                <ul className={`space-y-1.5 text-[11px] leading-relaxed ${mutedText}`}>
                  {(capabilities?.limitations ?? [
                    "Works with Apple Music for Windows. Not affiliated with or endorsed by Apple Inc.",
                    "Lyrics are queried from public catalogs and cached locally in SQLite.",
                  ]).map((note, idx) => (
                    <li key={idx}>• {note}</li>
                  ))}
                  {capabilities && (
                    <li className="pt-1 font-time text-[10px] opacity-80">
                      OS: {capabilities.os} • Apple Music:{" "}
                      {capabilities.appleMusicSupported ? "Supported" : "Unavailable"}
                    </li>
                  )}
                </ul>

                {(onShowGuide || onOpenAbout) && (
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {onShowGuide && (
                      <button
                        type="button"
                        onClick={onShowGuide}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                          isLight
                            ? "border-black/15 bg-black/[0.04] hover:bg-black/[0.08]"
                            : "border-white/15 bg-white/[0.05] hover:bg-white/[0.1]"
                        }`}
                      >
                        <HelpCircle className="h-3.5 w-3.5 text-[#C9A96A]" />
                        Show Guide
                      </button>
                    )}
                    {onOpenAbout && (
                      <button
                        type="button"
                        onClick={onOpenAbout}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                          isLight
                            ? "border-black/15 bg-black/[0.04] hover:bg-black/[0.08]"
                            : "border-white/15 bg-white/[0.05] hover:bg-white/[0.1]"
                        }`}
                      >
                        <Sparkles className="h-3.5 w-3.5 text-[#C9A96A]" />
                        About &amp; Privacy
                      </button>
                    )}
                  </div>
                )}
              </section>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
