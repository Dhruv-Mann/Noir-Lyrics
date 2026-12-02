/**
 * NEURAL CONSTELLATION — Sole Visualizer Mode
 *
 * Pitch-black (#000000) 3D universe where every lyric word spawns dynamically
 * in 3D space at the exact moment it is sung, forming a growing, glowing
 * neural constellation of lavender-white typography, curved purple-white energy
 * filaments, luminous synaptic beads, particle bursts, optical Depth-of-Field,
 * and restrained bloom — engineered for minimal GPU/CPU footprint.
 */

import {
  Component,
  type ErrorInfo,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import {
  getResolvedLineWords,
  getWordDurationMs,
  getWordWeight,
  samplePlaybackClockMs,
} from "../../lib/lyricSync";
import type {
  AppSettings,
  ColorPalette,
  LyricsResult,
  PlaybackClock,
  PlaybackState,
} from "../../types/noirLyrics";

export interface NeuralConstellationModeProps {
  playback: PlaybackState;
  positionMs: number;
  playbackClockRef?: React.MutableRefObject<PlaybackClock>;
  lyrics: LyricsResult | null;
  palette: ColorPalette;
  settings: AppSettings;
  effectiveOffsetMs?: number;
  isVisible?: boolean;
  reducedMotion?: boolean;
}

// ---------------------------------------------------------------------------
// Constants & Compute-Budget Tuning
// ---------------------------------------------------------------------------

const RETENTION_MS = 4500; // concise lingering window so surrounding words stay uncluttered
const FADE_SPAN_MS = 1800; // smooth atmospheric tail fade-out
const MAX_VISIBLE_WORDS = 5; // extreme focus: active word + small cluster of 4 surrounding words
const PREWARM_AHEAD_WORDS = 6; // pre-mount & upload textures ~2-3s before vocal onset (0ms stutter)
const MAX_CONNECTIONS = 45; // capacity of batched curved energy filaments
const CONN_SEGMENTS = 14; // smooth quadratic Bezier segments (low vertex count)
const MAX_SYNAPTIC_BEADS = 180; // luminous nodes along connections
const MAX_BURST_PARTICLES = 360; // spawn burst pool
const AMBIENT_DUST_COUNT = 160; // subtle deep-space floating particles
const WORD_TEX_MAX_CACHE = 84; // LRU texture cache cap

// ---------------------------------------------------------------------------
// WebGL Support & Error Boundary
// ---------------------------------------------------------------------------

function detectWebGLSupport(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
    return Boolean(gl);
  } catch {
    return false;
  }
}

class WebGLErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err: Error, info: ErrorInfo) {
    console.warn("Neural Constellation WebGL fallback engaged:", err, info);
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG & Track Constellation Graph Builder
// ---------------------------------------------------------------------------

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface NeuralConnectionDef {
  id: string;
  fromIndex: number;
  toIndex: number;
  controlOffset: THREE.Vector3;
  pulsePhase: number;
  isPrimary: boolean;
}

interface NeuralWordNodeDef {
  index: number;
  lineIndex: number;
  text: string;
  timeMs: number;
  endMs: number;
  durationMs: number;
  weight: number;
  basePos: THREE.Vector3;
  driftPhase: number;
  driftSpeed: number;
  driftAmp: THREE.Vector3;
  tilt: THREE.Euler;
  connections: NeuralConnectionDef[];
}

function buildNeuralGraph(
  lyrics: LyricsResult | null,
  trackSeed: string
): NeuralWordNodeDef[] {
  const lines = lyrics?.syncedLines ?? [];
  if (lines.length === 0) return [];

  const rawWords: {
    lineIndex: number;
    text: string;
    timeMs: number;
    endMs: number;
    durationMs: number;
    weight: number;
  }[] = [];

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const nextLine = lines[li + 1];
    const resolved = getResolvedLineWords(line, nextLine?.timeMs);
    const lineEnd =
      line.endMs > line.timeMs
        ? line.endMs
        : nextLine
        ? Math.max(line.timeMs + 900, nextLine.timeMs - 100)
        : line.timeMs + 3600;

    for (let wi = 0; wi < resolved.length; wi++) {
      const w = resolved[wi];
      const clean = w.text.trim();
      if (!clean) continue;
      const durationMs = getWordDurationMs(w, wi, resolved, lineEnd);
      const weight = getWordWeight(durationMs);
      rawWords.push({
        lineIndex: line.index,
        text: clean,
        timeMs: w.timeMs,
        endMs: w.endMs > w.timeMs ? w.endMs : w.timeMs + durationMs,
        durationMs,
        weight,
      });
    }
  }

  const rng = createRng(hashString(trackSeed || "noir-lyrics-neural"));
  const phaseA = rng() * Math.PI * 2;
  const phaseB = rng() * Math.PI * 2;

  const nodes: NeuralWordNodeDef[] = [];
  const tempDiff = new THREE.Vector3();
  const tempUp = new THREE.Vector3(0, 1, 0);
  const tempSide = new THREE.Vector3();
  const upPerp = new THREE.Vector3();

  let pocketX = 0;
  let pocketY = 0;
  let extraZ = 0;

  for (let i = 0; i < rawWords.length; i++) {
    const rw = rawWords[i];
    const isLineBreak = i > 0 && rw.lineIndex !== rawWords[i - 1].lineIndex;
    if (isLineBreak) {
      // Gentle phrase transition into a fresh 3D pocket without jarring leaps
      const leapAngle = rng() * Math.PI * 2;
      const leapRadius = 2.2 + rng() * 1.4;
      pocketX += Math.cos(leapAngle) * leapRadius;
      pocketY += Math.sin(leapAngle) * (leapRadius * 0.52);
      pocketX = THREE.MathUtils.clamp(pocketX, -5.2, 5.2);
      pocketY = THREE.MathUtils.clamp(pocketY, -3.0, 3.0);
      extraZ -= 1.6;
    }

    const t = i * 0.28;
    const spineX = pocketX + Math.sin(t * 0.45 + phaseA) * 0.65;
    const spineY = pocketY + Math.cos(t * 0.38 + phaseB) * 0.42;
    const spineZ = -i * 1.35 + extraZ;

    // Words inside the same lyric phrase stay tightly clustered so camera glides smoothly
    const radialAngle = rng() * Math.PI * 2;
    const radialDist = 0.45 + rng() * 0.95;
    let px = spineX + Math.cos(radialAngle) * radialDist * 1.1;
    let py = spineY + Math.sin(radialAngle) * radialDist * 0.65;
    let pz = spineZ + (rng() * 2 - 1) * 0.65;

    // Prevent overlapping words among nearby neighbors while preserving tight phrase grouping
    const lookbackStart = Math.max(0, i - 6);
    for (let attempt = 0; attempt < 12; attempt++) {
      let tooClose = false;
      for (let j = lookbackStart; j < i; j++) {
        const prev = nodes[j].basePos;
        const dx = px - prev.x;
        const dy = py - prev.y;
        const dz = pz - prev.z;
        const dist3D = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const distXY = Math.sqrt(dx * dx + dy * dy);
        if (dist3D < 1.75 || (Math.abs(dz) < 1.2 && distXY < 1.55)) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) break;
      const nudgeAngle = radialAngle + attempt * 2.39996;
      px += Math.cos(nudgeAngle) * 0.72;
      py += Math.sin(nudgeAngle) * 0.55;
      pz += (attempt % 2 === 0 ? -1 : 1) * 0.35;
    }

    const basePos = new THREE.Vector3(px, py, pz);
    const connections: NeuralConnectionDef[] = [];
    const connectedSet = new Set<number>();

    const addConnection = (fromIdx: number, isPrimary: boolean) => {
      if (fromIdx < 0 || fromIdx >= i || connectedSet.has(fromIdx)) return;
      connectedSet.add(fromIdx);
      const fromPos = nodes[fromIdx].basePos;
      tempDiff.subVectors(basePos, fromPos);
      const len = Math.max(0.5, tempDiff.length());
      tempDiff.normalize();

      tempSide.crossVectors(tempDiff, tempUp);
      if (tempSide.lengthSq() < 0.01) {
        tempSide.set(1, 0, 0);
      } else {
        tempSide.normalize();
      }
      upPerp.crossVectors(tempSide, tempDiff).normalize();
      const bowAngle = rng() * Math.PI * 2;
      const bowAmp = len * (0.14 + rng() * 0.18);
      const controlOffset = new THREE.Vector3()
        .addScaledVector(tempSide, Math.cos(bowAngle) * bowAmp)
        .addScaledVector(upPerp, Math.sin(bowAngle) * bowAmp);

      connections.push({
        id: `${fromIdx}->${i}`,
        fromIndex: fromIdx,
        toIndex: i,
        controlOffset,
        pulsePhase: rng() * 6.283,
        isPrimary,
      });
    };

    if (i > 0 && rw.timeMs - rawWords[i - 1].endMs < 13500) {
      addConnection(i - 1, true);
    }

    // Reduced connecting lines by ~25-30%: keep clean primary flow, fewer overlapping cross-filaments
    const desiredExtra = rw.weight > 0.68 ? 1 : rng() > 0.22 ? 1 : 0;
    const candidates: { idx: number; dist: number }[] = [];
    for (let j = Math.max(0, i - 10); j < i - 1; j++) {
      if (rw.timeMs - rawWords[j].endMs > RETENTION_MS * 0.78) continue;
      const d = basePos.distanceTo(nodes[j].basePos);
      if (d < 12.5) {
        candidates.push({ idx: j, dist: d });
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    for (let k = 0; k < desiredExtra && candidates.length > 0; k++) {
      const pickPool = Math.min(candidates.length, 4);
      const chosenSlot = Math.floor(rng() * pickPool);
      const chosen = candidates.splice(chosenSlot, 1)[0];
      if (chosen) addConnection(chosen.idx, false);
    }

    nodes.push({
      index: i,
      lineIndex: rw.lineIndex,
      text: rw.text,
      timeMs: rw.timeMs,
      endMs: rw.endMs,
      durationMs: rw.durationMs,
      weight: rw.weight,
      basePos,
      driftPhase: rng() * Math.PI * 2,
      driftSpeed: 0.38 + rng() * 0.42,
      driftAmp: new THREE.Vector3(
        0.09 + rng() * 0.08,
        0.08 + rng() * 0.09,
        0.07 + rng() * 0.07
      ),
      tilt: new THREE.Euler(
        (rng() - 0.5) * 0.14,
        (rng() - 0.5) * 0.18,
        (rng() - 0.5) * 0.08
      ),
      connections,
    });
  }

  return nodes;
}

function getLatestSpawnedIndex(
  nodes: NeuralWordNodeDef[],
  positionMs: number
): number {
  if (nodes.length === 0 || positionMs < nodes[0].timeMs) return -1;
  let lo = 0;
  let hi = nodes.length - 1;
  let res = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].timeMs <= positionMs) {
      res = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return res;
}

function computeDriftedPos(
  node: NeuralWordNodeDef,
  elapsedS: number,
  motionScale: number,
  out: THREE.Vector3
): THREE.Vector3 {
  if (motionScale <= 0.001) {
    return out.copy(node.basePos);
  }
  const t = elapsedS * node.driftSpeed + node.driftPhase;
  out.set(
    node.basePos.x + Math.sin(t) * node.driftAmp.x * motionScale,
    node.basePos.y + Math.cos(t * 0.87) * node.driftAmp.y * motionScale,
    node.basePos.z + Math.sin(t * 0.63 + 1.1) * node.driftAmp.z * motionScale
  );
  return out;
}

function computeNodeRetentionAlpha(
  node: NeuralWordNodeDef,
  positionMs: number,
  rankFromLatest: number
): number {
  const ageSinceStart = positionMs - node.timeMs;
  if (ageSinceStart < 0) return 0;

  // Immediate crisp vocal onset (>= 88% right on word timestamp, 100% within 30ms)
  const birthFade = Math.min(1, 0.88 + (ageSinceStart / 30) * 0.12);
  const ageSinceEnd = Math.max(0, positionMs - node.endMs);
  const fadeStart = RETENTION_MS - FADE_SPAN_MS;
  let timeFade = 1;
  if (ageSinceEnd > fadeStart) {
    timeFade = Math.max(0, 1 - (ageSinceEnd - fadeStart) / FADE_SPAN_MS);
  }

  let rankFade = 1;
  if (rankFromLatest >= MAX_VISIBLE_WORDS - 2) {
    rankFade = Math.max(0, (MAX_VISIBLE_WORDS - rankFromLatest) / 2);
  }

  return birthFade * timeFade * rankFade;
}

// ---------------------------------------------------------------------------
// Ref-Counted, StrictMode-Safe Word Texture Cache (Pre-Baked Soft Aura)
// ---------------------------------------------------------------------------

interface WordTexEntry {
  texture: THREE.CanvasTexture;
  width: number;
  height: number;
  aspect: number;
  worldHeight: number;
  lastUsed: number;
  refs: number;
}

class WordTextureCache {
  private cache = new Map<string, WordTexEntry>();
  private stamp = 0;
  private measureCtx: CanvasRenderingContext2D | null = null;

  private getMeasureCtx(): CanvasRenderingContext2D | null {
    if (!this.measureCtx && typeof document !== "undefined") {
      this.measureCtx = document.createElement("canvas").getContext("2d");
    }
    return this.measureCtx;
  }

  acquire(text: string): WordTexEntry {
    const existing = this.cache.get(text);
    if (existing) {
      existing.lastUsed = ++this.stamp;
      existing.refs += 1;
      return existing;
    }

    if (this.cache.size >= WORD_TEX_MAX_CACHE) {
      let oldestKey: string | null = null;
      let oldestStamp = Infinity;
      for (const [k, v] of this.cache.entries()) {
        if (v.refs <= 0 && v.lastUsed < oldestStamp) {
          oldestStamp = v.lastUsed;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        this.cache.get(oldestKey)?.texture.dispose();
        this.cache.delete(oldestKey);
      }
    }

    const fontPx = 96;
    const fontFamily =
      '"Inter", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
    const fontSpec = `700 ${fontPx}px ${fontFamily}`;

    const mCtx = this.getMeasureCtx();
    let textW = text.length * fontPx * 0.58;
    if (mCtx) {
      mCtx.font = fontSpec;
      textW = mCtx.measureText(text).width;
    }

    const padX = 56;
    const padY = 48;
    const width = Math.min(1536, Math.max(192, Math.ceil(textW + padX * 2)));
    const height = Math.ceil(fontPx * 1.32 + padY * 2);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, width, height);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const maxDrawW = width - padX * 1.35;
      const drawPx =
        textW > maxDrawW && maxDrawW > 0
          ? Math.max(36, Math.floor((fontPx * maxDrawW) / textW))
          : fontPx;
      ctx.font = `700 ${drawPx}px ${fontFamily}`;

      // Restrained outer aura so bold letterforms remain crisp without white wash
      ctx.fillStyle = "rgba(255, 255, 255, 0.34)";
      ctx.shadowColor = "rgba(255, 255, 255, 0.52)";
      ctx.shadowBlur = 9;
      ctx.fillText(text, width / 2, height / 2);

      // Crisp bold inner letter core
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, width / 2, height / 2);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;

    const entry: WordTexEntry = {
      texture,
      width,
      height,
      aspect: width / height,
      worldHeight: 0.86, // balanced editorial word scale
      lastUsed: ++this.stamp,
      refs: 1,
    };
    this.cache.set(text, entry);
    return entry;
  }

  release(text: string) {
    const entry = this.cache.get(text);
    if (entry && entry.refs > 0) {
      entry.refs -= 1;
    }
  }

  disposeAll() {
    for (const entry of this.cache.values()) {
      entry.texture.dispose();
    }
    this.cache.clear();
  }
}

// ---------------------------------------------------------------------------
// Custom Shaders
// ---------------------------------------------------------------------------

const WORD_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDist = -mvPos.z;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const WORD_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec2 uTexelSize;
  uniform float uOpacity;
  uniform float uActiveMix;
  uniform float uBirthBlur;
  uniform float uFocusDist;

  varying vec2 vUv;
  varying float vViewDist;

  void main() {
    float depthDelta = abs(vViewDist - uFocusDist);
    // Balanced cinematic DOF: sharp focal word with gently legible surrounding context
    float coc = clamp((depthDelta - 0.85) * 0.28, 0.0, 0.72);
    coc = mix(coc, 0.0, uActiveMix * 0.99);
    float totalBlur = max(coc * 12.0, uBirthBlur * 2.2);

    // 1 texture read when sharp; 5-tap rotated bokeh only when out-of-focus or spawning
    float mask = texture2D(uMap, vUv).a;
    if (totalBlur >= 0.45) {
      vec2 r = uTexelSize * totalBlur;
      mask = mask * 0.36
        + texture2D(uMap, vUv + vec2( r.x,  r.y)).a * 0.16
        + texture2D(uMap, vUv + vec2(-r.x,  r.y)).a * 0.16
        + texture2D(uMap, vUv + vec2( r.x, -r.y)).a * 0.16
        + texture2D(uMap, vUv + vec2(-r.x, -r.y)).a * 0.16;
    }

    if (mask < 0.006 || uOpacity <= 0.002) discard;

    // Separate crisp bold glyph core from restrained outer purple aura
    float core = smoothstep(0.36, 0.78, mask);
    float halo = clamp(mask - core * 0.85, 0.0, 1.0);

    vec3 suspendedCore = vec3(0.72, 0.65, 0.90);
    vec3 activeCore = vec3(1.04, 1.00, 1.14);
    vec3 coreColor = mix(suspendedCore, activeCore, uActiveMix);

    vec3 haloColor = mix(vec3(0.36, 0.16, 0.76), vec3(0.62, 0.34, 1.02), uActiveMix);
    float depthDim = 1.0 - coc * 0.56;

    float outAlpha = clamp(core + halo * 0.52, 0.0, 1.0) * uOpacity * depthDim;
    vec3 outRgb = (coreColor * core + haloColor * halo * 0.65) * uOpacity * depthDim;

    gl_FragColor = vec4(outRgb, outAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Word Node Mesh Component (Mutates Live ShaderMaterial Uniforms via Ref)
// ---------------------------------------------------------------------------

const NeuralWordMesh = memo(function NeuralWordMesh({
  node,
  texCache,
  posMsRef,
  activeIdxRef,
  focusDistRef,
  fontScale,
  motionScale,
}: {
  node: NeuralWordNodeDef;
  texCache: WordTextureCache;
  posMsRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  focusDistRef: React.MutableRefObject<number>;
  fontScale: number;
  motionScale: number;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const entryRef = useRef<WordTexEntry | null>(null);
  const activeMixRef = useRef(0);
  const tempPos = useMemo(() => new THREE.Vector3(), []);

  // Stable initial uniforms template (ShaderMaterial clones this; we mutate matRef.current.uniforms!)
  const initialUniforms = useMemo(
    () => ({
      uMap: { value: null as THREE.Texture | null },
      uTexelSize: { value: new THREE.Vector2(1 / 512, 1 / 256) },
      uOpacity: { value: 0 },
      uActiveMix: { value: 0 },
      uBirthBlur: { value: 1 },
      uFocusDist: { value: 10 },
    }),
    []
  );

  // StrictMode-safe acquire/bind/release lifecycle
  useEffect(() => {
    const entry = texCache.acquire(node.text);
    entryRef.current = entry;

    if (matRef.current) {
      matRef.current.uniforms.uMap.value = entry.texture;
      matRef.current.uniforms.uTexelSize.value.set(
        1 / entry.width,
        1 / entry.height
      );
      matRef.current.uniformsNeedUpdate = true;
    }

    return () => {
      entryRef.current = null;
      texCache.release(node.text);
    };
  }, [node.text, texCache]);

  useFrame((state, dt) => {
    const group = groupRef.current;
    const mat = matRef.current;
    const entry = entryRef.current;
    if (!group || !mat || !entry) return;

    // Ensure texture stays bound after any remount
    if (mat.uniforms.uMap.value !== entry.texture) {
      mat.uniforms.uMap.value = entry.texture;
      mat.uniforms.uTexelSize.value.set(1 / entry.width, 1 / entry.height);
    }

    const nowMs = posMsRef.current;
    if (nowMs < node.timeMs) {
      // Pre-warmed upcoming word: keep GPU texture hot in memory but draw zero pixels until vocal onset.
      group.visible = false;
      mat.uniforms.uOpacity.value = 0;
      activeMixRef.current = 0;
      return;
    }
    group.visible = true;

    const elapsedS = state.clock.elapsedTime;
    const safeDt = Math.min(dt, 0.05);

    computeDriftedPos(node, elapsedS, motionScale, tempPos);
    group.position.copy(tempPos);

    group.quaternion.copy(state.camera.quaternion);
    if (motionScale > 0.001) {
      group.rotateX(node.tilt.x * 0.45 + Math.sin(elapsedS * 0.45 + node.driftPhase) * 0.015 * motionScale);
      group.rotateY(node.tilt.y * 0.45 + Math.cos(elapsedS * 0.35 + node.driftPhase) * 0.02 * motionScale);
      group.rotateZ(node.tilt.z * 0.4);
    }

    const ageMs = Math.max(0, nowMs - node.timeMs);
    const isActive = activeIdxRef.current === node.index;
    const targetActive = isActive ? 1 : 0;
    if (isActive && ageMs < 40 && activeMixRef.current < 0.88) {
      activeMixRef.current = 0.88;
    }
    const lerpRate = isActive ? 40 : 8;
    activeMixRef.current = THREE.MathUtils.damp(
      activeMixRef.current,
      targetActive,
      lerpRate,
      safeDt
    );

    const birthT = Math.min(1, ageMs / 28);
    const c1 = 1.45;
    const c3 = c1 + 1;
    const birthEase =
      birthT >= 1
        ? 1
        : 1 + c3 * Math.pow(birthT - 1, 3) + c1 * Math.pow(birthT - 1, 2);
    const birthScale = motionScale > 0.001 ? THREE.MathUtils.lerp(0.94, 1, birthEase) : 1;

    const latestIdx = Math.max(node.index, activeIdxRef.current);
    const rank = Math.max(0, latestIdx - node.index);
    const retentionAlpha = computeNodeRetentionAlpha(node, nowMs, rank);
    // Dramatically attenuate inactive surrounding words so the active lyric commands focus
    const baseOpacity = THREE.MathUtils.lerp(0.14, 1.0, activeMixRef.current);

    const weightBoost = 0.90 + node.weight * 0.24;
    const activeBoost = THREE.MathUtils.lerp(0.68, 1.12, activeMixRef.current);
    const h = entry.worldHeight * fontScale * weightBoost * activeBoost * birthScale;
    const w = h * entry.aspect;
    group.scale.set(w, h, 1);

    const u = mat.uniforms;
    u.uOpacity.value = retentionAlpha * baseOpacity;
    u.uActiveMix.value = activeMixRef.current;
    u.uBirthBlur.value = motionScale > 0.001 ? Math.pow(1 - birthT, 2) * 0.35 : 0;
    u.uFocusDist.value = focusDistRef.current;
  });

  return (
    <group ref={groupRef}>
      <mesh renderOrder={4}>
        <planeGeometry args={[1, 1]} />
        <shaderMaterial
          ref={matRef}
          uniforms={initialUniforms}
          vertexShader={WORD_VERTEX_SHADER}
          fragmentShader={WORD_FRAGMENT_SHADER}
          transparent
          premultipliedAlpha
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
});

// ---------------------------------------------------------------------------
// Curved Glowing Purple-White Neural Connections + Luminous Synaptic Nodes
// ---------------------------------------------------------------------------

const CONN_VERTEX_SHADER = /* glsl */ `
  attribute float aProgress;
  attribute float aAlpha;
  attribute float aPulsePhase;
  attribute float aIsPrimary;

  varying vec2 vUv;
  varying float vProgress;
  varying float vAlpha;
  varying float vPulsePhase;
  varying float vIsPrimary;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vProgress = aProgress;
    vAlpha = aAlpha;
    vPulsePhase = aPulsePhase;
    vIsPrimary = aIsPrimary;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDist = -mvPos.z;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const CONN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uFocusDist;

  varying vec2 vUv;
  varying float vProgress;
  varying float vAlpha;
  varying float vPulsePhase;
  varying float vIsPrimary;
  varying float vViewDist;

  void main() {
    float distFromCenter = abs(vUv.y - 0.5) * 2.0;
    float core = exp(-distFromCenter * distFromCenter * 6.5);
    float halo = exp(-distFromCenter * distFromCenter * 1.9);

    float growMask = 1.0 - smoothstep(max(0.0, vProgress - 0.06), vProgress + 0.01, vUv.x);
    float headFlare = exp(-pow((vUv.x - vProgress) * 14.0, 2.0)) * step(vProgress, 0.995);
    float pulseWave = pow(max(0.0, sin((vUv.x * 2.4 - uTime * 1.25 + vPulsePhase) * 3.14159)), 6.0);
    float endTaper = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);

    float depthDelta = abs(vViewDist - uFocusDist);
    float coc = clamp((depthDelta - 3.5) * 0.08, 0.0, 0.55);

    vec3 outerPurple = vec3(0.46, 0.18, 0.95);
    vec3 innerLavender = vec3(0.86, 0.76, 1.25);
    vec3 hotWhite = vec3(1.55, 1.42, 1.85);

    vec3 col = mix(outerPurple * halo, innerLavender, core * 0.85);
    col += hotWhite * (pulseWave * 0.55 + headFlare * 1.25) * core;

    float baseVisibility = mix(0.34, 0.72, vIsPrimary);
    float alpha = (core * 0.72 + halo * 0.22 + headFlare * 0.62)
      * growMask
      * endTaper
      * vAlpha
      * baseVisibility
      * (1.0 - coc * 0.35);

    if (alpha < 0.003) discard;

    gl_FragColor = vec4(col * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const NODE_POINTS_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aHot;

  varying float vAlpha;
  varying float vHot;
  varying float vViewDist;

  void main() {
    vAlpha = aAlpha;
    vHot = aHot;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDist = -mvPos.z;
    gl_PointSize = clamp(aSize * (250.0 / max(1.5, vViewDist)), 1.5, 34.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const NODE_POINTS_FRAGMENT_SHADER = /* glsl */ `
  uniform float uFocusDist;

  varying float vAlpha;
  varying float vHot;
  varying float vViewDist;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;

    float depthDelta = abs(vViewDist - uFocusDist);
    float coc = clamp((depthDelta - 3.5) * 0.14, 0.0, 0.7);

    float core = exp(-d * d * mix(10.0, 3.8, coc));
    float aura = exp(-d * d * 2.6);

    vec3 purpleAura = vec3(0.55, 0.25, 1.05);
    vec3 whiteCore = vec3(1.45, 1.38, 1.85);

    vec3 col = mix(purpleAura * aura, whiteCore, core * (0.65 + 0.35 * vHot));
    float alpha = (core * 0.9 + aura * 0.45) * vAlpha * (1.0 - coc * 0.35);

    gl_FragColor = vec4(col * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function NeuralNetworkFilamentsAndBeads({
  nodes,
  visibleSlice,
  posMsRef,
  latestIdxRef,
  activeIdxRef,
  focusDistRef,
  motionScale,
}: {
  nodes: NeuralWordNodeDef[];
  visibleSlice: NeuralWordNodeDef[];
  posMsRef: React.MutableRefObject<number>;
  latestIdxRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  focusDistRef: React.MutableRefObject<number>;
  motionScale: number;
}) {
  const ribbonMatRef = useRef<THREE.ShaderMaterial>(null);
  const beadMatRef = useRef<THREE.ShaderMaterial>(null);

  const { ribbonGeo, ribbonAttrs, ribbonInitialUniforms } = useMemo(() => {
    const vertsPerConn = (CONN_SEGMENTS + 1) * 2;
    const totalVerts = MAX_CONNECTIONS * vertsPerConn;
    const indicesPerConn = CONN_SEGMENTS * 6;
    const totalIndices = MAX_CONNECTIONS * indicesPerConn;

    const positions = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const progress = new Float32Array(totalVerts);
    const alphas = new Float32Array(totalVerts);
    const pulsePhases = new Float32Array(totalVerts);
    const isPrimaries = new Float32Array(totalVerts);
    const indices = new Uint16Array(totalIndices);

    let vCursor = 0;
    let iCursor = 0;
    for (let c = 0; c < MAX_CONNECTIONS; c++) {
      const baseV = c * vertsPerConn;
      for (let s = 0; s <= CONN_SEGMENTS; s++) {
        const u = s / CONN_SEGMENTS;
        uvs[vCursor * 2] = u;
        uvs[vCursor * 2 + 1] = 0;
        vCursor++;
        uvs[vCursor * 2] = u;
        uvs[vCursor * 2 + 1] = 1;
        vCursor++;
      }
      for (let s = 0; s < CONN_SEGMENTS; s++) {
        const a = baseV + s * 2;
        const b = a + 1;
        const d = a + 2;
        const e = a + 3;
        indices[iCursor++] = a;
        indices[iCursor++] = d;
        indices[iCursor++] = b;
        indices[iCursor++] = b;
        indices[iCursor++] = d;
        indices[iCursor++] = e;
      }
    }

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const progAttr = new THREE.BufferAttribute(progress, 1);
    progAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(alphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    const pulseAttr = new THREE.BufferAttribute(pulsePhases, 1);
    pulseAttr.setUsage(THREE.DynamicDrawUsage);
    const primaryAttr = new THREE.BufferAttribute(isPrimaries, 1);
    primaryAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute("position", posAttr);
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute("aProgress", progAttr);
    geo.setAttribute("aAlpha", alphaAttr);
    geo.setAttribute("aPulsePhase", pulseAttr);
    geo.setAttribute("aIsPrimary", primaryAttr);
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);

    return {
      ribbonGeo: geo,
      ribbonAttrs: { posAttr, progAttr, alphaAttr, pulseAttr, primaryAttr },
      ribbonInitialUniforms: {
        uTime: { value: 0 },
        uFocusDist: { value: 10 },
      },
    };
  }, []);

  const { beadGeo, beadAttrs, beadInitialUniforms } = useMemo(() => {
    const positions = new Float32Array(MAX_SYNAPTIC_BEADS * 3);
    const sizes = new Float32Array(MAX_SYNAPTIC_BEADS);
    const alphas = new Float32Array(MAX_SYNAPTIC_BEADS);
    const hots = new Float32Array(MAX_SYNAPTIC_BEADS);

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(sizes, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(alphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    const hotAttr = new THREE.BufferAttribute(hots, 1);
    hotAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute("position", posAttr);
    geo.setAttribute("aSize", sizeAttr);
    geo.setAttribute("aAlpha", alphaAttr);
    geo.setAttribute("aHot", hotAttr);
    geo.setDrawRange(0, 0);

    return {
      beadGeo: geo,
      beadAttrs: { posAttr, sizeAttr, alphaAttr, hotAttr },
      beadInitialUniforms: { uFocusDist: { value: 10 } },
    };
  }, []);

  useEffect(() => {
    return () => {
      ribbonGeo.dispose();
      beadGeo.dispose();
    };
  }, [ribbonGeo, beadGeo]);

  const posA = useMemo(() => new THREE.Vector3(), []);
  const posB = useMemo(() => new THREE.Vector3(), []);
  const ctrl = useMemo(() => new THREE.Vector3(), []);
  const pt = useMemo(() => new THREE.Vector3(), []);
  const ptNext = useMemo(() => new THREE.Vector3(), []);
  const tang = useMemo(() => new THREE.Vector3(), []);
  const viewDir = useMemo(() => new THREE.Vector3(), []);
  const side = useMemo(() => new THREE.Vector3(), []);

  useFrame((state) => {
    const nowMs = posMsRef.current;
    const elapsedS = state.clock.elapsedTime;
    const latestIdx = latestIdxRef.current;
    const activeIdx = activeIdxRef.current;
    const minVisibleIdx =
      visibleSlice.length > 0 ? visibleSlice[0].index : Number.MAX_SAFE_INTEGER;

    if (ribbonMatRef.current) {
      ribbonMatRef.current.uniforms.uTime.value = motionScale > 0.001 ? elapsedS : 0;
      ribbonMatRef.current.uniforms.uFocusDist.value = focusDistRef.current;
    }
    if (beadMatRef.current) {
      beadMatRef.current.uniforms.uFocusDist.value = focusDistRef.current;
    }

    const posArr = ribbonAttrs.posAttr.array as Float32Array;
    const progArr = ribbonAttrs.progAttr.array as Float32Array;
    const alphaArr = ribbonAttrs.alphaAttr.array as Float32Array;
    const pulseArr = ribbonAttrs.pulseAttr.array as Float32Array;
    const primArr = ribbonAttrs.primaryAttr.array as Float32Array;

    const beadPosArr = beadAttrs.posAttr.array as Float32Array;
    const beadSizeArr = beadAttrs.sizeAttr.array as Float32Array;
    const beadAlphaArr = beadAttrs.alphaAttr.array as Float32Array;
    const beadHotArr = beadAttrs.hotAttr.array as Float32Array;

    let connCount = 0;
    let beadCount = 0;

    for (let vi = 0; vi < visibleSlice.length; vi++) {
      const node = visibleSlice[vi];
      const rank = Math.max(0, latestIdx - node.index);
      const retAlpha = computeNodeRetentionAlpha(node, nowMs, rank);
      if (retAlpha <= 0.01) continue;

      if (beadCount < MAX_SYNAPTIC_BEADS) {
        computeDriftedPos(node, elapsedS, motionScale, pt);
        viewDir.subVectors(pt, state.camera.position).normalize();
        const bi = beadCount * 3;
        beadPosArr[bi] = pt.x + viewDir.x * 0.16;
        beadPosArr[bi + 1] = pt.y - 0.02 + viewDir.y * 0.16;
        beadPosArr[bi + 2] = pt.z + viewDir.z * 0.16;

        const isActive = node.index === activeIdx;
        beadSizeArr[beadCount] = isActive ? 0.52 : 0.25;
        beadAlphaArr[beadCount] = retAlpha * (isActive ? 0.62 : 0.36);
        beadHotArr[beadCount] = isActive ? 1.0 : 0.4;
        beadCount++;
      }

      for (let ci = 0; ci < node.connections.length; ci++) {
        if (connCount >= MAX_CONNECTIONS) break;
        const conn = node.connections[ci];
        if (conn.fromIndex < minVisibleIdx || conn.fromIndex >= nodes.length) {
          continue;
        }
        const fromNode = nodes[conn.fromIndex];
        const fromRank = Math.max(0, latestIdx - fromNode.index);
        const fromAlpha = computeNodeRetentionAlpha(fromNode, nowMs, fromRank);
        const connAlpha = Math.min(retAlpha, fromAlpha);
        if (connAlpha <= 0.01) continue;

        computeDriftedPos(fromNode, elapsedS, motionScale, posA);
        computeDriftedPos(node, elapsedS, motionScale, posB);

        ctrl.addVectors(posA, posB).multiplyScalar(0.5).add(conn.controlOffset);
        if (motionScale > 0.001) {
          ctrl.y += Math.sin(elapsedS * 0.8 + conn.pulsePhase) * 0.08 * motionScale;
        }

        const ageMs = Math.max(0, nowMs - node.timeMs);
        const rawDraw = Math.min(1, ageMs / 380);
        const drawProgress = 1 - Math.pow(1 - rawDraw, 3);
        const firingBoost = Math.max(0, 1 - ageMs / 1000);

        const halfWidth = (conn.isPrimary ? 0.022 : 0.015) * (1 + firingBoost * 0.42);
        const vertsPerConn = (CONN_SEGMENTS + 1) * 2;
        const baseV = connCount * vertsPerConn;

        for (let s = 0; s <= CONN_SEGMENTS; s++) {
          const t = s / CONN_SEGMENTS;
          const invT = 1 - t;
          pt.set(
            invT * invT * posA.x + 2 * invT * t * ctrl.x + t * t * posB.x,
            invT * invT * posA.y + 2 * invT * t * ctrl.y + t * t * posB.y,
            invT * invT * posA.z + 2 * invT * t * ctrl.z + t * t * posB.z
          );

          const tNext = Math.min(1, t + 0.03);
          const invNext = 1 - tNext;
          if (s < CONN_SEGMENTS) {
            ptNext.set(
              invNext * invNext * posA.x + 2 * invNext * tNext * ctrl.x + tNext * tNext * posB.x,
              invNext * invNext * posA.y + 2 * invNext * tNext * ctrl.y + tNext * tNext * posB.y,
              invNext * invNext * posA.z + 2 * invNext * tNext * ctrl.z + tNext * tNext * posB.z
            );
            tang.subVectors(ptNext, pt);
          } else {
            tang.subVectors(posB, ctrl);
          }
          if (tang.lengthSq() < 1e-6) tang.set(0, 0, -1);
          tang.normalize();

          viewDir.subVectors(state.camera.position, pt).normalize();
          side.crossVectors(tang, viewDir);
          if (side.lengthSq() < 1e-5) side.set(1, 0, 0);
          side.normalize().multiplyScalar(halfWidth);

          const vIdx0 = baseV + s * 2;
          const vIdx1 = vIdx0 + 1;

          posArr[vIdx0 * 3] = pt.x - side.x;
          posArr[vIdx0 * 3 + 1] = pt.y - side.y;
          posArr[vIdx0 * 3 + 2] = pt.z - side.z;

          posArr[vIdx1 * 3] = pt.x + side.x;
          posArr[vIdx1 * 3 + 1] = pt.y + side.y;
          posArr[vIdx1 * 3 + 2] = pt.z + side.z;

          progArr[vIdx0] = drawProgress;
          progArr[vIdx1] = drawProgress;
          alphaArr[vIdx0] = connAlpha;
          alphaArr[vIdx1] = connAlpha;
          pulseArr[vIdx0] = conn.pulsePhase;
          pulseArr[vIdx1] = conn.pulsePhase;
          primArr[vIdx0] = conn.isPrimary ? 1.0 : 0.0;
          primArr[vIdx1] = conn.isPrimary ? 1.0 : 0.0;
        }

        const nodeTStops = conn.isPrimary ? [0.24, 0.54, 0.82] : [0.36, 0.72];
        for (let nb = 0; nb < nodeTStops.length; nb++) {
          if (beadCount >= MAX_SYNAPTIC_BEADS) break;
          const driftSlide =
            motionScale > 0.001
              ? Math.sin(elapsedS * 0.7 + conn.pulsePhase + nb * 2.1) * 0.055
              : 0;
          const tb = THREE.MathUtils.clamp(nodeTStops[nb] + driftSlide, 0.08, 0.92);
          if (tb > drawProgress) continue;

          const invB = 1 - tb;
          const bi = beadCount * 3;
          beadPosArr[bi] = invB * invB * posA.x + 2 * invB * tb * ctrl.x + tb * tb * posB.x;
          beadPosArr[bi + 1] = invB * invB * posA.y + 2 * invB * tb * ctrl.y + tb * tb * posB.y;
          beadPosArr[bi + 2] = invB * invB * posA.z + 2 * invB * tb * ctrl.z + tb * tb * posB.z;

          const shimmer =
            motionScale > 0.001
              ? 0.72 + 0.28 * Math.sin(elapsedS * 2.8 + conn.pulsePhase + nb * 1.9)
              : 0.85;
          beadSizeArr[beadCount] = (conn.isPrimary ? 0.21 : 0.16) * shimmer;
          beadAlphaArr[beadCount] = connAlpha * (0.65 + firingBoost * 0.35) * shimmer;
          beadHotArr[beadCount] = 0.55 + firingBoost * 0.45;
          beadCount++;
        }

        if (firingBoost > 0.02 && beadCount < MAX_SYNAPTIC_BEADS) {
          const tf = Math.min(drawProgress, 0.08 + (1 - firingBoost) * 0.92);
          const invF = 1 - tf;
          const bi = beadCount * 3;
          beadPosArr[bi] = invF * invF * posA.x + 2 * invF * tf * ctrl.x + tf * tf * posB.x;
          beadPosArr[bi + 1] = invF * invF * posA.y + 2 * invF * tf * ctrl.y + tf * tf * posB.y;
          beadPosArr[bi + 2] = invF * invF * posA.z + 2 * invF * tf * ctrl.z + tf * tf * posB.z;

          beadSizeArr[beadCount] = 0.28 * (0.5 + firingBoost * 0.5);
          beadAlphaArr[beadCount] = connAlpha * firingBoost;
          beadHotArr[beadCount] = 1.0;
          beadCount++;
        }

        connCount++;
      }
    }

    ribbonGeo.setDrawRange(0, connCount * CONN_SEGMENTS * 6);
    if (connCount > 0) {
      ribbonAttrs.posAttr.needsUpdate = true;
      ribbonAttrs.progAttr.needsUpdate = true;
      ribbonAttrs.alphaAttr.needsUpdate = true;
      ribbonAttrs.pulseAttr.needsUpdate = true;
      ribbonAttrs.primaryAttr.needsUpdate = true;
    }

    beadGeo.setDrawRange(0, beadCount);
    if (beadCount > 0) {
      beadAttrs.posAttr.needsUpdate = true;
      beadAttrs.sizeAttr.needsUpdate = true;
      beadAttrs.alphaAttr.needsUpdate = true;
      beadAttrs.hotAttr.needsUpdate = true;
    }
  });

  return (
    <group>
      <mesh geometry={ribbonGeo} frustumCulled={false} renderOrder={1}>
        <shaderMaterial
          ref={ribbonMatRef}
          uniforms={ribbonInitialUniforms}
          vertexShader={CONN_VERTEX_SHADER}
          fragmentShader={CONN_FRAGMENT_SHADER}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
      <points geometry={beadGeo} frustumCulled={false} renderOrder={2}>
        <shaderMaterial
          ref={beadMatRef}
          uniforms={beadInitialUniforms}
          vertexShader={NODE_POINTS_VERTEX_SHADER}
          fragmentShader={NODE_POINTS_FRAGMENT_SHADER}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </points>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Glowing Word-Spawn Particle Burst Pool (Zero Buffer Uploads When Idle)
// ---------------------------------------------------------------------------

interface BurstSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
  hot: number;
}

function WordSpawnBurstPool({
  nodes,
  latestIdxRef,
  particleIntensity,
  motionScale,
  focusDistRef,
}: {
  nodes: NeuralWordNodeDef[];
  latestIdxRef: React.MutableRefObject<number>;
  particleIntensity: number;
  motionScale: number;
  focusDistRef: React.MutableRefObject<number>;
}) {
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const prevLatestRef = useRef<number>(-1);
  const cursorRef = useRef<number>(0);
  const prevDrawCountRef = useRef<number>(0);

  const { slots, geo, attrs, initialUniforms } = useMemo(() => {
    const slotList: BurstSlot[] = Array.from({ length: MAX_BURST_PARTICLES }, () => ({
      active: false,
      age: 0,
      life: 1,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      size: 0.14,
      hot: 0.8,
    }));

    const positions = new Float32Array(MAX_BURST_PARTICLES * 3);
    const sizes = new Float32Array(MAX_BURST_PARTICLES);
    const alphas = new Float32Array(MAX_BURST_PARTICLES);
    const hots = new Float32Array(MAX_BURST_PARTICLES);

    const g = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(sizes, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(alphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    const hotAttr = new THREE.BufferAttribute(hots, 1);
    hotAttr.setUsage(THREE.DynamicDrawUsage);

    g.setAttribute("position", posAttr);
    g.setAttribute("aSize", sizeAttr);
    g.setAttribute("aAlpha", alphaAttr);
    g.setAttribute("aHot", hotAttr);
    g.setDrawRange(0, 0);

    return {
      slots: slotList,
      geo: g,
      attrs: { posAttr, sizeAttr, alphaAttr, hotAttr },
      initialUniforms: { uFocusDist: { value: 10 } },
    };
  }, []);

  useEffect(() => () => geo.dispose(), [geo]);

  useEffect(() => {
    prevLatestRef.current = -1;
    for (let i = 0; i < slots.length; i++) slots[i].active = false;
  }, [nodes, slots]);

  useFrame((_, dt) => {
    // Trigger spawn particles right inside useFrame on exact GPU frame of word onset
    const latestIdx = latestIdxRef.current;
    const prev = prevLatestRef.current;
    if (latestIdx !== prev) {
      prevLatestRef.current = latestIdx;
      if (latestIdx >= 0 && particleIntensity > 0.02 && prev >= 0 && latestIdx > prev && latestIdx - prev <= 4) {
        const perWord = Math.round(10 + particleIntensity * 12);
        for (let wi = prev + 1; wi <= latestIdx; wi++) {
          const node = nodes[wi];
          if (!node) continue;
          for (let p = 0; p < perWord; p++) {
            const slot = slots[cursorRef.current];
            cursorRef.current = (cursorRef.current + 1) % MAX_BURST_PARTICLES;

            const theta = Math.random() * Math.PI * 2;
            const phi = Math.acos(2 * Math.random() - 1);
            const speed = (0.7 + Math.random() * 1.8) * (0.65 + node.weight * 0.5);

            slot.active = true;
            slot.age = 0;
            slot.life = 0.72 + Math.random() * 0.5;
            slot.pos.set(
              node.basePos.x + (Math.random() - 0.5) * 0.32,
              node.basePos.y + (Math.random() - 0.5) * 0.18,
              node.basePos.z + (Math.random() - 0.5) * 0.18
            );
            slot.vel.set(
              Math.sin(phi) * Math.cos(theta) * speed * 1.25,
              Math.sin(phi) * Math.sin(theta) * speed * 0.85,
              Math.cos(phi) * speed
            );
            slot.size = 0.11 + Math.random() * 0.15;
            slot.hot = Math.random() > 0.4 ? 1.0 : 0.45;
          }
        }
      }
    }

    if (matRef.current) {
      matRef.current.uniforms.uFocusDist.value = focusDistRef.current;
    }
    const safeDt = Math.min(dt, 0.05);
    const drag = Math.pow(0.16, safeDt);

    const posArr = attrs.posAttr.array as Float32Array;
    const sizeArr = attrs.sizeAttr.array as Float32Array;
    const alphaArr = attrs.alphaAttr.array as Float32Array;
    const hotArr = attrs.hotAttr.array as Float32Array;

    let drawCount = 0;
    for (let i = 0; i < MAX_BURST_PARTICLES; i++) {
      const s = slots[i];
      if (!s.active) continue;
      s.age += safeDt * (motionScale > 0.001 ? 1 : 2.2);
      if (s.age >= s.life) {
        s.active = false;
        continue;
      }

      if (motionScale > 0.001) {
        s.pos.addScaledVector(s.vel, safeDt);
        s.vel.multiplyScalar(drag);
      }

      const t = s.age / s.life;
      const alpha = (1 - t) * (1 - t) * Math.min(1, s.age / 0.06) * (0.45 + particleIntensity * 0.55);

      const p3 = drawCount * 3;
      posArr[p3] = s.pos.x;
      posArr[p3 + 1] = s.pos.y;
      posArr[p3 + 2] = s.pos.z;
      sizeArr[drawCount] = s.size * (1 - t * 0.35);
      alphaArr[drawCount] = alpha;
      hotArr[drawCount] = s.hot;
      drawCount++;
    }

    if (drawCount === 0 && prevDrawCountRef.current === 0) return;
    prevDrawCountRef.current = drawCount;

    geo.setDrawRange(0, drawCount);
    if (drawCount > 0) {
      attrs.posAttr.needsUpdate = true;
      attrs.sizeAttr.needsUpdate = true;
      attrs.alphaAttr.needsUpdate = true;
      attrs.hotAttr.needsUpdate = true;
    }
  });

  return (
    <points geometry={geo} frustumCulled={false} renderOrder={3}>
      <shaderMaterial
        ref={matRef}
        uniforms={initialUniforms}
        vertexShader={NODE_POINTS_VERTEX_SHADER}
        fragmentShader={NODE_POINTS_FRAGMENT_SHADER}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}

// ---------------------------------------------------------------------------
// Deep-Space Floating Dust & Faint Purple Atmospheric Glows
// ---------------------------------------------------------------------------

const DUST_VERTEX_SHADER = /* glsl */ `
  uniform vec3 uCamCenter;
  uniform float uTime;
  uniform float uMotionScale;
  attribute float aSize;
  attribute float aPhase;
  attribute float aViolet;

  varying float vAlpha;
  varying float vViolet;
  varying float vViewDist;

  void main() {
    vec3 boxSize = vec3(32.0, 20.0, 32.0);
    vec3 drift = vec3(
      sin(uTime * 0.14 + aPhase) * 0.55,
      cos(uTime * 0.11 + aPhase * 1.3) * 0.45,
      sin(uTime * 0.09 + aPhase * 0.7) * 0.55
    ) * uMotionScale;

    vec3 worldPos = mod(position + drift - uCamCenter + boxSize * 0.5, boxSize) - boxSize * 0.5 + uCamCenter;
    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    vViewDist = -mvPos.z;

    float edgeFade = smoothstep(16.0, 8.5, length(worldPos - uCamCenter));
    float twinkle = 0.55 + 0.45 * sin(uTime * 1.4 + aPhase * 3.1);
    vAlpha = edgeFade * twinkle;
    vViolet = aViolet;

    gl_PointSize = clamp(aSize * (210.0 / max(2.0, vViewDist)), 1.0, 12.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const DUST_FRAGMENT_SHADER = /* glsl */ `
  uniform float uIntensity;
  uniform float uFocusDist;

  varying float vAlpha;
  varying float vViolet;
  varying float vViewDist;

  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;

    float coc = clamp((abs(vViewDist - uFocusDist) - 4.0) * 0.1, 0.0, 0.65);
    float falloff = exp(-d * d * mix(5.5, 2.5, coc));

    vec3 whiteDust = vec3(0.75, 0.78, 0.92);
    vec3 purpleDust = vec3(0.62, 0.34, 0.98);
    vec3 col = mix(whiteDust, purpleDust, vViolet);

    float alpha = falloff * vAlpha * uIntensity * 0.4;
    gl_FragColor = vec4(col * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const NEBULA_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uPulse;
  uniform float uOpacity;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec2 c = (vUv - 0.5) * 2.0;
    float r = length(c);
    if (r > 1.0) discard;

    float n = noise(vUv * 2.8 + vec2(uTime * 0.03, -uTime * 0.02));
    float radial = pow(1.0 - r, 2.5);
    float mask = radial * (0.58 + 0.5 * n);

    vec3 deepPurple = vec3(0.24, 0.07, 0.48);
    vec3 softViolet = vec3(0.45, 0.20, 0.78);
    vec3 col = mix(deepPurple, softViolet, n) * (1.0 + uPulse * 0.42);

    float alpha = mask * uOpacity;
    gl_FragColor = vec4(col * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const NEBULA_LAYERS = [
  { pos: [-5.5, 2.4, -14] as [number, number, number], scale: 20, opacity: 0.07 },
  { pos: [6.0, -2.6, -18] as [number, number, number], scale: 24, opacity: 0.055 },
  { pos: [0.5, 0.6, -24] as [number, number, number], scale: 28, opacity: 0.06 },
];

function PitchBlackAtmosphere({
  camTargetRef,
  focusDistRef,
  latestIdxRef,
  particleIntensity,
  effectsEnabled,
  motionScale,
}: {
  camTargetRef: React.MutableRefObject<THREE.Vector3>;
  focusDistRef: React.MutableRefObject<number>;
  latestIdxRef: React.MutableRefObject<number>;
  particleIntensity: number;
  effectsEnabled: boolean;
  motionScale: number;
}) {
  const nebulaGroupRef = useRef<THREE.Group>(null);
  const dustMatRef = useRef<THREE.ShaderMaterial>(null);
  const nebulaMatRefs = useRef<(THREE.ShaderMaterial | null)[]>([null, null, null]);
  const pulseRef = useRef(0);
  const prevIdxRef = useRef(latestIdxRef.current);

  const { dustGeo, dustInitialUniforms, nebulaGeo, nebulaInitialUniforms } = useMemo(() => {
    const rng = createRng(48271);
    const positions = new Float32Array(AMBIENT_DUST_COUNT * 3);
    const sizes = new Float32Array(AMBIENT_DUST_COUNT);
    const phases = new Float32Array(AMBIENT_DUST_COUNT);
    const violets = new Float32Array(AMBIENT_DUST_COUNT);

    for (let i = 0; i < AMBIENT_DUST_COUNT; i++) {
      positions[i * 3] = (rng() - 0.5) * 32;
      positions[i * 3 + 1] = (rng() - 0.5) * 20;
      positions[i * 3 + 2] = (rng() - 0.5) * 32;
      sizes[i] = 0.09 + rng() * 0.15;
      phases[i] = rng() * Math.PI * 2;
      violets[i] = rng() > 0.45 ? 0.35 + rng() * 0.65 : 0.08;
    }

    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    dGeo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    dGeo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    dGeo.setAttribute("aViolet", new THREE.BufferAttribute(violets, 1));

    const dUniforms = {
      uCamCenter: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uMotionScale: { value: 1 },
      uIntensity: { value: 0.75 },
      uFocusDist: { value: 10 },
    };

    const nGeo = new THREE.PlaneGeometry(1, 1);
    const nUniforms = NEBULA_LAYERS.map((l) => ({
      uTime: { value: 0 },
      uPulse: { value: 0 },
      uOpacity: { value: l.opacity },
    }));

    return {
      dustGeo: dGeo,
      dustInitialUniforms: dUniforms,
      nebulaGeo: nGeo,
      nebulaInitialUniforms: nUniforms,
    };
  }, []);

  useEffect(() => {
    return () => {
      dustGeo.dispose();
      nebulaGeo.dispose();
    };
  }, [dustGeo, nebulaGeo]);

  useFrame((state, dt) => {
    const safeDt = Math.min(dt, 0.05);
    const liveLatest = latestIdxRef.current;
    if (liveLatest !== prevIdxRef.current && liveLatest >= 0) {
      prevIdxRef.current = liveLatest;
      pulseRef.current = 1.0;
    }
    pulseRef.current = Math.max(0, pulseRef.current - safeDt * 1.4);

    if (dustMatRef.current) {
      const du = dustMatRef.current.uniforms;
      du.uCamCenter.value.copy(camTargetRef.current);
      du.uTime.value = motionScale > 0.001 ? state.clock.elapsedTime : 0;
      du.uMotionScale.value = motionScale;
      du.uIntensity.value = Math.max(0.1, particleIntensity);
      du.uFocusDist.value = focusDistRef.current;
    }

    if (nebulaGroupRef.current) {
      nebulaGroupRef.current.position.copy(camTargetRef.current);
      nebulaGroupRef.current.quaternion.copy(state.camera.quaternion);
    }

    const glowScale = effectsEnabled ? 1 : 0.25;
    for (let i = 0; i < NEBULA_LAYERS.length; i++) {
      const mat = nebulaMatRefs.current[i];
      if (!mat) continue;
      mat.uniforms.uTime.value = (motionScale > 0.001 ? state.clock.elapsedTime : 0) + i * 7.3;
      mat.uniforms.uPulse.value = pulseRef.current;
      mat.uniforms.uOpacity.value = NEBULA_LAYERS[i].opacity * glowScale;
    }
  });

  return (
    <>
      {particleIntensity > 0.02 && (
        <points geometry={dustGeo} frustumCulled={false} renderOrder={0}>
          <shaderMaterial
            ref={dustMatRef}
            uniforms={dustInitialUniforms}
            vertexShader={DUST_VERTEX_SHADER}
            fragmentShader={DUST_FRAGMENT_SHADER}
            transparent
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </points>
      )}

      <group ref={nebulaGroupRef}>
        {NEBULA_LAYERS.map((glow, idx) => (
          <mesh
            key={idx}
            geometry={nebulaGeo}
            position={glow.pos}
            scale={[glow.scale, glow.scale, 1]}
            renderOrder={-1}
          >
            <shaderMaterial
              ref={(el) => {
                nebulaMatRefs.current[idx] = el;
              }}
              uniforms={nebulaInitialUniforms[idx]}
              vertexShader={WORD_VERTEX_SHADER}
              fragmentShader={NEBULA_FRAGMENT_SHADER}
              transparent
              depthWrite={false}
              blending={THREE.AdditiveBlending}
            />
          </mesh>
        ))}
      </group>
    </>
  );
}

// ---------------------------------------------------------------------------
// Cinematic 3D Camera Rig & Lightweight Post-Processing Pipeline
// ---------------------------------------------------------------------------

type NeuralCameraAngle = "closeup" | "orbital";

function NeuralCameraRig({
  nodes,
  visibleSlice,
  latestIdxRef,
  activeIdxRef,
  camTargetRef,
  focusDistRef,
  fontScale,
  motionScale,
  cameraAngle,
  shouldAnimate,
}: {
  nodes: NeuralWordNodeDef[];
  visibleSlice: NeuralWordNodeDef[];
  latestIdxRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  camTargetRef: React.MutableRefObject<THREE.Vector3>;
  focusDistRef: React.MutableRefObject<number>;
  fontScale: number;
  motionScale: number;
  cameraAngle: NeuralCameraAngle;
  shouldAnimate: boolean;
}) {
  const { camera, pointer, size } = useThree();
  const desiredTarget = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const desiredCamPos = useMemo(() => new THREE.Vector3(0, 0.15, 5.4), []);
  const smoothTarget = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const activePos = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const prevNodePos = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const clusterScratch = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const initializedRef = useRef(false);
  const lastNodeIdxRef = useRef(-1);
  const targetDampRef = useRef(9.2);
  const camDampRef = useRef(7.2);
  const framingDistRef = useRef(5.4);
  const arcPullbackRef = useRef(0);
  const prevAngleRef = useRef<NeuralCameraAngle>(cameraAngle);
  const wasAnimatingRef = useRef<boolean>(shouldAnimate);
  const snapNextFrameRef = useRef(false);

  useEffect(() => {
    initializedRef.current = false;
    lastNodeIdxRef.current = -1;
    framingDistRef.current = 5.4;
    arcPullbackRef.current = 0;
  }, [nodes]);

  useEffect(() => {
    if (prevAngleRef.current !== cameraAngle) {
      prevAngleRef.current = cameraAngle;
      if (!shouldAnimate || motionScale === 0) {
        snapNextFrameRef.current = true;
      }
    }
  }, [cameraAngle, shouldAnimate, motionScale]);

  useEffect(() => {
    if (!wasAnimatingRef.current && shouldAnimate) {
      snapNextFrameRef.current = true;
    }
    wasAnimatingRef.current = shouldAnimate;
  }, [shouldAnimate]);

  useFrame((state, dt) => {
    const safeDt = Math.min(dt, 0.05);
    const t = state.clock.elapsedTime;
    const spawnedIdx = latestIdxRef.current;
    const activeNode =
      activeIdxRef.current >= 0 && nodes[activeIdxRef.current]
        ? nodes[activeIdxRef.current]
        : spawnedIdx >= 0 && nodes[spawnedIdx]
        ? nodes[spawnedIdx]
        : visibleSlice.length > 0
        ? visibleSlice[0]
        : null;

    let targetFramingDist = 5.4;

    if (activeNode) {
      computeDriftedPos(activeNode, t, motionScale, activePos);

      if (cameraAngle === "orbital") {
        // Wide orbital look target: average of the last 4 spawned words blended toward active word
        desiredTarget.set(0, 0, 0);
        let count = 0;
        for (let i = visibleSlice.length - 1; i >= 0 && count < 4; i--) {
          const item = visibleSlice[i];
          if (item.index <= Math.max(spawnedIdx, activeNode.index)) {
            computeDriftedPos(item, t, motionScale, clusterScratch);
            desiredTarget.add(clusterScratch);
            count++;
          }
        }
        if (count > 0) {
          desiredTarget.divideScalar(count);
          desiredTarget.lerp(activePos, 0.72);
        } else {
          desiredTarget.copy(activePos);
        }
      } else {
        // Balanced close-up: 82% active word blended with 18% recent cluster so neighbors stay framed
        desiredTarget.set(0, 0, 0);
        let count = 0;
        for (let i = visibleSlice.length - 1; i >= 0 && count < 3; i--) {
          const item = visibleSlice[i];
          if (item.index <= Math.max(spawnedIdx, activeNode.index)) {
            computeDriftedPos(item, t, motionScale, clusterScratch);
            desiredTarget.add(clusterScratch);
            count++;
          }
        }
        if (count > 0) {
          desiredTarget.divideScalar(count);
          desiredTarget.lerp(activePos, 0.82);
        } else {
          desiredTarget.copy(activePos);
        }
      }

      // Smooth middle-pace distance-adaptive choreography so transitions remain effortless to read
      if (activeNode.index !== lastNodeIdxRef.current) {
        if (lastNodeIdxRef.current >= 0 && initializedRef.current) {
          const jumpDist = prevNodePos.distanceTo(activePos);
          if (jumpDist < 2.6) {
            targetDampRef.current = 10.5;
            camDampRef.current = 8.2;
          } else if (jumpDist < 5.0) {
            targetDampRef.current = 9.2;
            camDampRef.current = 7.2;
            arcPullbackRef.current = Math.max(arcPullbackRef.current, 0.08 * motionScale);
          } else {
            targetDampRef.current = 8.2;
            camDampRef.current = 6.4;
            arcPullbackRef.current = Math.max(arcPullbackRef.current, 0.22 * motionScale);
          }
        }
        prevNodePos.copy(activePos);
        lastNodeIdxRef.current = activeNode.index;
      }

      // Dynamic anti-crop balanced framing for FOV=38° without abrupt zoom pumping
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(38 * 0.5));
      const viewAspect = Math.max(0.65, size.width / Math.max(1, size.height));
      const activeWorldH = 0.86 * fontScale * (0.90 + activeNode.weight * 0.24) * 1.12;
      const estAspect = Math.max(1.35, activeNode.text.length * 0.54 + 0.72);
      const estWordW = activeWorldH * estAspect;
      const distForWidth = estWordW / (0.72 * 2 * tanHalfFov * viewAspect);
      const distForHeight = activeWorldH / (0.62 * 2 * tanHalfFov);
      targetFramingDist = THREE.MathUtils.clamp(
        Math.max(5.2, distForWidth, distForHeight),
        5.2,
        7.6
      );
    } else {
      desiredTarget.set(0, 0, 0);
      activePos.set(0, 0, 0);
    }

    arcPullbackRef.current = THREE.MathUtils.damp(arcPullbackRef.current, 0, 4.2, safeDt);

    const snapNow =
      snapNextFrameRef.current ||
      !initializedRef.current ||
      smoothTarget.distanceTo(desiredTarget) > 14;

    framingDistRef.current = snapNow
      ? targetFramingDist
      : THREE.MathUtils.damp(framingDistRef.current, targetFramingDist, 4.5, safeDt);

    if (snapNow) {
      smoothTarget.copy(desiredTarget);
    } else {
      const td = cameraAngle === "orbital" ? 4.0 : targetDampRef.current;
      smoothTarget.x = THREE.MathUtils.damp(smoothTarget.x, desiredTarget.x, td, safeDt);
      smoothTarget.y = THREE.MathUtils.damp(smoothTarget.y, desiredTarget.y, td, safeDt);
      smoothTarget.z = THREE.MathUtils.damp(smoothTarget.z, desiredTarget.z, td, safeDt);
    }

    if (cameraAngle === "orbital") {
      // Wide orbital camera drift around the constellation
      const orbitX =
        motionScale > 0.001
          ? Math.sin(t * 0.19) * 2.15 * motionScale + pointer.x * 0.75 * motionScale
          : 0.9;
      const orbitY =
        motionScale > 0.001
          ? Math.cos(t * 0.14) * 1.05 * motionScale + pointer.y * 0.5 * motionScale
          : 0.35;
      const orbitZ =
        motionScale > 0.001
          ? 9.2 + Math.sin(t * 0.11) * 1.15 * motionScale
          : 9.2;

      desiredCamPos.set(
        smoothTarget.x + orbitX,
        smoothTarget.y + orbitY,
        smoothTarget.z + orbitZ
      );
    } else {
      // Minimal serene breathing + gentle pointer parallax
      const microX =
        motionScale > 0.001
          ? Math.sin(t * 0.35) * 0.14 * motionScale + pointer.x * 0.16 * motionScale
          : 0;
      const microY =
        motionScale > 0.001
          ? Math.cos(t * 0.27) * 0.08 * motionScale + pointer.y * 0.10 * motionScale
          : 0;
      const closeZ = framingDistRef.current + arcPullbackRef.current;

      desiredCamPos.set(
        smoothTarget.x + microX,
        smoothTarget.y + microY,
        smoothTarget.z + closeZ
      );
    }

    if (snapNow) {
      camera.position.copy(desiredCamPos);
      initializedRef.current = true;
      snapNextFrameRef.current = false;
    } else {
      const cd = cameraAngle === "orbital" ? 3.4 : camDampRef.current;
      camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredCamPos.x, cd, safeDt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredCamPos.y, cd, safeDt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamPos.z, cd, safeDt);
    }

    if (camera instanceof THREE.PerspectiveCamera) {
      const desiredFov = cameraAngle === "orbital" ? 46 : 38;
      const nextFov = snapNow
        ? desiredFov
        : THREE.MathUtils.damp(camera.fov, desiredFov, 4.5, safeDt);
      if (Math.abs(nextFov - camera.fov) > 0.01) {
        camera.fov = nextFov;
        camera.updateProjectionMatrix();
      }
    }

    camera.lookAt(smoothTarget);
    camTargetRef.current.copy(smoothTarget);

    const targetFocusDist = activeNode
      ? camera.position.distanceTo(activePos)
      : camera.position.distanceTo(smoothTarget);
    focusDistRef.current = snapNow
      ? targetFocusDist
      : THREE.MathUtils.damp(
          focusDistRef.current,
          targetFocusDist,
          16.0,
          safeDt
        );
  });

  return null;
}

function AudioClockDriver({
  nodes,
  playbackClockRef,
  fallbackPosMsRef,
  offsetMs,
  posMsRef,
  latestIdxRef,
  activeIdxRef,
  sliceSigRef,
  onSliceSigChange,
}: {
  nodes: NeuralWordNodeDef[];
  playbackClockRef?: React.MutableRefObject<PlaybackClock>;
  fallbackPosMsRef: React.MutableRefObject<number>;
  offsetMs: number;
  posMsRef: React.MutableRefObject<number>;
  latestIdxRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  sliceSigRef: React.MutableRefObject<string>;
  onSliceSigChange: (nextSig: string) => void;
}) {
  useFrame(() => {
    const rawMs = playbackClockRef
      ? Math.max(0, samplePlaybackClockMs(playbackClockRef.current) + offsetMs)
      : fallbackPosMsRef.current;

    posMsRef.current = rawMs;
    const latestIdx = getLatestSpawnedIndex(nodes, rawMs);
    latestIdxRef.current = latestIdx;

    let activeIdx = -1;
    if (latestIdx >= 0 && nodes[latestIdx]) {
      const latest = nodes[latestIdx];
      const next = nodes[latestIdx + 1];
      const cutoff = Math.min(
        next ? next.timeMs : Number.MAX_SAFE_INTEGER,
        latest.endMs + 600
      );
      if (rawMs < cutoff) {
        activeIdx = latestIdx;
      }
    }
    activeIdxRef.current = activeIdx;

    const sig = computeWindowSignature(nodes, rawMs, latestIdx);
    if (sig !== sliceSigRef.current) {
      sliceSigRef.current = sig;
      onSliceSigChange(sig);
    }
  }, -1);

  return null;
}

function computeWindowSignature(
  nodes: NeuralWordNodeDef[],
  posMs: number,
  latestIdx: number
): string {
  if (nodes.length === 0) return "empty";
  if (latestIdx < 0) {
    // Pre-warm first 2 words silently before intro finishes so word #0 spawns with 0ms texture stutter
    const prewarmEnd = Math.min(nodes.length - 1, PREWARM_AHEAD_WORDS - 1);
    return `0:${prewarmEnd}`;
  }
  let firstIdx = Math.max(0, latestIdx - MAX_VISIBLE_WORDS + 1);
  while (firstIdx <= latestIdx) {
    const n = nodes[firstIdx];
    const rank = latestIdx - firstIdx;
    if (computeNodeRetentionAlpha(n, posMs, rank) > 0.01) break;
    firstIdx++;
  }
  const lastIdx = Math.min(nodes.length - 1, latestIdx + PREWARM_AHEAD_WORDS);
  return `${firstIdx}:${lastIdx}`;
}

function NeuralPostFX() {
  const { gl, scene, camera, size } = useThree();
  const dpr = gl.getPixelRatio();

  // Zero-MSAA offscreen buffer saves GPU bandwidth (shaders already use smooth Gaussian AA)
  const { composer, renderTarget } = useMemo(() => {
    const rt = new THREE.WebGLRenderTarget(size.width, size.height, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    const comp = new EffectComposer(gl, rt);
    comp.addPass(new RenderPass(scene, camera));
    comp.addPass(
      new UnrealBloomPass(
        new THREE.Vector2(size.width, size.height),
        0.24,
        0.40,
        0.92
      )
    );
    comp.addPass(new OutputPass());
    return { composer: comp, renderTarget: rt };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, scene, camera]);

  useEffect(() => {
    composer.setPixelRatio(dpr);
    composer.setSize(size.width, size.height);
  }, [composer, size.width, size.height, dpr]);

  useEffect(() => {
    return () => {
      composer.dispose();
      renderTarget.dispose();
    };
  }, [composer, renderTarget]);

  useFrame(() => {
    composer.render();
  }, 1);

  return null;
}

function SceneInvalidator({
  depsKey,
  shouldAnimate,
}: {
  depsKey: string;
  shouldAnimate: boolean;
}) {
  const { invalidate } = useThree();
  useEffect(() => {
    if (!shouldAnimate) invalidate();
  }, [depsKey, shouldAnimate, invalidate]);
  return null;
}

// ---------------------------------------------------------------------------
// Complete Scene Content Inside R3F Canvas
// ---------------------------------------------------------------------------

const NeuralSceneContent = memo(function NeuralSceneContent({
  nodes,
  visibleSlice,
  playbackClockRef,
  fallbackPosMsRef,
  posMsRef,
  latestIdxRef,
  activeIdxRef,
  sliceSigRef,
  onSliceSigChange,
  settings,
  effectiveOffsetMs,
  reducedMotion,
  shouldAnimate,
  cameraAngle,
  pausedKey,
}: {
  nodes: NeuralWordNodeDef[];
  visibleSlice: NeuralWordNodeDef[];
  playbackClockRef?: React.MutableRefObject<PlaybackClock>;
  fallbackPosMsRef: React.MutableRefObject<number>;
  posMsRef: React.MutableRefObject<number>;
  latestIdxRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  sliceSigRef: React.MutableRefObject<string>;
  onSliceSigChange: (nextSig: string) => void;
  settings: AppSettings;
  effectiveOffsetMs: number;
  reducedMotion: boolean;
  shouldAnimate: boolean;
  cameraAngle: NeuralCameraAngle;
  pausedKey: string;
}) {
  const camTargetRef = useRef(new THREE.Vector3());
  const focusDistRef = useRef(3.6);
  const texCache = useMemo(() => new WordTextureCache(), []);

  useEffect(() => {
    return () => texCache.disposeAll();
  }, [texCache]);

  const intensityMul =
    settings.cinematicIntensity === "insane"
      ? 1.35
      : settings.cinematicIntensity === "low"
      ? 0.65
      : 1.0;
  const motionScale = reducedMotion ? 0 : intensityMul;
  const invalidatorKey = `${visibleSlice.length}-${settings.fontScale}-${settings.visualEffectsEnabled}-${shouldAnimate}-${cameraAngle}-${pausedKey}`;

  return (
    <>
      <color attach="background" args={["#000000"]} />

      <AudioClockDriver
        nodes={nodes}
        playbackClockRef={playbackClockRef}
        fallbackPosMsRef={fallbackPosMsRef}
        offsetMs={effectiveOffsetMs}
        posMsRef={posMsRef}
        latestIdxRef={latestIdxRef}
        activeIdxRef={activeIdxRef}
        sliceSigRef={sliceSigRef}
        onSliceSigChange={onSliceSigChange}
      />

      <NeuralCameraRig
        nodes={nodes}
        visibleSlice={visibleSlice}
        latestIdxRef={latestIdxRef}
        activeIdxRef={activeIdxRef}
        camTargetRef={camTargetRef}
        focusDistRef={focusDistRef}
        fontScale={settings.fontScale}
        motionScale={motionScale}
        cameraAngle={cameraAngle}
        shouldAnimate={shouldAnimate}
      />

      <PitchBlackAtmosphere
        camTargetRef={camTargetRef}
        focusDistRef={focusDistRef}
        latestIdxRef={latestIdxRef}
        particleIntensity={settings.particleIntensity}
        effectsEnabled={settings.visualEffectsEnabled}
        motionScale={motionScale}
      />

      <NeuralNetworkFilamentsAndBeads
        nodes={nodes}
        visibleSlice={visibleSlice}
        posMsRef={posMsRef}
        latestIdxRef={latestIdxRef}
        activeIdxRef={activeIdxRef}
        focusDistRef={focusDistRef}
        motionScale={motionScale}
      />

      <WordSpawnBurstPool
        nodes={nodes}
        latestIdxRef={latestIdxRef}
        particleIntensity={settings.particleIntensity}
        motionScale={motionScale}
        focusDistRef={focusDistRef}
      />

      {visibleSlice.map((node) => (
        <NeuralWordMesh
          key={`${node.index}-${node.text}`}
          node={node}
          texCache={texCache}
          posMsRef={posMsRef}
          activeIdxRef={activeIdxRef}
          focusDistRef={focusDistRef}
          fontScale={settings.fontScale}
          motionScale={motionScale}
        />
      ))}

      {/* Only run full multi-pass bloom when visualEffectsEnabled is on; otherwise 1-pass direct render */}
      {settings.visualEffectsEnabled && <NeuralPostFX />}
      <SceneInvalidator depsKey={invalidatorKey} shouldAnimate={shouldAnimate} />
    </>
  );
});

// ---------------------------------------------------------------------------
// Minimal Pitch-Black Fallback Stage (If WebGL Context Unavailable)
// ---------------------------------------------------------------------------

function NeuralFallbackStage({
  nodes,
  positionMs,
}: {
  nodes: NeuralWordNodeDef[];
  positionMs: number;
}) {
  const latestIdx = getLatestSpawnedIndex(nodes, positionMs);
  const current = latestIdx >= 0 ? nodes[latestIdx] : null;
  const prev = latestIdx > 0 ? nodes[latestIdx - 1] : null;

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center bg-[#0A0A0B] px-6 text-center">
      <div className="mb-6 rounded-full border border-[#C9A96A]/30 bg-[#C9A96A]/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#C9A96A]">
        2D Fallback Active · 3D WebGL Context Recovering
      </div>
      {prev && (
        <span className="mb-3 text-xl font-normal tracking-wide text-[#F2EDE4]/40">
          {prev.text}
        </span>
      )}
      {current ? (
        <span
          className="text-[2.5rem] font-medium tracking-tight text-[#F2EDE4] sm:text-[4.125rem]"
          style={{
            textShadow:
              "0 0 28px rgba(201, 169, 106, 0.55), 0 0 60px rgba(201, 169, 106, 0.25)",
          }}
        >
          {current.text}
        </span>
      ) : (
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#C9A96A]/60" />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Exported Component
// ---------------------------------------------------------------------------

export default function NeuralConstellationMode({
  playback,
  positionMs,
  playbackClockRef,
  lyrics,
  settings,
  effectiveOffsetMs,
  isVisible = true,
  reducedMotion = false,
}: NeuralConstellationModeProps) {
  const resolvedOffsetMs = effectiveOffsetMs ?? settings.lyricOffsetMs ?? 0;
  const [webglReady] = useState<boolean>(() => detectWebGLSupport());
  const [contextEpoch, setContextEpoch] = useState<number>(0);
  const [contextLost, setContextLost] = useState<boolean>(false);
  const glCleanupRef = useRef<(() => void) | null>(null);
  const cameraAngle: NeuralCameraAngle = settings.cameraAngle ?? "closeup";
  const effectiveReducedMotion = reducedMotion || settings.reducedMotion;
  // Pause 3D render loop when window hidden, reduced-motion, or playback paused (near-zero idle compute)
  const shouldAnimate = isVisible && !effectiveReducedMotion && playback.isPlaying && !contextLost;

  useEffect(() => {
    return () => {
      glCleanupRef.current?.();
      glCleanupRef.current = null;
    };
  }, []);

  const trackSeed = `${playback.title.trim().toLowerCase()}::${playback.artist.trim().toLowerCase()}`;
  const nodes = useMemo(
    () => buildNeuralGraph(lyrics, trackSeed),
    [lyrics, trackSeed]
  );

  const fallbackPosMsRef = useRef<number>(positionMs);
  fallbackPosMsRef.current = positionMs;

  const initialPosMs = playbackClockRef
    ? Math.max(0, samplePlaybackClockMs(playbackClockRef.current) + resolvedOffsetMs)
    : positionMs;
  const posMsRef = useRef<number>(initialPosMs);
  const latestIdxRef = useRef<number>(getLatestSpawnedIndex(nodes, initialPosMs));
  const activeIdxRef = useRef<number>(latestIdxRef.current);

  const initialSig = computeWindowSignature(nodes, initialPosMs, latestIdxRef.current);
  const [windowSignature, setWindowSignature] = useState<string>(initialSig);
  const sliceSigRef = useRef<string>(initialSig);

  // Sync immediately when tracks change, paused seeks happen, or per-track/latency offset adjusts
  useEffect(() => {
    const syncMs = playbackClockRef
      ? Math.max(0, samplePlaybackClockMs(playbackClockRef.current) + resolvedOffsetMs)
      : positionMs;
    posMsRef.current = syncMs;
    const latest = getLatestSpawnedIndex(nodes, syncMs);
    latestIdxRef.current = latest;

    let active = -1;
    if (latest >= 0 && nodes[latest]) {
      const n = nodes[latest];
      const nxt = nodes[latest + 1];
      const cutoff = Math.min(nxt ? nxt.timeMs : Number.MAX_SAFE_INTEGER, n.endMs + 600);
      if (syncMs < cutoff) active = latest;
    }
    activeIdxRef.current = active;

    const nextSig = computeWindowSignature(nodes, syncMs, latest);
    sliceSigRef.current = nextSig;
    setWindowSignature(nextSig);
  }, [nodes, playbackClockRef, resolvedOffsetMs, shouldAnimate ? 0 : positionMs]);

  const visibleSlice = useMemo(() => {
    if (windowSignature === "empty") return [];
    const [firstStr, lastStr] = windowSignature.split(":");
    const first = Number(firstStr);
    const last = Number(lastStr);
    if (Number.isNaN(first) || Number.isNaN(last) || first > last) return [];
    return nodes.slice(first, last + 1);
  }, [nodes, windowSignature]);

  if (!webglReady) {
    return <NeuralFallbackStage nodes={nodes} positionMs={positionMs} />;
  }

  return (
    <WebGLErrorBoundary fallback={<NeuralFallbackStage nodes={nodes} positionMs={positionMs} />}>
      <div
        className="relative h-full w-full overflow-hidden bg-black"
        aria-label="Neural Constellation 3D lyrics visualizer"
      >
        <Canvas
          key={contextEpoch}
          dpr={[1, 1.5]}
          frameloop={shouldAnimate ? "always" : "demand"}
          camera={{ position: [0, 0.15, 5.4], fov: 38, near: 0.1, far: 160 }}
          gl={{
            antialias: true,
            alpha: false,
            powerPreference: "high-performance",
          }}
          onCreated={({ gl }) => {
            glCleanupRef.current?.();
            const canvas = gl.domElement;
            const onContextLost = (e: Event) => {
              e.preventDefault();
              setContextLost(true);
            };
            const onContextRestored = () => {
              setContextLost(false);
              setContextEpoch((prev) => prev + 1);
            };
            canvas.addEventListener("webglcontextlost", onContextLost, false);
            canvas.addEventListener("webglcontextrestored", onContextRestored, false);
            glCleanupRef.current = () => {
              canvas.removeEventListener("webglcontextlost", onContextLost, false);
              canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
            };
          }}
        >
          <NeuralSceneContent
            nodes={nodes}
            visibleSlice={visibleSlice}
            playbackClockRef={playbackClockRef}
            fallbackPosMsRef={fallbackPosMsRef}
            posMsRef={posMsRef}
            latestIdxRef={latestIdxRef}
            activeIdxRef={activeIdxRef}
            sliceSigRef={sliceSigRef}
            onSliceSigChange={setWindowSignature}
            settings={settings}
            effectiveOffsetMs={resolvedOffsetMs}
            reducedMotion={effectiveReducedMotion}
            shouldAnimate={shouldAnimate}
            cameraAngle={cameraAngle}
            pausedKey={shouldAnimate ? "live" : `${Math.round(positionMs)}`}
          />
        </Canvas>
        {contextLost && (
          <div className="absolute inset-0 z-10">
            <NeuralFallbackStage nodes={nodes} positionMs={positionMs} />
          </div>
        )}
      </div>
    </WebGLErrorBoundary>
  );
}
