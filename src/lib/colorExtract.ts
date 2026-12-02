import type { ColorPalette } from "../types/noirLyrics";

const FALLBACK_PALETTES: ColorPalette[] = [
  {
    dominant: [44, 34, 52],
    accent: [214, 152, 102],
    glow: [232, 180, 128],
  },
  {
    dominant: [24, 42, 68],
    accent: [94, 168, 218],
    glow: [142, 198, 240],
  },
  {
    dominant: [58, 22, 34],
    accent: [224, 92, 114],
    glow: [244, 134, 152],
  },
  {
    dominant: [26, 48, 44],
    accent: [110, 194, 166],
    glow: [152, 222, 196],
  },
  {
    dominant: [46, 38, 66],
    accent: [176, 136, 228],
    glow: [204, 168, 246],
  },
];

export const DEFAULT_PALETTE: ColorPalette = FALLBACK_PALETTES[0];

export function deterministicPalette(seed: string): ColorPalette {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = Math.abs(hash) % FALLBACK_PALETTES.length;
  return FALLBACK_PALETTES[index];
}

export function rgbToCss(rgb: [number, number, number], alpha = 1): string {
  const [r, g, b] = rgb;
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

export function rgbTupleString(rgb: [number, number, number]): string {
  return `${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}`;
}

function saturationOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  if (max === min) return 0;
  const l = (max + min) / 2;
  const d = max - min;
  return l > 0.5 ? d / (2 - max - min) : d / (max + min);
}

function luminanceOf(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function clampColor(
  r: number,
  g: number,
  b: number,
  minLum: number,
  maxLum: number
): [number, number, number] {
  const lum = luminanceOf(r, g, b);
  if (lum < minLum && lum > 0.01) {
    const boost = minLum / lum;
    return [
      Math.min(255, Math.round(r * boost)),
      Math.min(255, Math.round(g * boost)),
      Math.min(255, Math.round(b * boost)),
    ];
  }
  if (lum > maxLum) {
    const scale = maxLum / lum;
    return [
      Math.round(r * scale),
      Math.round(g * scale),
      Math.round(b * scale),
    ];
  }
  return [Math.round(r), Math.round(g), Math.round(b)];
}

function colorDistance(
  a: [number, number, number],
  b: [number, number, number]
): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

const MAX_PALETTE_CACHE_ENTRIES = 40;
const paletteCache = new Map<string, ColorPalette>();

export function clearPaletteCache(): void {
  paletteCache.clear();
}

/**
 * Extracts dominant, accent, and glow RGB colors from an image URL or data URI
 * via an offscreen 36x36 canvas. Falls back deterministically if blocked or missing.
 */
export async function extractPaletteFromArtwork(
  artworkUrl: string | null | undefined,
  seed: string
): Promise<ColorPalette> {
  const fallback = deterministicPalette(seed);
  if (!artworkUrl) {
    return fallback;
  }

  const cached = paletteCache.get(artworkUrl);
  if (cached) {
    return cached;
  }

  return new Promise<ColorPalette>((resolve) => {
    const img = new Image();
    if (!artworkUrl.startsWith("data:") && !artworkUrl.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }

    const timeout = window.setTimeout(() => {
      resolve(fallback);
    }, 2500);

    img.onload = () => {
      window.clearTimeout(timeout);
      try {
        const size = 36;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        const buckets = new Map<
          string,
          { r: number; g: number; b: number; count: number; score: number }
        >();

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 120) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = luminanceOf(r, g, b);
          if (lum < 0.04 || lum > 0.94) continue;

          const sat = saturationOf(r, g, b);
          // Quantize to 24-step buckets to find coherent clusters
          const qr = Math.round(r / 24) * 24;
          const qg = Math.round(g / 24) * 24;
          const qb = Math.round(b / 24) * 24;
          const key = `${qr},${qg},${qb}`;

          const existing = buckets.get(key);
          const weight = 1 + sat * 2.4;
          if (existing) {
            existing.r += r;
            existing.g += g;
            existing.b += b;
            existing.count += 1;
            existing.score += weight;
          } else {
            buckets.set(key, { r, g, b, count: 1, score: weight });
          }
        }

        if (buckets.size === 0) {
          resolve(fallback);
          return;
        }

        const sorted = Array.from(buckets.values())
          .map((bucket) => ({
            rgb: [
              bucket.r / bucket.count,
              bucket.g / bucket.count,
              bucket.b / bucket.count,
            ] as [number, number, number],
            score: bucket.score,
            sat: saturationOf(
              bucket.r / bucket.count,
              bucket.g / bucket.count,
              bucket.b / bucket.count
            ),
          }))
          .sort((a, b) => b.score - a.score);

        const domRaw = sorted[0].rgb;
        const dominant = clampColor(domRaw[0], domRaw[1], domRaw[2], 0.12, 0.42);

        // Pick a luminous, distinct accent color
        const accentCandidate =
          sorted.find(
            (c) => colorDistance(c.rgb, domRaw) > 55 && c.sat > 0.22
          ) ??
          sorted.find((c) => colorDistance(c.rgb, domRaw) > 35) ??
          sorted[Math.min(1, sorted.length - 1)];

        const accRaw = accentCandidate ? accentCandidate.rgb : fallback.accent;
        const accent = clampColor(accRaw[0], accRaw[1], accRaw[2], 0.36, 0.78);

        const glow: [number, number, number] = [
          Math.min(255, Math.round(accent[0] * 0.78 + 56)),
          Math.min(255, Math.round(accent[1] * 0.78 + 56)),
          Math.min(255, Math.round(accent[2] * 0.78 + 56)),
        ];

        const result: ColorPalette = { dominant, accent, glow };
        if (paletteCache.size >= MAX_PALETTE_CACHE_ENTRIES) {
          const oldestKey = paletteCache.keys().next().value;
          if (oldestKey !== undefined) {
            paletteCache.delete(oldestKey);
          }
        }
        paletteCache.set(artworkUrl, result);
        resolve(result);
      } catch {
        resolve(fallback);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timeout);
      resolve(fallback);
    };

    img.src = artworkUrl;
  });
}
