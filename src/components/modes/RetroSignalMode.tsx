/**
 * RETRO SIGNAL — Mode 1
 *
 * A real CRT television photograph fills the entire viewport.
 * Lyrics are rendered via Canvas 2D onto a precisely-positioned overlay
 * that sits exactly over the TV screen hole in the photo.
 * mix-blend-mode: screen makes black pixels transparent so only the
 * glowing phosphor text appears on the real photo's dark screen.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  findActiveLineIndex,
  formatTimeMs,
  getResolvedLineWords,
  getWordProgress,
} from "../../lib/lyricSync";
import type {
  AppSettings,
  ColorPalette,
  LyricLine,
  LyricsResult,
  PlaybackState,
} from "../../types/verse";

export interface RetroSignalModeProps {
  playback: PlaybackState;
  positionMs: number;
  lyrics: LyricsResult | null;
  palette: ColorPalette;
  settings: AppSettings;
  isVisible?: boolean;
  reducedMotion?: boolean;
}

// ---------------------------------------------------------------------------
// Screen region as fractions of the NATIVE TV photo (1920 × 1080)
// Measured from the actual uploaded photo — these are the bounds of the
// dark rounded CRT screen hole.
// ---------------------------------------------------------------------------
const TV_NATIVE_W = 1920;
const TV_NATIVE_H = 1080;
const SCREEN_L = 0.085;   // left edge fraction
const SCREEN_R = 0.718;   // right edge fraction
const SCREEN_T = 0.080;   // top edge fraction
const SCREEN_B = 0.800;   // bottom edge fraction
const SCREEN_RADIUS_FRAC = 0.028; // border-radius as fraction of screen width

interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
  borderRadius: number;
}

function computeScreenRect(containerW: number, containerH: number): ScreenRect {
  const imgAspect = TV_NATIVE_W / TV_NATIVE_H;
  const containerAspect = containerW / containerH;

  let renderedW: number;
  let renderedH: number;
  let offsetX: number;
  let offsetY: number;

  if (containerAspect > imgAspect) {
    // Container wider than image → scale to fit width, center vertically
    renderedW = containerW;
    renderedH = containerW / imgAspect;
    offsetX = 0;
    offsetY = (containerH - renderedH) / 2;
  } else {
    // Container taller than image → scale to fit height, center horizontally
    renderedH = containerH;
    renderedW = containerH * imgAspect;
    offsetX = (containerW - renderedW) / 2;
    offsetY = 0;
  }

  const left   = offsetX + SCREEN_L * renderedW;
  const top    = offsetY + SCREEN_T * renderedH;
  const right  = offsetX + SCREEN_R * renderedW;
  const bottom = offsetY + SCREEN_B * renderedH;
  const w = right - left;
  const h = bottom - top;

  return {
    left,
    top,
    width: w,
    height: h,
    borderRadius: SCREEN_RADIUS_FRAC * w,
  };
}

// ---------------------------------------------------------------------------
// Terminal text wrap helper
// ---------------------------------------------------------------------------
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxRows = 3
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const rows: string[] = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = `${cur} ${words[i]}`;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      rows.push(cur);
      if (rows.length >= maxRows) break;
      cur = words[i];
    }
  }
  if (rows.length < maxRows) rows.push(cur);
  return rows.slice(0, maxRows);
}

// ---------------------------------------------------------------------------
// CRT Canvas Renderer
// ---------------------------------------------------------------------------
function drawCRTScreen(params: {
  canvas: HTMLCanvasElement;
  playback: PlaybackState;
  positionMs: number;
  lyrics: LyricsResult | null;
  settings: AppSettings;
  timeS: number;
  reducedMotion: boolean;
}) {
  const { canvas, playback, positionMs, lyrics, settings, timeS, reducedMotion } = params;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const W = canvas.width;
  const H = canvas.height;
  // Work in CSS pixels
  const w = W / dpr;
  const h = H / dpr;

  ctx.save();
  ctx.scale(dpr, dpr);

  // 1. Clear completely — the TV photo shows through behind us
  ctx.clearRect(0, 0, w, h);

  // 2. Dark screen base — slightly transparent so photo's dark screen tints through
  ctx.fillStyle = "rgba(3, 4, 18, 0.82)";
  ctx.fillRect(0, 0, w, h);

  // 3. Scanlines (every 3px)
  for (let y = 0; y < h; y += 3) {
    ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
    ctx.fillRect(0, y, w, 1.5);
  }

  // 4. Subtle static noise
  const noiseData = ctx.createImageData(Math.floor(w), Math.floor(h));
  for (let i = 0; i < noiseData.data.length; i += 4) {
    const v = (Math.random() * 255) | 0;
    noiseData.data[i] = v;
    noiseData.data[i + 1] = v;
    noiseData.data[i + 2] = v;
    noiseData.data[i + 3] = 7; // very subtle
  }
  ctx.putImageData(noiseData, 0, 0);

  // 5. Phosphor flicker
  const flicker = reducedMotion ? 1 : 0.94 + 0.06 * Math.sin(timeS * 59.7);
  ctx.globalAlpha = flicker;

  // 6. Fonts & layout
  const statusFontPx  = Math.max(10, Math.round(w * 0.040));
  const prevFontPx    = Math.max(12, Math.round(w * 0.055));
  const activeFontPx  = Math.max(16, Math.round(w * 0.082));
  const footerFontPx  = Math.max(10, Math.round(w * 0.036));
  const MONO = '"Courier New", Courier, monospace';
  const PHOSPHOR = "#00ffcc";
  const PHOSPHOR_DIM = "rgba(0, 255, 204, 0.32)";
  const PHOSPHOR_MID = "rgba(0, 255, 204, 0.60)";
  const PADDING_X = w * 0.065;
  const maxTextW = w - PADDING_X * 2;

  // ── Top status bar ──────────────────────────────────────────────────────
  ctx.textBaseline = "middle";
  ctx.font = `700 ${statusFontPx}px ${MONO}`;
  ctx.fillStyle = PHOSPHOR;
  ctx.shadowColor = "rgba(0,255,204,0.6)";
  ctx.shadowBlur = 8;

  const statusLabel = playback.isPlaying ? "▶ PLAY" : "❚❚ PAUSE";
  ctx.textAlign = "left";
  ctx.fillText(statusLabel, PADDING_X, h * 0.085);

  ctx.textAlign = "right";
  ctx.fillStyle = PHOSPHOR_MID;
  ctx.shadowBlur = 4;
  ctx.fillText(`CH-03  ${formatTimeMs(positionMs)}`, w - PADDING_X, h * 0.085);

  // Header divider
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(0,255,204,0.12)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PADDING_X, h * 0.135);
  ctx.lineTo(w - PADDING_X, h * 0.135);
  ctx.stroke();

  // ── Lyrics ──────────────────────────────────────────────────────────────
  const lines: LyricLine[] = lyrics?.syncedLines ?? [];
  const activeIdx = findActiveLineIndex(lines, positionMs);
  const centerX = w / 2;
  const centerY = h * 0.50;

  if (lines.length === 0) {
    // No lyrics state
    ctx.textAlign = "center";
    ctx.font = `700 ${activeFontPx}px ${MONO}`;
    ctx.fillStyle = PHOSPHOR;
    ctx.shadowColor = "rgba(0,255,204,0.7)";
    ctx.shadowBlur = 14;

    const idleMsg =
      lyrics?.status === "instrumental"
        ? "[ INSTRUMENTAL SIGNAL ]"
        : lyrics?.status === "plain" && (lyrics.plainLines?.length ?? 0) > 0
        ? lyrics.plainLines[0]
        : "[ AWAITING SYNC SIGNAL ]";

    ctx.fillText(idleMsg, centerX, centerY);
  } else {
    const focusIdx = activeIdx >= 0 ? activeIdx : 0;
    const prevLine  = focusIdx > 0 ? lines[focusIdx - 1] : null;
    const curLine   = lines[focusIdx];
    const nextLine  = focusIdx + 1 < lines.length ? lines[focusIdx + 1] : null;

    // Previous line
    if (prevLine) {
      ctx.font = `600 ${prevFontPx}px ${MONO}`;
      ctx.textAlign = "center";
      ctx.fillStyle = PHOSPHOR_DIM;
      ctx.shadowBlur = 0;
      const rows = wrapText(ctx, prevLine.text, maxTextW);
      ctx.fillText(rows[rows.length - 1], centerX, h * 0.285);
    }

    // Active line — word-by-word or full
    if (curLine) {
      const nextTime = nextLine?.timeMs;
      const lineEnd =
        curLine.endMs > curLine.timeMs ? curLine.endMs : nextTime ?? curLine.timeMs + 3600;
      const resolvedWords = settings.showWordSync
        ? getResolvedLineWords(curLine, nextTime)
        : [];
      const isLive = activeIdx >= 0;

      ctx.font = `700 ${activeFontPx}px ${MONO}`;

      if (!isLive || resolvedWords.length === 0) {
        // Full-line highlight
        const rows = wrapText(ctx, curLine.text, maxTextW);
        const lh = activeFontPx * 1.3;
        const startY = centerY - ((rows.length - 1) * lh) / 2;
        ctx.textAlign = "center";
        ctx.fillStyle = isLive ? PHOSPHOR : PHOSPHOR_MID;
        ctx.shadowColor = "rgba(0,255,204,0.8)";
        ctx.shadowBlur = isLive ? 16 : 6;
        rows.forEach((row, i) => ctx.fillText(row, centerX, startY + i * lh));
      } else {
        // Word-by-word phosphor illumination
        const spaceW = ctx.measureText(" ").width;
        type WordItem = {
          text: string;
          width: number;
          isActive: boolean;
          isLit: boolean;
        };
        const rowsList: WordItem[][] = [[]];
        let rowW = 0;

        resolvedWords.forEach((word, wi) => {
          const clean = word.text.trim();
          if (!clean) return;
          const ww = ctx.measureText(clean).width;
          const prog = getWordProgress(word, wi, resolvedWords, lineEnd, positionMs);
          const isLit = prog > 0.04;
          const isActive =
            isLit &&
            (wi === resolvedWords.length - 1 ||
              positionMs < (resolvedWords[wi + 1]?.timeMs ?? Number.MAX_SAFE_INTEGER));

          const curRow = rowsList[rowsList.length - 1];
          const needed = curRow.length === 0 ? ww : rowW + spaceW + ww;
          if (curRow.length > 0 && needed > maxTextW && rowsList.length < 3) {
            rowsList.push([{ text: clean, width: ww, isActive, isLit }]);
            rowW = ww;
          } else {
            curRow.push({ text: clean, width: ww, isActive, isLit });
            rowW = needed;
          }
        });

        const lh = activeFontPx * 1.32;
        const startY = centerY - ((rowsList.length - 1) * lh) / 2;
        ctx.textAlign = "left";

        rowsList.forEach((row, ri) => {
          const totalW =
            row.reduce((acc, item) => acc + item.width, 0) +
            Math.max(0, row.length - 1) * spaceW;
          let curX = centerX - totalW / 2;
          const y = startY + ri * lh;

          row.forEach((item) => {
            ctx.save();
            if (item.isActive) {
              ctx.font = `700 ${Math.round(activeFontPx * 1.1)}px ${MONO}`;
              ctx.fillStyle = "#c8fff4";
              ctx.shadowColor = "#00ffcc";
              ctx.shadowBlur = 24;
            } else if (item.isLit) {
              ctx.font = `700 ${activeFontPx}px ${MONO}`;
              ctx.fillStyle = PHOSPHOR;
              ctx.shadowColor = "rgba(0,255,204,0.7)";
              ctx.shadowBlur = 12;
            } else {
              ctx.font = `700 ${activeFontPx}px ${MONO}`;
              ctx.fillStyle = PHOSPHOR_DIM;
              ctx.shadowBlur = 0;
            }
            ctx.fillText(item.text, curX, y);
            ctx.restore();
            curX += item.width + spaceW;
          });
        });
      }
    }

    // Next line
    if (nextLine) {
      ctx.font = `600 ${prevFontPx}px ${MONO}`;
      ctx.textAlign = "center";
      ctx.fillStyle = PHOSPHOR_DIM;
      ctx.shadowBlur = 0;
      const rows = wrapText(ctx, nextLine.text, maxTextW);
      ctx.fillText(rows[0], centerX, h * 0.73);
    }
  }

  // ── Footer divider + track info ──────────────────────────────────────────
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(0,255,204,0.12)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PADDING_X, h * 0.875);
  ctx.lineTo(w - PADDING_X, h * 0.875);
  ctx.stroke();

  ctx.font = `600 ${footerFontPx}px ${MONO}`;
  ctx.globalAlpha = flicker * 0.65;
  const trackText = `${playback.artist || "UNKNOWN ARTIST"} — ${
    playback.title || "NO SIGNAL"
  }`;
  const clipped =
    trackText.length > 52 ? `${trackText.slice(0, 49)}…` : trackText;
  ctx.textAlign = "left";
  ctx.fillStyle = PHOSPHOR;
  ctx.shadowBlur = 0;
  ctx.fillText(clipped.toUpperCase(), PADDING_X, h * 0.927);

  ctx.textAlign = "right";
  ctx.fillStyle = PHOSPHOR_DIM;
  ctx.fillText("NTSC // 60Hz", w - PADDING_X, h * 0.927);

  // ── Screen-edge vignette ─────────────────────────────────────────────────
  ctx.globalAlpha = 1;
  const vgGrad = ctx.createRadialGradient(w / 2, h / 2, h * 0.18, w / 2, h / 2, h * 0.9);
  vgGrad.addColorStop(0, "rgba(0,0,0,0)");
  vgGrad.addColorStop(1, "rgba(0,0,20,0.60)");
  ctx.fillStyle = vgGrad;
  ctx.fillRect(0, 0, w, h);

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function RetroSignalMode({
  playback,
  positionMs,
  lyrics,
  settings,
  reducedMotion = false,
}: RetroSignalModeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef    = useRef<HTMLCanvasElement>(null);
  const rafRef       = useRef<number>(0);

  const [screenRect, setScreenRect] = useState<ScreenRect>({
    left: 0, top: 0, width: 0, height: 0, borderRadius: 0,
  });

  // Recompute screen rect whenever the container resizes
  const updateRect = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const { clientWidth: w, clientHeight: h } = el;
    if (w > 0 && h > 0) setScreenRect(computeScreenRect(w, h));
  }, []);

  useLayoutEffect(() => {
    updateRect();
  }, [updateRect]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver(updateRect);
    obs.observe(el);
    return () => obs.disconnect();
  }, [updateRect]);

  // Update canvas physical size when screenRect changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || screenRect.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width  = Math.round(screenRect.width  * dpr);
    canvas.height = Math.round(screenRect.height * dpr);
  }, [screenRect.width, screenRect.height]);

  // Render loop
  const lyricsKey = useMemo(
    () => `${playback.trackId}-${lyrics?.status}`,
    [playback.trackId, lyrics?.status]
  );

  useEffect(() => {
    if (screenRect.width === 0) return;
    let running = true;

    const loop = () => {
      if (!running) return;
      const canvas = canvasRef.current;
      if (canvas) {
        drawCRTScreen({
          canvas,
          playback,
          positionMs,
          lyrics,
          settings,
          timeS: performance.now() / 1000,
          reducedMotion: reducedMotion || settings.reducedMotion,
        });
      }
      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
    return () => {
      running = false;
      cancelAnimationFrame(rafRef.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenRect, lyricsKey, reducedMotion]);

  // Re-draw immediately when position/lyrics/settings change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || screenRect.width === 0) return;
    drawCRTScreen({
      canvas,
      playback,
      positionMs,
      lyrics,
      settings,
      timeS: performance.now() / 1000,
      reducedMotion: reducedMotion || settings.reducedMotion,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionMs, settings.showWordSync, settings.fontScale]);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden bg-black"
      aria-label="Retro Signal lyrics visualizer"
    >
      {/* ── TV photograph — fills entire viewport ── */}
      <img
        src="/tv-asset.jpg"
        alt=""
        aria-hidden
        draggable={false}
        className="absolute inset-0 w-full h-full select-none pointer-events-none"
        style={{ objectFit: "cover", objectPosition: "center" }}
      />

      {/* ── CRT screen overlay — pixel-perfect over the TV screen hole ── */}
      {screenRect.width > 0 && (
        <canvas
          ref={canvasRef}
          style={{
            position: "absolute",
            left:   screenRect.left,
            top:    screenRect.top,
            width:  screenRect.width,
            height: screenRect.height,
            borderRadius: screenRect.borderRadius,
            // screen blending: black = transparent, bright phosphor glows
            mixBlendMode: "screen",
            filter: "blur(0.3px) brightness(1.08)",
            pointerEvents: "none",
          }}
        />
      )}

      {/* ── Phosphor screen glow bleed onto the TV bezel ── */}
      {screenRect.width > 0 && (
        <div
          aria-hidden
          style={{
            position: "absolute",
            left:   screenRect.left   - screenRect.width  * 0.04,
            top:    screenRect.top    - screenRect.height * 0.04,
            width:  screenRect.width  * 1.08,
            height: screenRect.height * 1.08,
            borderRadius: screenRect.borderRadius * 1.5,
            boxShadow: "0 0 60px 20px rgba(0,255,204,0.12), 0 0 120px 40px rgba(0,255,204,0.06)",
            pointerEvents: "none",
          }}
        />
      )}
    </div>
  );
}
