import { AnimatePresence, motion } from "framer-motion";
import { Disc3, HelpCircle, Music2, RefreshCw, Search, Sparkles, WifiOff } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { AboutModal } from "./components/AboutModal";
import { DesktopContextMenu } from "./components/DesktopContextMenu";
import { DynamicBackdrop } from "./components/DynamicBackdrop";
import { LyricsSearchModal } from "./components/LyricsSearchModal";
import { NowPlayingDock } from "./components/NowPlayingDock";
import { OnboardingModal } from "./components/OnboardingModal";
import { SettingsDrawer } from "./components/SettingsDrawer";
import { TitleBar } from "./components/TitleBar";
import { useNoirLyricsSession } from "./hooks/useNoirLyricsSession";
import { rgbToCss } from "./lib/colorExtract";
import { findActiveLineIndex } from "./lib/lyricSync";
import { getModeMeta } from "./lib/modes";
import { getArtworkSrc, isIdlePlayback, openLogsFolder } from "./lib/tauri";

// Code-split Neural Constellation 3D stage
const NeuralConstellationMode = lazy(
  () => import("./components/modes/NeuralConstellationMode")
);

function StageLoadingFallback({
  accent,
  label,
}: {
  accent: [number, number, number];
  label: string;
}) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
      <div
        className="mb-3 h-2.5 w-2.5 animate-pulse rounded-full"
        style={{ backgroundColor: rgbToCss(accent, 0.9) }}
      />
      <span className="text-xs font-medium uppercase tracking-[0.22em] opacity-60">
        Initializing {label}
      </span>
    </div>
  );
}

export function App() {
  const session = useNoirLyricsSession();
  const {
    appReady,
    playback,
    positionMs,
    syncedPositionMs,
    effectiveOffsetMs,
    playbackClockRef,
    lyrics,
    lyricsLoading,
    settings,
    cacheStats,
    resolvedTheme,
    palette,
    capabilities,
    settingsOpen,
    setSettingsOpen,
    isIdle,
    isWindowVisible,
    isWindowFocused,
    isMaximized,
    isFullscreen,
    alwaysOnTop,
    osReducedMotion,
    effectiveReducedMotion,
    updateSettings,
    refreshCacheStats,
    clearAppCache,
    resetAllAppData,
    exportSyncTraceLog,
    setVisualMode,
    toggleCameraAngle,
    toggleTheme,
    toggleAlwaysOnTop,
    toggleFullscreen,
    toggleCompactMode,
    retryLyrics,
    selectLyricsCandidate,
    wakeChrome,
  } = session;

  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const [lyricsSearchOpen, setLyricsSearchOpen] = useState(false);
  const [onboardingForceOpen, setOnboardingForceOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  const showOnboarding =
    onboardingForceOpen || (appReady && !settings.onboardingCompleted);

  const finishOnboarding = () => {
    setOnboardingForceOpen(false);
    if (!settings.onboardingCompleted) {
      updateSettings({ onboardingCompleted: true });
    }
  };

  const isLight = resolvedTheme === "light";
  const idleTrack = isIdlePlayback(playback);
  const artworkSrc = idleTrack ? null : getArtworkSrc(playback);

  const trackKey = idleTrack ? "idle" : `${playback.trackId}-${playback.title}`;
  const modeMeta = getModeMeta(settings.visualMode);

  // Accessible live announcement for screen readers (VoiceOver / NVDA / Orca)
  const activeLineText = useMemo(() => {
    if (!lyrics || lyrics.status !== "synced" || lyrics.syncedLines.length === 0) {
      return "";
    }
    const idx = findActiveLineIndex(lyrics.syncedLines, syncedPositionMs);
    return idx >= 0 ? lyrics.syncedLines[idx].text : "";
  }, [lyrics, syncedPositionMs]);

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }
    e.preventDefault();
    wakeChrome();
    setContextMenuPos({ x: e.clientX, y: e.clientY });
  };

  const renderSyncedVisualizer = () => {
    if (!lyrics) return null;
    return (
      <NeuralConstellationMode
        playback={playback}
        positionMs={syncedPositionMs}
        playbackClockRef={playbackClockRef}
        lyrics={lyrics}
        palette={palette}
        settings={settings}
        effectiveOffsetMs={effectiveOffsetMs}
        isVisible={isWindowVisible}
        reducedMotion={effectiveReducedMotion}
      />
    );
  };

  const renderMainStage = () => {
    if (idleTrack) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
          <div
            className="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border border-[#C9A96A]/35 bg-[#C9A96A]/10 text-[#C9A96A]"
          >
            <Music2 className="h-7 w-7" />
          </div>

          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-5xl">
            {playback.title || "Waiting for Apple Music"}
          </h1>
          <p
            className={`mt-3 max-w-md text-sm leading-relaxed ${
              isLight ? "text-zinc-600" : "text-[#F2EDE4]/70"
            }`}
          >
            Open Apple Music for Windows and press Play on any song. Noir-Lyrics
            syncs automatically — zero login required.
          </p>
          <p
            className={`mt-2 max-w-md text-[11px] ${
              isLight ? "text-zinc-500" : "text-[#F2EDE4]/45"
            }`}
          >
            Works with Apple Music for Windows. Not affiliated with or endorsed by Apple Inc.
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setOnboardingForceOpen(true)}
              className="flex items-center gap-2 rounded-full border border-[#F2EDE4]/18 px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] transition hover:border-[#C9A96A]/55 hover:text-[#C9A96A]"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              Show Guide
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className={`flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] transition ${
                isLight
                  ? "bg-zinc-900 text-white hover:bg-zinc-800"
                  : "bg-[#F2EDE4] text-[#0A0A0B] hover:bg-[#C9A96A]"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Settings
            </button>
          </div>
        </div>
      );
    }

    if (lyricsLoading && !lyrics) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
          <div className="mb-4 flex items-center gap-2">
            <span
              className="h-2 w-2 animate-pulse rounded-full"
              style={{ backgroundColor: rgbToCss(palette.glow, 0.9) }}
            />
            <span className="text-xs font-medium uppercase tracking-[0.22em] opacity-60">
              Synchronizing Lyrics
            </span>
          </div>
          <p className="font-display text-2xl font-medium opacity-85 sm:text-4xl">
            {playback.title}
          </p>
          <p className="mt-1.5 text-sm opacity-55">{playback.artist}</p>
        </div>
      );
    }

    if (lyrics && lyrics.status === "synced" && lyrics.syncedLines.length > 0) {
      return (
        <AnimatePresence mode="wait">
          <motion.div
            key={settings.visualMode}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: effectiveReducedMotion ? 0.01 : 0.3 }}
            className="h-full w-full"
          >
            <Suspense
              fallback={
                <StageLoadingFallback
                  accent={palette.accent}
                  label={modeMeta.label}
                />
              }
            >
              {renderSyncedVisualizer()}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      );
    }

    if (lyrics && lyrics.status === "plain" && lyrics.plainLines.length > 0) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center px-6 sm:px-14">
          <div className="mask-fade-soft noir-scroll h-full w-full max-w-2xl overflow-y-auto py-28 text-center">
            <div className="mb-6 flex flex-wrap items-center justify-center gap-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-current/12 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.2em] opacity-60">
                Plain Lyrics · Unsynced ({lyrics.sourceName})
              </div>
              <button
                type="button"
                onClick={() => setLyricsSearchOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border border-[#C9A96A]/35 bg-[#C9A96A]/15 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#C9A96A] transition hover:bg-[#C9A96A]/25"
              >
                <Search className="h-3 w-3" />
                Find Synced Match
              </button>
            </div>
            <div
              className="font-display space-y-4 font-medium leading-relaxed"
              style={{
                fontSize: `calc(clamp(1.25rem, 2.4vw, 2rem) * ${settings.fontScale})`,
              }}
            >
              {lyrics.plainLines.map((line, i) =>
                line.trim().length === 0 ? (
                  <div key={i} className="h-4" />
                ) : (
                  <p key={i} className="opacity-90">
                    {line}
                  </p>
                )
              )}
            </div>
          </div>
        </div>
      );
    }

    if (lyrics && lyrics.status === "instrumental") {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
          <div
            className={`mb-6 flex h-24 w-24 items-center justify-center rounded-full border ${
              playback.isPlaying && !effectiveReducedMotion
                ? "animate-pulse"
                : ""
            }`}
            style={{
              borderColor: rgbToCss(palette.accent, 0.35),
              background: `radial-gradient(circle, ${rgbToCss(
                palette.glow,
                0.24
              )}, transparent 72%)`,
              boxShadow: `0 0 48px ${rgbToCss(palette.accent, 0.22)}`,
            }}
          >
            <Disc3 className="h-9 w-9 opacity-80" />
          </div>
          <span className="text-[11px] font-semibold uppercase tracking-[0.28em] opacity-55">
            Instrumental
          </span>
          <h2 className="font-display mt-2 text-3xl font-semibold sm:text-5xl">
            {playback.title}
          </h2>
          <p className="mt-1.5 text-sm opacity-60">{playback.artist}</p>
        </div>
      );
    }

    const isOfflineError = lyrics?.status === "error";
    const isPausedEmpty = !playback.isPlaying && !lyrics;

    return (
      <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
        <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-[#C9A96A]">
          {isOfflineError && <WifiOff className="h-3.5 w-3.5" />}
          <span>
            {isOfflineError
              ? "Offline or Catalog Unreachable"
              : isPausedEmpty
              ? "Playback Paused in Apple Music"
              : "No Synced Lyrics Found"}
          </span>
        </div>
        <h2 className="font-display mt-2 max-w-xl text-3xl font-semibold sm:text-5xl">
          {playback.title}
        </h2>
        <p className="mt-1.5 text-sm opacity-65">{playback.artist}</p>
        <p className="mt-3 max-w-md text-xs leading-relaxed opacity-60">
          {isOfflineError
            ? lyrics?.message ||
              "Check your internet connection or firewall — Noir-Lyrics retries automatically when online."
            : isPausedEmpty
            ? "Press Play in Apple Music for Windows to resume synchronized playback, or search manually below."
            : lyrics?.message ||
              "Automatic lookup found no timed lyrics for this release. Use Search Lyrics with a simpler title."}
        </p>

        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setLyricsSearchOpen(true)}
            className="flex items-center gap-1.5 rounded-full bg-[#F2EDE4] px-4 py-2 text-xs font-semibold text-[#0A0A0B] transition hover:bg-[#C9A96A]"
          >
            <Search className="h-3.5 w-3.5" />
            Search Lyrics
          </button>
          <button
            type="button"
            onClick={retryLyrics}
            className="flex items-center gap-1.5 rounded-full border border-current/15 px-4 py-2 text-xs font-medium opacity-85 transition hover:border-[#C9A96A]/50 hover:opacity-100"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                lyricsLoading && !effectiveReducedMotion ? "animate-spin" : ""
              }`}
            />
            {lyricsLoading ? "Reconnecting…" : "Retry Lookup"}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      onMouseMove={wakeChrome}
      onContextMenu={handleStageContextMenu}
      className={`relative h-screen w-screen overflow-hidden ${
        isLight ? "bg-[#f4f1ea] text-[#15161b]" : "bg-[#0A0A0B] text-[#F2EDE4]"
      }`}
    >
      <DynamicBackdrop
        artworkUrl={artworkSrc}
        trackKey={trackKey}
        palette={palette}
        theme={resolvedTheme}
        visualMode={settings.visualMode}
        intensity={settings.animationIntensity}
        isPlaying={playback.isPlaying}
        reducedMotion={effectiveReducedMotion}
      />

      <TitleBar
        visualMode={settings.visualMode}
        theme={resolvedTheme}
        isIdle={isIdle}
        isWindowFocused={isWindowFocused}
        isMaximized={isMaximized}
        isFullscreen={isFullscreen}
        alwaysOnTop={alwaysOnTop}
        compactMode={settings.compactMode}
        settingsOpen={settingsOpen}
        onSelectMode={setVisualMode}
        onToggleCompact={toggleCompactMode}
        onToggleAlwaysOnTop={toggleAlwaysOnTop}
        onToggleFullscreen={toggleFullscreen}
        onToggleSettings={() => setSettingsOpen(!settingsOpen)}
      />

      <main
        aria-label="Synchronized Lyrics Stage"
        className="relative z-10 h-full w-full"
      >
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {activeLineText}
        </div>
        {!appReady ? (
          <div className="flex h-full w-full flex-col items-center justify-center bg-[#0A0A0B] px-6 text-center">
            <span className="text-[10px] font-semibold uppercase tracking-[0.34em] text-[#C9A96A]">
              Noir-Lyrics
            </span>
            <div className="mt-3 h-px w-14 bg-gradient-to-r from-transparent via-[#C9A96A]/70 to-transparent" />
          </div>
        ) : (
          renderMainStage()
        )}
      </main>

      <NowPlayingDock
        playback={playback}
        positionMs={positionMs}
        lyrics={lyrics}
        theme={resolvedTheme}
        isIdle={isIdle}
        compactMode={settings.compactMode}
        settingsOpen={settingsOpen}
        globalOffsetMs={settings.lyricOffsetMs ?? 0}
        onSetGlobalOffset={(offsetMs) => updateSettings({ lyricOffsetMs: offsetMs })}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenLyricsSearch={() => setLyricsSearchOpen(true)}
      />

      <LyricsSearchModal
        open={lyricsSearchOpen}
        playback={playback}
        currentSourceName={lyrics?.sourceName}
        onClose={() => setLyricsSearchOpen(false)}
        onSelectCandidate={selectLyricsCandidate}
      />

      <DesktopContextMenu
        position={contextMenuPos}
        visualMode={settings.visualMode}
        cameraAngle={settings.cameraAngle}
        theme={resolvedTheme}
        alwaysOnTop={alwaysOnTop}
        compactMode={settings.compactMode}
        isFullscreen={isFullscreen}
        onClose={() => setContextMenuPos(null)}
        onSelectMode={setVisualMode}
        onToggleCameraAngle={toggleCameraAngle}
        onToggleTheme={toggleTheme}
        onToggleAlwaysOnTop={toggleAlwaysOnTop}
        onToggleCompact={toggleCompactMode}
        onToggleFullscreen={toggleFullscreen}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SettingsDrawer
        open={settingsOpen}
        settings={settings}
        cacheStats={cacheStats}
        resolvedTheme={resolvedTheme}
        playback={playback}
        capabilities={capabilities}
        osReducedMotion={osReducedMotion}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={updateSettings}
        onRefreshCacheStats={refreshCacheStats}
        onClearCache={clearAppCache}
        onResetAppData={resetAllAppData}
        onExportSyncTrace={exportSyncTraceLog}
        onOpenLogsFolder={openLogsFolder}
        onShowGuide={() => {
          setSettingsOpen(false);
          setOnboardingForceOpen(true);
        }}
        onOpenAbout={() => {
          setSettingsOpen(false);
          setAboutOpen(true);
        }}
      />

      <OnboardingModal
        open={showOnboarding}
        onComplete={finishOnboarding}
        onDismiss={finishOnboarding}
      />

      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}

export default App;
