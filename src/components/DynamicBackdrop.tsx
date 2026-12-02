import type { ColorPalette, ResolvedTheme, VisualMode } from "../types/noirLyrics";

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

/**
 * Pure pitch-black (#000000) backdrop for Neural Constellation, avoiding
 * expensive full-screen blurred artwork/gradient compositing layers.
 */
export function DynamicBackdrop(_props: DynamicBackdropProps) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-black"
    />
  );
}
