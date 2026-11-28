import type { VisualMode } from "../types/verse";

export interface VisualModeMeta {
  id: VisualMode;
  label: string;
  shortLabel: string;
  shortcut: string;
  tagline: string;
}

export const VISUAL_MODES: VisualModeMeta[] = [
  {
    id: "retro",
    label: "Retro Signal",
    shortLabel: "CRT",
    shortcut: "1",
    tagline: "Lyrics inside a vintage CRT television in a moody dark room",
  },
  {
    id: "neural",
    label: "Neural Constellation",
    shortLabel: "Neural",
    shortcut: "2",
    tagline: "Word-by-word 3D neural network blooming across a pitch-black universe",
  },
];

export function normalizeVisualMode(mode?: string | null): VisualMode {
  switch (mode) {
    case "retro":
    case "neural":
      return mode;
    default:
      return "retro";
  }
}

export function getModeMeta(id: VisualMode): VisualModeMeta {
  return VISUAL_MODES.find((m) => m.id === id) ?? VISUAL_MODES[0];
}

export function cycleVisualMode(current: VisualMode, delta: 1 | -1): VisualMode {
  const idx = VISUAL_MODES.findIndex((m) => m.id === current);
  const safeIdx = idx === -1 ? 0 : idx;
  const nextIdx = (safeIdx + delta + VISUAL_MODES.length) % VISUAL_MODES.length;
  return VISUAL_MODES[nextIdx].id;
}
