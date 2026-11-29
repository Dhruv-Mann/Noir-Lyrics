import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Copy,
  ExternalLink,
  Info,
  Keyboard,
  Monitor,
  Moon,
  Radio,
  Sun,
  Unplug,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { VISUAL_MODES } from "../lib/modes";
import { isIdlePlayback } from "../lib/tauri";
import type {
  AppSettings,
  CameraAngle,
  CinematicIntensity,
  PlaybackState,
  PlatformCapabilities,
  PreferSource,
  ResolvedTheme,
  SpotifyStatus,
} from "../types/verse";

interface SettingsDrawerProps {
  open: boolean;
  settings: AppSettings;
  resolvedTheme: ResolvedTheme;
  playback: PlaybackState;
  spotifyStatus: SpotifyStatus;
  capabilities: PlatformCapabilities | null;
  osReducedMotion: boolean;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onChangePreferSource: (source: PreferSource) => void;
  onConnectSpotify: (clientId: string) => Promise<void>;
  onDisconnectSpotify: () => Promise<void>;
}

const SOURCE_OPTIONS: { id: PreferSource; label: string; hint: string }[] = [
  { id: "auto", label: "Auto (Recommended)", hint: "Background Detection + Spotify" },
  { id: "apple_music", label: "Apple Music", hint: "Win / macOS Music / Linux Cider" },
  { id: "system", label: "System Media", hint: "Windows / macOS / Linux MPRIS" },
  { id: "spotify", label: "Spotify Account", hint: "Cross-device PKCE OAuth" },
  { id: "demo", label: "Demo Mode", hint: "Offline Showcase" },
];

const SHORTCUTS = [
  { keys: "1", action: "Neural Constellation" },
  { keys: "C", action: "Switch Camera Angle (Close-Up / Orbit)" },
  { keys: "- / +", action: "Nudge Lyric Sync (-0.1s / +0.1s)" },
  { keys: "Space", action: "Play / Pause (Demo Mode)" },
  { keys: "N / P or ← / →", action: "Next / Previous Demo Track" },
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
  resolvedTheme,
  playback,
  spotifyStatus,
  capabilities,
  osReducedMotion,
  onClose,
  onUpdateSettings,
  onChangePreferSource,
  onConnectSpotify,
  onDisconnectSpotify,
}: SettingsDrawerProps) {
  const [clientIdInput, setClientIdInput] = useState(settings.spotifyClientId || "");
  const [authBusy, setAuthBusy] = useState(false);
  const [authWaitingBrowser, setAuthWaitingBrowser] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  useEffect(() => {
    if (settings.spotifyClientId) {
      setClientIdInput(settings.spotifyClientId);
    }
  }, [settings.spotifyClientId]);

  useEffect(() => {
    if (spotifyStatus.connected || spotifyStatus.lastError) {
      setAuthWaitingBrowser(false);
    }
  }, [spotifyStatus.connected, spotifyStatus.lastError]);

  const isLight = resolvedTheme === "light";
  const panelStyle = isLight
    ? "border-black/10 bg-[#f8f5ee]/94 text-zinc-900"
    : "border-white/10 bg-[#0b0d13]/92 text-zinc-100";
  const cardStyle = isLight
    ? "border-black/8 bg-black/[0.03]"
    : "border-white/8 bg-white/[0.035]";
  const mutedText = isLight ? "text-zinc-600" : "text-zinc-400";

  const redirectUri = spotifyStatus.redirectUri || "http://127.0.0.1:43821/callback";

  const handleCopyUri = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleConnect = async () => {
    if (!clientIdInput.trim()) return;
    setAuthBusy(true);
    setAuthWaitingBrowser(true);
    try {
      await onConnectSpotify(clientIdInput.trim());
    } catch {
      setAuthWaitingBrowser(false);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setAuthBusy(true);
    setAuthWaitingBrowser(false);
    try {
      await onDisconnectSpotify();
    } finally {
      setAuthBusy(false);
    }
  };

  const appleMusicPlaying =
    playback.source === "appleMusic" && !isIdlePlayback(playback);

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
            aria-label="VERSE Studio Settings"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 34 }}
            className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l shadow-2xl backdrop-blur-2xl ${panelStyle}`}
          >
            <div className="flex items-center justify-between border-b border-current/10 px-5 py-4">
              <div>
                <h2 className="font-display text-xl font-semibold tracking-wide">
                  VERSE Studio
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

            <div className="verse-scroll flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm">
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
                      Lyric Timing Offset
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
              </section>

              {/* Playback Source Selector + Apple Music Info */}
              <section className={`space-y-3 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] opacity-75">
                    <Radio className="h-3.5 w-3.5" />
                    Playback Source
                  </span>
                  <span className="text-[11px] opacity-65">
                    Active: {playback.source}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {SOURCE_OPTIONS.map((opt) => {
                    const active = settings.preferSource === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onChangePreferSource(opt.id)}
                        className={`rounded-xl border p-2.5 text-left transition ${
                          active
                            ? isLight
                              ? "border-zinc-900 bg-zinc-900 text-white"
                              : "border-white/30 bg-white/15 text-white"
                            : "border-current/10 opacity-75 hover:opacity-100"
                        }`}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="mt-0.5 text-[10px] opacity-70">
                          {opt.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <p className={`text-[11px] leading-relaxed ${mutedText}`}>
                  {settings.preferSource === "auto"
                    ? "Auto mode listens in the background every moment—just press play in Spotify, Apple Music, or a browser and VERSE syncs automatically with zero login."
                    : "Switch to Auto to let VERSE automatically lock onto whatever music starts playing on this device."}
                </p>

                <div
                  className={`rounded-xl border p-3 text-xs ${
                    isLight
                      ? "border-[#fb3b5a]/20 bg-[#fb3b5a]/6"
                      : "border-[#fb3b5a]/20 bg-[#fb3b5a]/8"
                  }`}
                >
                  <div className="flex items-center justify-between font-medium">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#fb3b5a]" />
                      Apple Music (Zero Sign-In)
                    </span>
                    <span
                      className={`text-[10px] uppercase tracking-wider ${
                        appleMusicPlaying ? "text-emerald-400" : "opacity-65"
                      }`}
                    >
                      {appleMusicPlaying ? "Playing Now" : "Listening"}
                    </span>
                  </div>
                  <p className={`mt-1.5 text-[11px] leading-relaxed ${mutedText}`}>
                    Works natively via Windows Media Session (GSMTC), macOS
                    Music.app, and Linux MPRIS (Cider) with no Apple Developer
                    account required.
                    {!appleMusicPlaying &&
                      (settings.preferSource === "apple_music" ||
                        settings.preferSource === "auto") &&
                      " Press play in Apple Music to connect automatically."}
                  </p>
                </div>
              </section>

              {/* Spotify Account OAuth (PKCE) */}
              <section className={`space-y-3 rounded-2xl border p-4 ${cardStyle}`}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-[0.14em] opacity-75">
                    Spotify Account Sign-In
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                      spotifyStatus.connected
                        ? "bg-emerald-500/20 text-emerald-400"
                        : "bg-current/10 opacity-70"
                    }`}
                  >
                    {spotifyStatus.connected ? "Signed In" : "Optional"}
                  </span>
                </div>

                <p className={`text-[11px] leading-relaxed ${mutedText}`}>
                  Desktop Spotify is already auto-detected without logging in.
                  Sign in here only to track Spotify Connect across phones,
                  browsers, or speakers.
                </p>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={authBusy || !clientIdInput.trim()}
                    onClick={() => void handleConnect()}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-40 ${
                      isLight
                        ? "bg-zinc-900 text-white hover:bg-zinc-800"
                        : "bg-white text-zinc-950 hover:bg-zinc-200"
                    }`}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {spotifyStatus.connected
                      ? "Re-authenticate Spotify"
                      : authWaitingBrowser
                      ? "Waiting for Browser Login…"
                      : "Sign in with Spotify"}
                  </button>

                  {spotifyStatus.connected && (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={() => void handleDisconnect()}
                      className="flex items-center gap-1 rounded-xl border border-rose-500/30 px-3 py-2 text-xs font-medium text-rose-400 transition hover:bg-rose-500/15"
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      Sign Out
                    </button>
                  )}
                </div>

                <details open={!clientIdInput.trim()} className="group pt-1">
                  <summary className="cursor-pointer select-none text-[11px] font-medium opacity-70 hover:opacity-100">
                    {clientIdInput.trim()
                      ? "App Client ID & Callback URI Settings"
                      : "First-time setup: Add your Spotify App Client ID"}
                  </summary>

                  <div className="mt-2.5 space-y-2.5">
                    {!clientIdInput.trim() && (
                      <div className={`rounded-xl border border-current/10 bg-black/15 p-2.5 text-[11px] leading-relaxed ${mutedText}`}>
                        1. Create a free app at{" "}
                        <a
                          href="https://developer.spotify.com/dashboard"
                          target="_blank"
                          rel="noreferrer"
                          className="underline decoration-current/40 hover:opacity-100"
                        >
                          developer.spotify.com/dashboard
                        </a>{" "}
                        and add the Redirect URI below.
                        <br />
                        2. Paste its Client ID here and click{" "}
                        <strong>Sign in with Spotify</strong>.
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[11px] opacity-75">
                        Spotify App Client ID (public PKCE ID — never a secret)
                      </label>
                      <input
                        type="text"
                        value={clientIdInput}
                        onChange={(e) => setClientIdInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && clientIdInput.trim()) {
                            void handleConnect();
                          }
                        }}
                        placeholder="Paste 32-char Spotify Client ID"
                        className={`w-full rounded-xl border px-3 py-2 font-time text-xs outline-none transition ${
                          isLight
                            ? "border-black/15 bg-white/80 focus:border-zinc-900"
                            : "border-white/15 bg-black/40 focus:border-white/40"
                        }`}
                      />
                    </div>

                    <div>
                      <span className="mb-1 block text-[11px] opacity-75">
                        Redirect URI
                      </span>
                      <div className="flex items-center gap-1.5">
                        <code className="flex-1 truncate rounded-lg border border-current/10 bg-black/15 px-2.5 py-1.5 font-time text-[11px]">
                          {redirectUri}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUri()}
                          className="rounded-lg border border-current/10 p-1.5 opacity-80 transition hover:opacity-100"
                          title="Copy Redirect URI"
                        >
                          {copiedUri ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </details>

                {authWaitingBrowser && !spotifyStatus.lastError && (
                  <p className="rounded-lg border border-sky-500/25 bg-sky-500/10 px-2.5 py-2 text-[11px] text-sky-300">
                    Complete sign-in in your browser — VERSE will connect
                    automatically as soon as Spotify redirects back.
                  </p>
                )}

                {spotifyStatus.lastError && (
                  <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300">
                    {spotifyStatus.lastError}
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
                    "Some media players report Windows GSMTC position lazily; VERSE interpolates smoothly locally.",
                    "Lyrics are queried from LRCLIB and cached locally in SQLite.",
                  ]).map((note, idx) => (
                    <li key={idx}>• {note}</li>
                  ))}
                  {capabilities && (
                    <li className="pt-1 font-time text-[10px] opacity-80">
                      OS: {capabilities.os} • GSMTC:{" "}
                      {capabilities.gsmtcSupported ? "Available" : "Unavailable"} •
                      Apple Music:{" "}
                      {capabilities.appleMusicSupported ? "Supported" : "Unavailable"}
                    </li>
                  )}
                </ul>
              </section>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
