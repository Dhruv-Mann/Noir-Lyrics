import type { VisualMode } from "../types/noirLyrics";

export interface VisualModeMeta {
  id: VisualMode;
  label: string;
  shortLabel: string;
  shortcut: string;
  tagline: string;
}

export const VISUAL_MODES: VisualModeMeta[] = [
  {
    id: "neural",
    label: "Neural Constellation",
    shortLabel: "Neural",
    shortcut: "1",
    tagline: "Word-by-word 3D neural network blooming across a pitch-black universe",
  },
];

export function normalizeVisualMode(_mode?: string | null): VisualMode {
  return "neural";
}

export function getModeMeta(_id: VisualMode): VisualModeMeta {
  return VISUAL_MODES[0];
}

export function cycleVisualMode(_current: VisualMode, _delta: 1 | -1): VisualMode {
  return "neural";
}
