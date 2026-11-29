import { AnimatePresence, motion } from "framer-motion";
import { Disc3, Music2, RefreshCw, Search, Sparkles } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { DesktopContextMenu } from "./components/DesktopContextMenu";
import { DynamicBackdrop } from "./components/DynamicBackdrop";
import { LyricsSearchModal } from "./components/LyricsSearchModal";
import { NowPlayingDock } from "./components/NowPlayingDock";
import { SettingsDrawer } from "./components/SettingsDrawer";
import { TitleBar } from "./components/TitleBar";
import { useVerseSession } from "./hooks/useVerseSession";
import { rgbToCss } from "./lib/colorExtract";
import { findActiveLineIndex } from "./lib/lyricSync";
import { getModeMeta } from "./lib/modes";
import { getArtworkSrc, isIdlePlayback } from "./lib/tauri";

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
  const session = useVerseSession();
  const {
    playback,
    positionMs,
    syncedPositionMs,
    playbackClockRef,
    lyrics,
    lyricsLoading,
    settings,
    resolvedTheme,
    palette,
    spotifyStatus,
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
    adjustLyricOffset,
    setVisualMode,
    toggleCameraAngle,
    toggleTheme,
    toggleAlwaysOnTop,
    toggleFullscreen,
    toggleCompactMode,
    demoControl,
    changePreferSource,
    connectSpotify,
    disconnectSpotifyAuth,
    retryLyrics,
    selectLyricsCandidate,
    wakeChrome,
  } = session;

  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const [lyricsSearchOpen, setLyricsSearchOpen] = useState(false);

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
            className="mb-6 flex h-16 w-16 items-center justify-center rounded-full border"
            style={{
              borderColor: rgbToCss(palette.accent, 0.3),
              background: `radial-gradient(circle, ${rgbToCss(
                palette.accent,
                0.18
              )}, transparent 70%)`,
            }}
          >
            <Music2 className="h-7 w-7 opacity-80" />
          </div>

          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-5xl">
            {playback.title || "Waiting for Music"}
          </h1>
          <p
            className={`mt-3 max-w-md text-sm leading-relaxed ${
              isLight ? "text-zinc-600" : "text-zinc-400"
            }`}
          >
            {playback.statusMessage ||
              "Play a song in Apple Music, Spotify, or any desktop player — or explore VERSE in Demo Mode."}
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void changePreferSource("demo")}
              className={`flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] transition ${
                isLight
                  ? "bg-zinc-900 text-white hover:bg-zinc-800"
                  : "bg-white text-zinc-950 hover:bg-zinc-200"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Enter Demo Mode
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className={`rounded-full border px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] transition ${
                isLight
                  ? "border-black/15 text-zinc-800 hover:bg-black/5"
                  : "border-white/15 text-zinc-200 hover:bg-white/10"
              }`}
            >
              Source Settings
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
              Synchronizing Verse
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
          <div className="mask-fade-soft verse-scroll h-full w-full max-w-2xl overflow-y-auto py-28 text-center">
            <div className="mb-6 flex flex-wrap items-center justify-center gap-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-current/12 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.2em] opacity-60">
                Plain Lyrics · Unsynced ({lyrics.sourceName})
              </div>
              <button
                type="button"
                onClick={() => setLyricsSearchOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border border-purple-400/30 bg-purple-500/15 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-purple-200 transition hover:bg-purple-500/25"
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

    return (
      <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
        <span className="text-[11px] font-semibold uppercase tracking-[0.24em] opacity-50">
          {lyrics?.status === "error"
            ? "Lyrics Unavailable"
            : "No Synced Lyrics Found"}
        </span>
        <h2 className="font-display mt-2 max-w-xl text-3xl font-semibold sm:text-5xl">
          {playback.title}
        </h2>
        <p className="mt-1.5 text-sm opacity-60">{playback.artist}</p>
        {lyrics?.message && (
          <p className="mt-3 max-w-md text-xs opacity-50">{lyrics.message}</p>
        )}

        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setLyricsSearchOpen(true)}
            className="flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-zinc-200"
          >
            <Search className="h-3.5 w-3.5" />
            Search Lyrics
          </button>
          <button
            type="button"
            onClick={retryLyrics}
            className="flex items-center gap-1.5 rounded-full border border-current/15 px-4 py-2 text-xs font-medium opacity-80 transition hover:opacity-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry Multi-Source
          </button>
          {playback.source !== "demo" && (
            <button
              type="button"
              onClick={() => void changePreferSource("demo")}
              className="rounded-full border border-current/15 px-4 py-2 text-xs font-medium opacity-80 transition hover:opacity-100"
            >
              Try Demo Mode
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      onMouseMove={wakeChrome}
      onContextMenu={handleStageContextMenu}
      className={`relative h-screen w-screen overflow-hidden ${
        isLight ? "text-[#15161b]" : "text-[#f4f4f6]"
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
        {renderMainStage()}
      </main>

      <NowPlayingDock
        playback={playback}
        positionMs={positionMs}
        theme={resolvedTheme}
        isIdle={isIdle}
        compactMode={settings.compactMode}
        settingsOpen={settingsOpen}
        lyricOffsetMs={settings.lyricOffsetMs}
        onAdjustLyricOffset={adjustLyricOffset}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenLyricsSearch={() => setLyricsSearchOpen(true)}
        onDemoControl={(action, valueMs) => void demoControl(action, valueMs)}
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
        isDemo={playback.source === "demo"}
        isPlaying={playback.isPlaying}
        alwaysOnTop={alwaysOnTop}
        compactMode={settings.compactMode}
        isFullscreen={isFullscreen}
        onClose={() => setContextMenuPos(null)}
        onSelectMode={setVisualMode}
        onToggleCameraAngle={toggleCameraAngle}
        onToggleTheme={toggleTheme}
        onToggleDemoPlay={() => void demoControl("toggle")}
        onDemoPrev={() => void demoControl("prev")}
        onDemoNext={() => void demoControl("next")}
        onToggleAlwaysOnTop={toggleAlwaysOnTop}
        onToggleCompact={toggleCompactMode}
        onToggleFullscreen={toggleFullscreen}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SettingsDrawer
        open={settingsOpen}
        settings={settings}
        resolvedTheme={resolvedTheme}
        playback={playback}
        spotifyStatus={spotifyStatus}
        capabilities={capabilities}
        osReducedMotion={osReducedMotion}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={updateSettings}
        onChangePreferSource={(src) => void changePreferSource(src)}
        onConnectSpotify={connectSpotify}
        onDisconnectSpotify={disconnectSpotifyAuth}
      />
    </div>
  );
}

export default App;
