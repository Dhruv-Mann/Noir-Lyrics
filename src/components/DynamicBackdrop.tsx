import { AnimatePresence, motion } from "framer-motion";
import { rgbToCss } from "../lib/colorExtract";
import type { ColorPalette, ResolvedTheme, VisualMode } from "../types/verse";

interface DynamicBackdropProps {
  artworkUrl?: string | null;
  trackKey: string;
  palette: ColorPalette;
  theme: ResolvedTheme;
  visualMode: VisualMode;
  intensity: number;
  isPlaying: boolean;
  reducedMotion: boolean;
}

export function DynamicBackdrop({
  artworkUrl,
  trackKey,
  palette,
  theme,
  visualMode,
  intensity,
  isPlaying,
  reducedMotion,
}: DynamicBackdropProps) {
  const isLight = theme === "light";
  const clampedIntensity = Math.max(0.2, Math.min(1.5, intensity));
  const shouldDrift = isPlaying && !reducedMotion;

  const isNeuralVoid = visualMode === "neural";
  const is3dUniverse = visualMode === "retro" || isNeuralVoid;
  const washAlphaPrimary =
    (is3dUniverse ? 0.18 : 0.28) * clampedIntensity;
  const washAlphaSecondary =
    (is3dUniverse ? 0.14 : 0.22) * clampedIntensity;

  if (isNeuralVoid) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-black"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{
        backgroundColor: isLight ? "#f4f1ea" : "#06070a",
        transition: "background-color 700ms ease",
      }}
    >
      {/* Blurred album artwork layer */}
      <AnimatePresence mode="sync">
        {artworkUrl && (
          <motion.div
            key={trackKey || artworkUrl}
            initial={{ opacity: 0, scale: 1.1 }}
            animate={{
              opacity: isLight
                ? 0.14 * clampedIntensity
                : 0.26 * clampedIntensity,
              scale: 1.14,
            }}
            exit={{ opacity: 0 }}
            transition={{ duration: reducedMotion ? 0.01 : 1.1, ease: "easeOut" }}
            className="absolute inset-0"
          >
            <img
              src={artworkUrl}
              alt=""
              className="h-full w-full object-cover"
              style={{
                filter: isLight
                  ? "blur(96px) saturate(1.25) brightness(1.08)"
                  : "blur(88px) saturate(1.45) brightness(0.62)",
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Primary radial wash */}
      <div
        className={`absolute -left-[18%] -top-[22%] h-[78vh] w-[78vw] rounded-full ${
          shouldDrift ? "animate-wash-slow" : ""
        }`}
        style={{
          background: `radial-gradient(circle at center, ${rgbToCss(
            palette.accent,
            isLight ? washAlphaPrimary * 0.72 : washAlphaPrimary
          )} 0%, ${rgbToCss(palette.dominant, washAlphaSecondary * 0.4)} 48%, transparent 74%)`,
          filter: "blur(64px)",
          transition: "background 900ms ease",
        }}
      />

      {/* Secondary counter-wash */}
      <div
        className={`absolute -bottom-[24%] -right-[16%] h-[72vh] w-[72vw] rounded-full ${
          shouldDrift ? "animate-wash-slow" : ""
        }`}
        style={{
          animationDelay: "-9s",
          background: `radial-gradient(circle at center, ${rgbToCss(
            palette.glow,
            isLight ? washAlphaSecondary * 0.65 : washAlphaSecondary
          )} 0%, ${rgbToCss(palette.dominant, washAlphaSecondary * 0.35)} 50%, transparent 76%)`,
          filter: "blur(72px)",
          transition: "background 900ms ease",
        }}
      />

      {/* Editorial vignette for contrast & focus */}
      <div
        className="absolute inset-0"
        style={{
          background: isLight
            ? "radial-gradient(ellipse at 50% 48%, transparent 32%, rgba(235, 230, 220, 0.72) 100%)"
            : "radial-gradient(ellipse at 50% 48%, rgba(6, 7, 10, 0.18) 25%, rgba(6, 7, 10, 0.86) 100%)",
        }}
      />

      {/* Subtle cinema film grain */}
      <div
        className="verse-grain absolute inset-0"
        style={{
          opacity: isLight ? 0.035 : 0.055,
          mixBlendMode: isLight ? "multiply" : "overlay",
        }}
      />
    </div>
  );
}
