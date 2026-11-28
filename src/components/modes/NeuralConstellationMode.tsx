/**
 * NEURAL CONSTELLATION — Mode 2
 *
 * A pitch-black (#000000) 3D universe where every lyric word spawns dynamically
 * in 3D space at the exact moment it is sung, forming a growing, glowing
 * neural constellation of lavender-white typography, curved purple-white energy
 * connections, luminous synaptic beads, particle bursts, optical DoF, and
 * restrained cinematic bloom.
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
} from "../../lib/lyricSync";
import type {
  AppSettings,
  ColorPalette,
  LyricsResult,
  PlaybackState,
} from "../../types/verse";

export interface NeuralConstellationModeProps {
  playback: PlaybackState;
  positionMs: number;
  lyrics: LyricsResult | null;
  palette: ColorPalette;
  settings: AppSettings;
  isVisible?: boolean;
  reducedMotion?: boolean;
}

// ---------------------------------------------------------------------------
// Constants & Tuning
// ---------------------------------------------------------------------------

const RETENTION_MS = 16500; // how long past words stay suspended before fully fading
const FADE_SPAN_MS = 4500; // smooth fade-out tail duration
const MAX_VISIBLE_WORDS = 22; // keep universe clean & uncluttered
const MAX_CONNECTIONS = 76; // capacity of batched curved energy filaments
const CONN_SEGMENTS = 22; // segments per Bezier filament
const MAX_SYNAPTIC_BEADS = 260; // luminous nodes along connections
const MAX_BURST_PARTICLES = 680; // spawn burst pool
const AMBIENT_DUST_COUNT = 340; // deep-space floating particles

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

  const rng = createRng(hashString(trackSeed || "verse-neural"));
  const phaseA = rng() * Math.PI * 2;
  const phaseB = rng() * Math.PI * 2;

  const nodes: NeuralWordNodeDef[] = [];
  const tempDiff = new THREE.Vector3();
  const tempUp = new THREE.Vector3(0, 1, 0);
  const tempSide = new THREE.Vector3();

  for (let i = 0; i < rawWords.length; i++) {
    const rw = rawWords[i];
    const t = i * 0.36;

    // Gentle meandering 3D spine advancing along -Z so camera moves through an evolving network
    const spineX = Math.sin(t * 0.55 + phaseA) * 3.1 + Math.cos(t * 0.23 + phaseB) * 1.3;
    const spineY = Math.cos(t * 0.43 + phaseB) * 1.7 + Math.sin(t * 0.19) * 0.7;
    const spineZ = -i * 1.35;

    // Organic random 3D scatter around spine
    const radialAngle = rng() * Math.PI * 2;
    const radialDist = 1.15 + rng() * 3.25;
    let px = spineX + Math.cos(radialAngle) * radialDist * 1.25;
    let py = spineY + Math.sin(radialAngle) * radialDist * 0.75 + (rng() - 0.5) * 1.1;
    let pz = spineZ + (rng() * 2 - 1) * 2.35;

    // Prevent collisions / unreadably stacked words among recent neighbors
    const lookbackStart = Math.max(0, i - 10);
    for (let attempt = 0; attempt < 12; attempt++) {
      let tooClose = false;
      for (let j = lookbackStart; j < i; j++) {
        const prev = nodes[j].basePos;
        const dx = px - prev.x;
        const dy = py - prev.y;
        const dz = pz - prev.z;
        const dist3D = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const distXY = Math.sqrt(dx * dx + dy * dy);
        if (dist3D < 2.65 || (Math.abs(dz) < 2.4 && distXY < 2.1)) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) break;
      const nudgeAngle = radialAngle + attempt * 2.39996; // golden angle spiral
      px += Math.cos(nudgeAngle) * 1.15;
      py += Math.sin(nudgeAngle) * 0.85;
      pz += (attempt % 2 === 0 ? -1 : 1) * 0.55;
    }

    const basePos = new THREE.Vector3(px, py, pz);

    // Build synaptic connections to selected existing words
    const connections: NeuralConnectionDef[] = [];
    const connectedSet = new Set<number>();

    const addConnection = (fromIdx: number, isPrimary: boolean) => {
      if (fromIdx < 0 || fromIdx >= i || connectedSet.has(fromIdx)) return;
      connectedSet.add(fromIdx);
      const fromPos = nodes[fromIdx].basePos;
      tempDiff.subVectors(basePos, fromPos);
      const len = Math.max(0.5, tempDiff.length());
      tempDiff.normalize();

      // Perpendicular arc vector for organic curved filament
      tempSide.crossVectors(tempDiff, tempUp);
      if (tempSide.lengthSq() < 0.01) {
        tempSide.set(1, 0, 0);
      } else {
        tempSide.normalize();
      }
      const upPerp = new THREE.Vector3().crossVectors(tempSide, tempDiff).normalize();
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

    // Primary link to previous word (unless separated by huge instrumental pause)
    if (i > 0 && rw.timeMs - rawWords[i - 1].endMs < 13500) {
      addConnection(i - 1, true);
    }

    // 1 to 2 organic cross-connections to earlier suspended words
    const desiredExtra = rw.weight > 0.68 ? 2 : rng() > 0.35 ? 2 : 1;
    const candidates: { idx: number; dist: number }[] = [];
    for (let j = Math.max(0, i - 11); j < i - 1; j++) {
      if (rw.timeMs - rawWords[j].endMs > RETENTION_MS * 0.78) continue;
      const d = basePos.distanceTo(nodes[j].basePos);
      if (d < 12.5) {
        candidates.push({ idx: j, dist: d });
      }
    }
    // Mix distance preference with randomness so network topology feels unpredictable
    candidates.sort((a, b) => a.dist - b.dist);
    for (let k = 0; k < desiredExtra && candidates.length > 0; k++) {
      const pickPool = Math.min(candidates.length, 4);
      const chosenSlot = Math.floor(rng() * pickPool);
      const chosen = candidates.splice(chosenSlot, 1)[0];
      if (chosen) {
        addConnection(chosen.idx, false);
      }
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

  // Birth fade in
  const birthFade = Math.min(1, ageSinceStart / 170);

  // Age fade out after word finishes
  const ageSinceEnd = Math.max(0, positionMs - node.endMs);
  const fadeStart = RETENTION_MS - FADE_SPAN_MS;
  let timeFade = 1;
  if (ageSinceEnd > fadeStart) {
    timeFade = Math.max(0, 1 - (ageSinceEnd - fadeStart) / FADE_SPAN_MS);
  }

  // Smooth rank fade near edge of MAX_VISIBLE_WORDS so nodes never pop off abruptly
  let rankFade = 1;
  if (rankFromLatest >= MAX_VISIBLE_WORDS - 4) {
    rankFade = Math.max(0, (MAX_VISIBLE_WORDS - rankFromLatest) / 4);
  }

  return birthFade * timeFade * rankFade;
}

// ---------------------------------------------------------------------------
// High-DPI Word Texture Cache (Fringe-Free Alpha Coverage Mask)
// ---------------------------------------------------------------------------

interface WordTexEntry {
  texture: THREE.CanvasTexture;
  aspect: number;
  worldHeight: number;
  lastUsed: number;
}

const WORD_TEX_MAX_CACHE = 96;

function createWordTextureCache(maxAnisotropy: number) {
  const cache = new Map<string, WordTexEntry>();
  let stamp = 0;

  const get = (text: string): WordTexEntry => {
    const existing = cache.get(text);
    if (existing) {
      existing.lastUsed = ++stamp;
      return existing;
    }

    // Evict oldest if full
    if (cache.size >= WORD_TEX_MAX_CACHE) {
      let oldestKey: string | null = null;
      let oldestStamp = Infinity;
      for (const [k, v] of cache.entries()) {
        if (v.lastUsed < oldestStamp) {
          oldestStamp = v.lastUsed;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        const evicted = cache.get(oldestKey);
        evicted?.texture.dispose();
        cache.delete(oldestKey);
      }
    }

    const fontPx = 112;
    const fontFamily =
      '"Inter", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
    const fontSpec = `500 ${fontPx}px ${fontFamily}`;

    const measureCanvas = document.createElement("canvas");
    const mCtx = measureCanvas.getContext("2d");
    let textW = text.length * fontPx * 0.6;
    if (mCtx) {
      mCtx.font = fontSpec;
      textW = mCtx.measureText(text).width;
    }

    const padX = 76;
    const padY = 64;
    const width = Math.min(2048, Math.max(256, Math.ceil(textW + padX * 2)));
    const height = Math.ceil(fontPx * 1.35 + padY * 2);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, width, height);
      ctx.font = fontSpec;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // Shrink oversized compound words cleanly to never clip padding
      const maxDrawW = width - padX * 1.4;
      if (textW > maxDrawW && maxDrawW > 0) {
        const scaledPx = Math.max(40, Math.floor((fontPx * maxDrawW) / textW));
        ctx.font = `500 ${scaledPx}px ${fontFamily}`;
      }

      // Draw crisp white mask; RGB is colored in linear space inside GLSL fragment shader
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, width / 2, height / 2);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = Math.min(4, maxAnisotropy);
    texture.needsUpdate = true;

    const entry: WordTexEntry = {
      texture,
      aspect: width / height,
      worldHeight: 0.92,
      lastUsed: ++stamp,
    };
    cache.set(text, entry);
    return entry;
  };

  const disposeAll = () => {
    for (const entry of cache.values()) {
      entry.texture.dispose();
    }
    cache.clear();
  };

  return { get, disposeAll };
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

  float sampleBokehMask(vec2 uv, float radiusPx) {
    if (radiusPx < 0.35) {
      return texture2D(uMap, uv).a;
    }
    vec2 r = uTexelSize * radiusPx;
    float sum = texture2D(uMap, uv).a * 0.20;
    sum += texture2D(uMap, uv + vec2( r.x,  0.0)).a * 0.10;
    sum += texture2D(uMap, uv + vec2(-r.x,  0.0)).a * 0.10;
    sum += texture2D(uMap, uv + vec2( 0.0,  r.y)).a * 0.10;
    sum += texture2D(uMap, uv + vec2( 0.0, -r.y)).a * 0.10;
    sum += texture2D(uMap, uv + vec2( r.x * 0.72,  r.y * 0.72)).a * 0.10;
    sum += texture2D(uMap, uv + vec2(-r.x * 0.72,  r.y * 0.72)).a * 0.10;
    sum += texture2D(uMap, uv + vec2( r.x * 0.72, -r.y * 0.72)).a * 0.10;
    sum += texture2D(uMap, uv + vec2(-r.x * 0.72, -r.y * 0.72)).a * 0.10;
    return sum;
  }

  void main() {
    // Optical Depth-of-Field Circle-of-Confusion relative to active camera focus distance
    float depthDelta = abs(vViewDist - uFocusDist);
    float coc = clamp((depthDelta - 3.0) * 0.16, 0.0, 1.0);
    // Active word stays razor sharp once settled
    coc = mix(coc, 0.0, uActiveMix * 0.94);
    float totalBlur = max(coc * 12.0, uBirthBlur * 8.0);

    float coreMask = sampleBokehMask(vUv, totalBlur);
    // Soft outer lavender halo around each glyph
    float haloMask = sampleBokehMask(vUv, max(4.5, totalBlur + 6.5));

    if (coreMask < 0.004 && haloMask < 0.008) discard;

    // Color palette: soft lavender-white for suspended words, HDR pure white + purple aura for currently sung word
    vec3 suspendedCore = vec3(0.84, 0.78, 1.0);
    vec3 activeCore = vec3(1.55, 1.48, 1.85);
    vec3 coreColor = mix(suspendedCore, activeCore, uActiveMix);

    vec3 haloColor = mix(vec3(0.48, 0.24, 0.92), vec3(0.76, 0.52, 1.35), uActiveMix);

    float haloStrength = mix(0.24, 0.52, uActiveMix);
    float depthDim = 1.0 - coc * 0.26;

    vec3 finalRgb = coreColor * coreMask + haloColor * haloMask * haloStrength;
    float finalAlpha = clamp(coreMask + haloMask * haloStrength * 0.7, 0.0, 1.0) * uOpacity * depthDim;

    gl_FragColor = vec4(finalRgb, finalAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Word Node Mesh Component (Each Spawned Lyric Word in 3D)
// ---------------------------------------------------------------------------

const NeuralWordMesh = memo(function NeuralWordMesh({
  node,
  texEntry,
  sharedPlaneGeom,
  posMsRef,
  activeIdxRef,
  focusDistRef,
  fontScale,
  motionScale,
}: {
  node: NeuralWordNodeDef;
  texEntry: WordTexEntry;
  sharedPlaneGeom: THREE.PlaneGeometry;
  posMsRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  focusDistRef: React.MutableRefObject<number>;
  fontScale: number;
  motionScale: number;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const activeMixRef = useRef(0);
  const tempPos = useMemo(() => new THREE.Vector3(), []);

  const uniforms = useMemo(
    () => ({
      uMap: { value: texEntry.texture },
      uTexelSize: {
        value: new THREE.Vector2(
          1 / (texEntry.texture.image?.width || 512),
          1 / (texEntry.texture.image?.height || 256)
        ),
      },
      uOpacity: { value: 0 },
      uActiveMix: { value: 0 },
      uBirthBlur: { value: 1 },
      uFocusDist: { value: 10 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [texEntry.texture]
  );

  useFrame((state, dt) => {
    const group = groupRef.current;
    if (!group) return;

    const nowMs = posMsRef.current;
    const elapsedS = state.clock.elapsedTime;
    const safeDt = Math.min(dt, 0.05);

    // Position with subtle weightless 3D drift
    computeDriftedPos(node, elapsedS, motionScale, tempPos);
    group.position.copy(tempPos);

    // Face camera gently while keeping organic 3D attitude & perspective
    group.quaternion.copy(state.camera.quaternion);
    if (motionScale > 0.001) {
      group.rotateX(node.tilt.x + Math.sin(elapsedS * 0.5 + node.driftPhase) * 0.03 * motionScale);
      group.rotateY(node.tilt.y + Math.cos(elapsedS * 0.4 + node.driftPhase) * 0.04 * motionScale);
      group.rotateZ(node.tilt.z);
    }

    const isActive = activeIdxRef.current === node.index;
    const targetActive = isActive ? 1 : 0;
    const lerpRate = isActive ? 14 : 5;
    activeMixRef.current = THREE.MathUtils.damp(
      activeMixRef.current,
      targetActive,
      lerpRate,
      safeDt
    );

    const ageMs = Math.max(0, nowMs - node.timeMs);
    const birthT = Math.min(1, ageMs / 340);
    // Back-ease overshoot on word birth
    const c1 = 1.45;
    const c3 = c1 + 1;
    const birthEase =
      birthT >= 1
        ? 1
        : 1 + c3 * Math.pow(birthT - 1, 3) + c1 * Math.pow(birthT - 1, 2);
    const birthScale = motionScale > 0.001 ? THREE.MathUtils.lerp(0.45, 1, birthEase) : 1;

    const latestIdx = Math.max(node.index, activeIdxRef.current);
    const rank = Math.max(0, latestIdx - node.index);
    const retentionAlpha = computeNodeRetentionAlpha(node, nowMs, rank);
    const baseOpacity = THREE.MathUtils.lerp(0.64, 1.0, activeMixRef.current);

    const weightBoost = 0.88 + node.weight * 0.28;
    const activeBoost = THREE.MathUtils.lerp(0.92, 1.24, activeMixRef.current);
    const h = texEntry.worldHeight * fontScale * weightBoost * activeBoost * birthScale;
    const w = h * texEntry.aspect;
    group.scale.set(w, h, 1);

    uniforms.uOpacity.value = retentionAlpha * baseOpacity;
    uniforms.uActiveMix.value = activeMixRef.current;
    uniforms.uBirthBlur.value = motionScale > 0.001 ? Math.pow(1 - birthT, 2) : 0;
    uniforms.uFocusDist.value = focusDistRef.current;
  });

  return (
    <group ref={groupRef}>
      <mesh geometry={sharedPlaneGeom} dispose={null} renderOrder={4}>
        <shaderMaterial
          uniforms={uniforms}
          vertexShader={WORD_VERTEX_SHADER}
          fragmentShader={WORD_FRAGMENT_SHADER}
          transparent
          depthWrite={false}
          blending={THREE.NormalBlending}
        />
      </mesh>
    </group>
  );
});

// ---------------------------------------------------------------------------
// Curved Glowing Purple-White Neural Connections + Traveling Action Potentials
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
    // Filament cross-section Gaussian glow (anti-aliased razor-thin core + soft purple aura)
    float distFromCenter = abs(vUv.y - 0.5) * 2.0;
    float core = exp(-distFromCenter * distFromCenter * 6.5);
    float halo = exp(-distFromCenter * distFromCenter * 1.9);

    // Draw-growth frontier as filament shoots from existing word to new word
    float growMask = 1.0 - smoothstep(max(0.0, vProgress - 0.06), vProgress + 0.01, vUv.x);
    float headFlare = exp(-pow((vUv.x - vProgress) * 14.0, 2.0)) * step(vProgress, 0.995);

    // Subtle traveling synaptic impulse along the axon
    float pulseWave = pow(max(0.0, sin((vUv.x * 2.4 - uTime * 1.25 + vPulsePhase) * 3.14159)), 6.0);

    // Soft end tapering near anchor nodes
    float endTaper = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);

    // Depth softening when outside camera focal band
    float depthDelta = abs(vViewDist - uFocusDist);
    float coc = clamp((depthDelta - 3.5) * 0.08, 0.0, 0.55);

    vec3 outerPurple = vec3(0.46, 0.18, 0.95);
    vec3 innerLavender = vec3(0.86, 0.76, 1.25);
    vec3 hotWhite = vec3(1.55, 1.42, 1.85);

    vec3 col = mix(outerPurple * halo, innerLavender, core * 0.85);
    col += hotWhite * (pulseWave * 0.55 + headFlare * 1.25) * core;

    float baseVisibility = mix(0.48, 0.82, vIsPrimary);
    float alpha = (core * 0.78 + halo * 0.28 + headFlare * 0.65)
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

// Luminous nodes along connections & word anchors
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
    gl_PointSize = clamp(aSize * (280.0 / max(1.5, vViewDist)), 1.5, 42.0);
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
  activeIdxRef,
  focusDistRef,
  motionScale,
}: {
  nodes: NeuralWordNodeDef[];
  visibleSlice: NeuralWordNodeDef[];
  posMsRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  focusDistRef: React.MutableRefObject<number>;
  motionScale: number;
}) {
  // 1. Batched curved ribbon geometry for thin glowing energy connections
  const { ribbonGeo, ribbonAttrs, ribbonUniforms } = useMemo(() => {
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

    const uniforms = {
      uTime: { value: 0 },
      uFocusDist: { value: 10 },
    };

    return {
      ribbonGeo: geo,
      ribbonAttrs: {
        posAttr,
        progAttr,
        alphaAttr,
        pulseAttr,
        primaryAttr,
      },
      ribbonUniforms: uniforms,
    };
  }, []);

  // 2. Pooled luminous points for word anchor nodes + small luminous beads along connections
  const { beadGeo, beadAttrs, beadUniforms } = useMemo(() => {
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

    const uniforms = {
      uFocusDist: { value: 10 },
    };

    return {
      beadGeo: geo,
      beadAttrs: { posAttr, sizeAttr, alphaAttr, hotAttr },
      beadUniforms: uniforms,
    };
  }, []);

  useEffect(() => {
    return () => {
      ribbonGeo.dispose();
      beadGeo.dispose();
    };
  }, [ribbonGeo, beadGeo]);

  // Pre-allocated scratch math vectors so useFrame allocates ZERO objects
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
    const latestIdx =
      visibleSlice.length > 0
        ? visibleSlice[visibleSlice.length - 1].index
        : -1;
    const activeIdx = activeIdxRef.current;

    const minVisibleIdx =
      visibleSlice.length > 0 ? visibleSlice[0].index : Number.MAX_SAFE_INTEGER;

    ribbonUniforms.uTime.value = motionScale > 0.001 ? elapsedS : 0;
    ribbonUniforms.uFocusDist.value = focusDistRef.current;
    beadUniforms.uFocusDist.value = focusDistRef.current;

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

    // First place small luminous neuron core anchors tucked subtly behind each visible word
    for (let vi = 0; vi < visibleSlice.length; vi++) {
      const node = visibleSlice[vi];
      const rank = Math.max(0, latestIdx - node.index);
      const retAlpha = computeNodeRetentionAlpha(node, nowMs, rank);
      if (retAlpha <= 0.01) continue;

      if (beadCount < MAX_SYNAPTIC_BEADS) {
        computeDriftedPos(node, elapsedS, motionScale, pt);
        // Offset anchor node delicately behind word plane so text stays legible
        viewDir.subVectors(pt, state.camera.position).normalize();
        const bi = beadCount * 3;
        beadPosArr[bi] = pt.x + viewDir.x * 0.14;
        beadPosArr[bi + 1] = pt.y - 0.02 + viewDir.y * 0.14;
        beadPosArr[bi + 2] = pt.z + viewDir.z * 0.14;

        const isActive = node.index === activeIdx;
        beadSizeArr[beadCount] = isActive ? 0.56 : 0.28;
        beadAlphaArr[beadCount] = retAlpha * (isActive ? 0.65 : 0.38);
        beadHotArr[beadCount] = isActive ? 1.0 : 0.4;
        beadCount++;
      }

      // Build each connection originating from an already-visible word to this word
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

        // Quadratic Bezier control point with subtle breathing sway
        ctrl.addVectors(posA, posB).multiplyScalar(0.5).add(conn.controlOffset);
        if (motionScale > 0.001) {
          ctrl.y += Math.sin(elapsedS * 0.8 + conn.pulsePhase) * 0.08 * motionScale;
        }

        // Filament shoots smoothly from parent word to newly spawned word on birth
        const ageMs = Math.max(0, nowMs - node.timeMs);
        const rawDraw = Math.min(1, ageMs / 380);
        const drawProgress = 1 - Math.pow(1 - rawDraw, 3);
        const firingBoost = Math.max(0, 1 - ageMs / 1000);

        const halfWidth = (conn.isPrimary ? 0.022 : 0.016) * (1 + firingBoost * 0.45);
        const vertsPerConn = (CONN_SEGMENTS + 1) * 2;
        const baseV = connCount * vertsPerConn;

        for (let s = 0; s <= CONN_SEGMENTS; s++) {
          const t = s / CONN_SEGMENTS;
          const invT = 1 - t;
          // Evaluate quadratic Bezier P(t)
          pt.set(
            invT * invT * posA.x + 2 * invT * t * ctrl.x + t * t * posB.x,
            invT * invT * posA.y + 2 * invT * t * ctrl.y + t * t * posB.y,
            invT * invT * posA.z + 2 * invT * t * ctrl.z + t * t * posB.z
          );

          // Evaluate tangent dP/dt
          const tNext = Math.min(1, t + 0.02);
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

        // Add 2–3 small luminous synaptic nodes along this connection
        const nodeTStops = conn.isPrimary ? [0.24, 0.52, 0.80] : [0.35, 0.72];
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

        // Fast synaptic firing bead racing toward newly spawned word
        if (firingBoost > 0.02 && beadCount < MAX_SYNAPTIC_BEADS) {
          const tf = Math.min(drawProgress, 0.08 + (1 - firingBoost) * 0.92);
          const invF = 1 - tf;
          const bi = beadCount * 3;
          beadPosArr[bi] = invF * invF * posA.x + 2 * invF * tf * ctrl.x + tf * tf * posB.x;
          beadPosArr[bi + 1] = invF * invF * posA.y + 2 * invF * tf * ctrl.y + tf * tf * posB.y;
          beadPosArr[bi + 2] = invF * invF * posA.z + 2 * invF * tf * ctrl.z + tf * tf * posB.z;

          beadSizeArr[beadCount] = 0.30 * (0.5 + firingBoost * 0.5);
          beadAlphaArr[beadCount] = connAlpha * firingBoost;
          beadHotArr[beadCount] = 1.0;
          beadCount++;
        }

        connCount++;
      }
    }

    ribbonGeo.setDrawRange(0, connCount * CONN_SEGMENTS * 6);
    ribbonAttrs.posAttr.needsUpdate = true;
    ribbonAttrs.progAttr.needsUpdate = true;
    ribbonAttrs.alphaAttr.needsUpdate = true;
    ribbonAttrs.pulseAttr.needsUpdate = true;
    ribbonAttrs.primaryAttr.needsUpdate = true;

    beadGeo.setDrawRange(0, beadCount);
    beadAttrs.posAttr.needsUpdate = true;
    beadAttrs.sizeAttr.needsUpdate = true;
    beadAttrs.alphaAttr.needsUpdate = true;
    beadAttrs.hotAttr.needsUpdate = true;
  });

  return (
    <group>
      <mesh geometry={ribbonGeo} frustumCulled={false} renderOrder={1}>
        <shaderMaterial
          uniforms={ribbonUniforms}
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
          uniforms={beadUniforms}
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
// Glowing Word-Spawn Particle Burst Pool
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
  latestIdx,
  particleIntensity,
  motionScale,
  focusDistRef,
}: {
  nodes: NeuralWordNodeDef[];
  latestIdx: number;
  particleIntensity: number;
  motionScale: number;
  focusDistRef: React.MutableRefObject<number>;
}) {
  const prevLatestRef = useRef<number>(-1);
  const cursorRef = useRef<number>(0);

  const { slots, geo, attrs, uniforms } = useMemo(() => {
    const slotList: BurstSlot[] = Array.from({ length: MAX_BURST_PARTICLES }, () => ({
      active: false,
      age: 0,
      life: 1,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      size: 0.15,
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
      uniforms: { uFocusDist: { value: 10 } },
    };
  }, []);

  useEffect(() => () => geo.dispose(), [geo]);

  // Reset on new track nodes
  useEffect(() => {
    prevLatestRef.current = -1;
    for (let i = 0; i < slots.length; i++) slots[i].active = false;
  }, [nodes, slots]);

  // Emit glowing particle bursts as new words spawn sequentially
  useEffect(() => {
    const prev = prevLatestRef.current;
    prevLatestRef.current = latestIdx;
    if (latestIdx < 0 || particleIntensity <= 0.02) return;
    // Ignore large manual seeks or initial track jump
    if (prev < 0 || latestIdx <= prev || latestIdx - prev > 4) return;

    const perWord = Math.round(14 + particleIntensity * 14);
    for (let wi = prev + 1; wi <= latestIdx; wi++) {
      const node = nodes[wi];
      if (!node) continue;
      for (let p = 0; p < perWord; p++) {
        const slot = slots[cursorRef.current];
        cursorRef.current = (cursorRef.current + 1) % MAX_BURST_PARTICLES;

        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const speed = (0.75 + Math.random() * 1.95) * (0.65 + node.weight * 0.55);

        slot.active = true;
        slot.age = 0;
        slot.life = 0.75 + Math.random() * 0.55;
        slot.pos.set(
          node.basePos.x + (Math.random() - 0.5) * 0.35,
          node.basePos.y + (Math.random() - 0.5) * 0.2,
          node.basePos.z + (Math.random() - 0.5) * 0.2
        );
        slot.vel.set(
          Math.sin(phi) * Math.cos(theta) * speed * 1.25,
          Math.sin(phi) * Math.sin(theta) * speed * 0.85,
          Math.cos(phi) * speed
        );
        slot.size = 0.11 + Math.random() * 0.16;
        slot.hot = Math.random() > 0.4 ? 1.0 : 0.45;
      }
    }
  }, [latestIdx, nodes, particleIntensity, slots]);

  useFrame((_, dt) => {
    uniforms.uFocusDist.value = focusDistRef.current;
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

    geo.setDrawRange(0, drawCount);
    attrs.posAttr.needsUpdate = true;
    attrs.sizeAttr.needsUpdate = true;
    attrs.alphaAttr.needsUpdate = true;
    attrs.hotAttr.needsUpdate = true;
  });

  return (
    <points geometry={geo} frustumCulled={false} renderOrder={3}>
      <shaderMaterial
        uniforms={uniforms}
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
    vec3 boxSize = vec3(34.0, 22.0, 34.0);
    vec3 drift = vec3(
      sin(uTime * 0.14 + aPhase) * 0.6,
      cos(uTime * 0.11 + aPhase * 1.3) * 0.5,
      sin(uTime * 0.09 + aPhase * 0.7) * 0.6
    ) * uMotionScale;

    // Wrap particles toroidally around camera target so infinite universe never runs empty
    vec3 worldPos = mod(position + drift - uCamCenter + boxSize * 0.5, boxSize) - boxSize * 0.5 + uCamCenter;
    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    vViewDist = -mvPos.z;

    float edgeFade = smoothstep(17.0, 9.0, length(worldPos - uCamCenter));
    float twinkle = 0.55 + 0.45 * sin(uTime * 1.4 + aPhase * 3.1);
    vAlpha = edgeFade * twinkle;
    vViolet = aViolet;

    gl_PointSize = clamp(aSize * (220.0 / max(2.0, vViewDist)), 1.0, 14.0);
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

    float alpha = falloff * vAlpha * uIntensity * 0.42;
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

    float n = noise(vUv * 2.6 + vec2(uTime * 0.03, -uTime * 0.02)) * 0.65
            + noise(vUv * 5.2 - vec2(uTime * 0.04, uTime * 0.02)) * 0.35;

    float radial = pow(1.0 - r, 2.4);
    float mask = radial * (0.55 + 0.55 * n);

    vec3 deepPurple = vec3(0.24, 0.07, 0.48);
    vec3 softViolet = vec3(0.45, 0.20, 0.78);
    vec3 col = mix(deepPurple, softViolet, n) * (1.0 + uPulse * 0.45);

    float alpha = mask * uOpacity;
    gl_FragColor = vec4(col * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function PitchBlackAtmosphere({
  camTargetRef,
  focusDistRef,
  latestIdx,
  particleIntensity,
  effectsEnabled,
  motionScale,
}: {
  camTargetRef: React.MutableRefObject<THREE.Vector3>;
  focusDistRef: React.MutableRefObject<number>;
  latestIdx: number;
  particleIntensity: number;
  effectsEnabled: boolean;
  motionScale: number;
}) {
  const nebulaGroupRef = useRef<THREE.Group>(null);
  const pulseRef = useRef(0);
  const prevIdxRef = useRef(latestIdx);

  useEffect(() => {
    if (latestIdx !== prevIdxRef.current && latestIdx >= 0) {
      prevIdxRef.current = latestIdx;
      pulseRef.current = 1.0;
    }
  }, [latestIdx]);

  const { dustGeo, dustUniforms, nebulaGeo, nebulaMats } = useMemo(() => {
    const rng = createRng(48271);
    const positions = new Float32Array(AMBIENT_DUST_COUNT * 3);
    const sizes = new Float32Array(AMBIENT_DUST_COUNT);
    const phases = new Float32Array(AMBIENT_DUST_COUNT);
    const violets = new Float32Array(AMBIENT_DUST_COUNT);

    for (let i = 0; i < AMBIENT_DUST_COUNT; i++) {
      positions[i * 3] = (rng() - 0.5) * 34;
      positions[i * 3 + 1] = (rng() - 0.5) * 22;
      positions[i * 3 + 2] = (rng() - 0.5) * 34;
      sizes[i] = 0.09 + rng() * 0.16;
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
    const nUniforms = [0.065, 0.05, 0.055].map((op) => ({
      uTime: { value: 0 },
      uPulse: { value: 0 },
      uOpacity: { value: op },
    }));

    return {
      dustGeo: dGeo,
      dustUniforms: dUniforms,
      nebulaGeo: nGeo,
      nebulaMats: nUniforms,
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
    pulseRef.current = Math.max(0, pulseRef.current - safeDt * 1.4);

    dustUniforms.uCamCenter.value.copy(camTargetRef.current);
    dustUniforms.uTime.value = motionScale > 0.001 ? state.clock.elapsedTime : 0;
    dustUniforms.uMotionScale.value = motionScale;
    dustUniforms.uIntensity.value = Math.max(0.1, particleIntensity);
    dustUniforms.uFocusDist.value = focusDistRef.current;

    if (nebulaGroupRef.current) {
      nebulaGroupRef.current.position.copy(camTargetRef.current);
      nebulaGroupRef.current.quaternion.copy(state.camera.quaternion);
    }
    const glowScale = effectsEnabled ? 1 : 0.25;
    for (let i = 0; i < nebulaMats.length; i++) {
      nebulaMats[i].uTime.value = (motionScale > 0.001 ? state.clock.elapsedTime : 0) + i * 7.3;
      nebulaMats[i].uPulse.value = pulseRef.current;
      nebulaMats[i].uOpacity.value = [0.075, 0.055, 0.06][i] * glowScale;
    }
  });

  return (
    <>
      {particleIntensity > 0.02 && (
        <points geometry={dustGeo} frustumCulled={false} renderOrder={0}>
          <shaderMaterial
            uniforms={dustUniforms}
            vertexShader={DUST_VERTEX_SHADER}
            fragmentShader={DUST_FRAGMENT_SHADER}
            transparent
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </points>
      )}

      {/* Faint distant purple atmospheric glows — minimal, subtle depth */}
      <group ref={nebulaGroupRef}>
        {[
          { pos: [-5.5, 2.4, -14] as [number, number, number], scale: 20 },
          { pos: [6.0, -2.6, -18] as [number, number, number], scale: 24 },
          { pos: [0.5, 0.6, -24] as [number, number, number], scale: 28 },
        ].map((glow, idx) => (
          <mesh
            key={idx}
            geometry={nebulaGeo}
            position={glow.pos}
            scale={[glow.scale, glow.scale, 1]}
            renderOrder={-1}
          >
            <shaderMaterial
              uniforms={nebulaMats[idx]}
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
// Cinematic 3D Camera Rig & Post-Processing Pipeline
// ---------------------------------------------------------------------------

function NeuralCameraRig({
  nodes,
  visibleSlice,
  activeIdxRef,
  camTargetRef,
  focusDistRef,
  motionScale,
}: {
  nodes: NeuralWordNodeDef[];
  visibleSlice: NeuralWordNodeDef[];
  activeIdxRef: React.MutableRefObject<number>;
  camTargetRef: React.MutableRefObject<THREE.Vector3>;
  focusDistRef: React.MutableRefObject<number>;
  motionScale: number;
}) {
  const { camera, pointer } = useThree();
  const desiredTarget = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const desiredCamPos = useMemo(() => new THREE.Vector3(0, 0.6, 10), []);
  const smoothTarget = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const activePos = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const initializedRef = useRef(false);

  // Snap smoothly if track changes
  useEffect(() => {
    initializedRef.current = false;
  }, [nodes]);

  useFrame((state, dt) => {
    const safeDt = Math.min(dt, 0.05);
    const t = state.clock.elapsedTime;
    const latestNode =
      visibleSlice.length > 0 ? visibleSlice[visibleSlice.length - 1] : null;
    const activeNode =
      activeIdxRef.current >= 0 && nodes[activeIdxRef.current]
        ? nodes[activeIdxRef.current]
        : latestNode;

    if (activeNode) {
      computeDriftedPos(activeNode, t, motionScale, activePos);

      // Blend look target mostly toward current sung word, pulled slightly toward recent constellation center
      let tailX = 0;
      let tailY = 0;
      let tailZ = 0;
      const tailCount = Math.min(4, visibleSlice.length);
      for (let i = 0; i < tailCount; i++) {
        const n = visibleSlice[visibleSlice.length - 1 - i];
        tailX += n.basePos.x;
        tailY += n.basePos.y;
        tailZ += n.basePos.z;
      }
      if (tailCount > 0) {
        desiredTarget.set(
          THREE.MathUtils.lerp(tailX / tailCount, activePos.x, 0.72),
          THREE.MathUtils.lerp(tailY / tailCount, activePos.y, 0.72),
          THREE.MathUtils.lerp(tailZ / tailCount, activePos.z, 0.76)
        );
      } else {
        desiredTarget.copy(activePos);
      }
    } else {
      desiredTarget.set(0, 0, 0);
      activePos.set(0, 0, 0);
    }

    // Immediate snap on initial mount or huge seek jump (> 24 units)
    if (!initializedRef.current || smoothTarget.distanceTo(desiredTarget) > 24) {
      smoothTarget.copy(desiredTarget);
      camera.position.set(
        desiredTarget.x + 1.4,
        desiredTarget.y + 0.55,
        desiredTarget.z + 9.4
      );
      initializedRef.current = true;
    } else {
      smoothTarget.x = THREE.MathUtils.damp(smoothTarget.x, desiredTarget.x, 2.2, safeDt);
      smoothTarget.y = THREE.MathUtils.damp(smoothTarget.y, desiredTarget.y, 2.2, safeDt);
      smoothTarget.z = THREE.MathUtils.damp(smoothTarget.z, desiredTarget.z, 2.0, safeDt);
    }

    // Subtle organic 3D orbital drift + parallax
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

    camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredCamPos.x, 2.6, safeDt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredCamPos.y, 2.6, safeDt);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamPos.z, 2.4, safeDt);
    camera.lookAt(smoothTarget);

    camTargetRef.current.copy(smoothTarget);

    // Rack optical Depth-of-Field focal distance smoothly onto active word
    const targetFocusDist = activeNode
      ? camera.position.distanceTo(activePos)
      : camera.position.distanceTo(smoothTarget);
    focusDistRef.current = THREE.MathUtils.damp(
      focusDistRef.current,
      targetFocusDist,
      5.0,
      safeDt
    );
  });

  return null;
}

function NeuralPostFX({ effectsEnabled }: { effectsEnabled: boolean }) {
  const { gl, scene, camera, size } = useThree();
  const dpr = gl.getPixelRatio();

  const { composer, bloomPass, renderTarget } = useMemo(() => {
    const rt = new THREE.WebGLRenderTarget(size.width, size.height, {
      type: THREE.HalfFloatType,
      samples: gl.capabilities.isWebGL2 ? Math.min(4, gl.capabilities.maxSamples || 0) : 0,
    });
    const comp = new EffectComposer(gl, rt);
    const renderPass = new RenderPass(scene, camera);
    // Restrained purple-lavender bloom: high threshold so only active word + firing synapses glow
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(size.width, size.height),
      effectsEnabled ? 0.44 : 0.12,
      0.62,
      0.82
    );
    const outputPass = new OutputPass();
    comp.addPass(renderPass);
    comp.addPass(bloom);
    comp.addPass(outputPass);
    return { composer: comp, bloomPass: bloom, renderTarget: rt };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, scene, camera]);

  useEffect(() => {
    bloomPass.strength = effectsEnabled ? 0.44 : 0.1;
  }, [bloomPass, effectsEnabled]);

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
  latestIdx,
  posMsRef,
  activeIdxRef,
  settings,
  reducedMotion,
  shouldAnimate,
}: {
  nodes: NeuralWordNodeDef[];
  visibleSlice: NeuralWordNodeDef[];
  latestIdx: number;
  posMsRef: React.MutableRefObject<number>;
  activeIdxRef: React.MutableRefObject<number>;
  settings: AppSettings;
  reducedMotion: boolean;
  shouldAnimate: boolean;
}) {
  const { gl } = useThree();
  const camTargetRef = useRef(new THREE.Vector3());
  const focusDistRef = useRef(9.2);
  const sharedPlaneGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

  const texCache = useMemo(
    () => createWordTextureCache(gl.capabilities.getMaxAnisotropy()),
    [gl]
  );

  useEffect(() => {
    return () => {
      sharedPlaneGeom.dispose();
      texCache.disposeAll();
    };
  }, [sharedPlaneGeom, texCache]);

  const intensityMul =
    settings.cinematicIntensity === "insane"
      ? 1.35
      : settings.cinematicIntensity === "low"
      ? 0.65
      : 1.0;
  const motionScale = reducedMotion ? 0 : intensityMul;

  const invalidatorKey = `${latestIdx}-${visibleSlice.length}-${settings.fontScale}-${settings.visualEffectsEnabled}`;

  return (
    <>
      <color attach="background" args={["#000000"]} />

      <NeuralCameraRig
        nodes={nodes}
        visibleSlice={visibleSlice}
        activeIdxRef={activeIdxRef}
        camTargetRef={camTargetRef}
        focusDistRef={focusDistRef}
        motionScale={motionScale}
      />

      <PitchBlackAtmosphere
        camTargetRef={camTargetRef}
        focusDistRef={focusDistRef}
        latestIdx={latestIdx}
        particleIntensity={settings.particleIntensity}
        effectsEnabled={settings.visualEffectsEnabled}
        motionScale={motionScale}
      />

      <NeuralNetworkFilamentsAndBeads
        nodes={nodes}
        visibleSlice={visibleSlice}
        posMsRef={posMsRef}
        activeIdxRef={activeIdxRef}
        focusDistRef={focusDistRef}
        motionScale={motionScale}
      />

      <WordSpawnBurstPool
        nodes={nodes}
        latestIdx={latestIdx}
        particleIntensity={settings.particleIntensity}
        motionScale={motionScale}
        focusDistRef={focusDistRef}
      />

      {visibleSlice.map((node) => {
        const texEntry = texCache.get(node.text);
        return (
          <NeuralWordMesh
            key={`${node.index}-${node.text}`}
            node={node}
            texEntry={texEntry}
            sharedPlaneGeom={sharedPlaneGeom}
            posMsRef={posMsRef}
            activeIdxRef={activeIdxRef}
            focusDistRef={focusDistRef}
            fontScale={settings.fontScale}
            motionScale={motionScale}
          />
        );
      })}

      <NeuralPostFX effectsEnabled={settings.visualEffectsEnabled} />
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
    <div className="flex h-full w-full flex-col items-center justify-center bg-black px-6 text-center">
      {prev && (
        <span className="mb-3 text-lg font-normal tracking-wide text-purple-200/35">
          {prev.text}
        </span>
      )}
      {current ? (
        <span
          className="text-4xl font-medium tracking-tight text-white sm:text-6xl"
          style={{
            textShadow:
              "0 0 28px rgba(192, 132, 252, 0.75), 0 0 60px rgba(126, 34, 206, 0.45)",
          }}
        >
          {current.text}
        </span>
      ) : (
        <span className="h-2 w-2 animate-pulse rounded-full bg-purple-400/50" />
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
  lyrics,
  settings,
  isVisible = true,
  reducedMotion = false,
}: NeuralConstellationModeProps) {
  const [webglReady] = useState<boolean>(() => detectWebGLSupport());
  const effectiveReducedMotion = reducedMotion || settings.reducedMotion;
  const shouldAnimate = isVisible && !effectiveReducedMotion;

  const trackSeed = `${playback.trackId}::${playback.title}::${playback.artist}`;
  const nodes = useMemo(
    () => buildNeuralGraph(lyrics, trackSeed),
    [lyrics, trackSeed]
  );

  // Refs updated cleanly every frame without forcing Canvas prop churn
  const posMsRef = useRef<number>(positionMs);
  posMsRef.current = positionMs;

  const latestIdx = getLatestSpawnedIndex(nodes, positionMs);
  const activeIdx = useMemo(() => {
    if (latestIdx < 0 || !nodes[latestIdx]) return -1;
    const latest = nodes[latestIdx];
    const next = nodes[latestIdx + 1];
    const cutoff = Math.min(
      next ? next.timeMs : Number.MAX_SAFE_INTEGER,
      latest.endMs + 600
    );
    return positionMs < cutoff ? latestIdx : -1;
  }, [latestIdx, nodes, positionMs]);

  const activeIdxRef = useRef<number>(activeIdx);
  activeIdxRef.current = activeIdx;

  // Compute active window of ALREADY-SPAWNED words only (never upcoming words!)
  // Re-evaluates reactively only when a new word arrives or an old word passes retention.
  const windowSignature = useMemo(() => {
    if (latestIdx < 0) return "empty";
    let firstIdx = Math.max(0, latestIdx - MAX_VISIBLE_WORDS + 1);
    while (firstIdx <= latestIdx) {
      const n = nodes[firstIdx];
      const rank = latestIdx - firstIdx;
      if (computeNodeRetentionAlpha(n, positionMs, rank) > 0.01) break;
      firstIdx++;
    }
    return `${firstIdx}:${latestIdx}`;
  }, [latestIdx, nodes, positionMs]);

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
          dpr={[1, 2]}
          frameloop={shouldAnimate ? "always" : "demand"}
          camera={{ position: [0, 0.5, 9.5], fov: 46, near: 0.1, far: 160 }}
          gl={{
            antialias: true,
            alpha: false,
            powerPreference: "high-performance",
          }}
        >
          <NeuralSceneContent
            nodes={nodes}
            visibleSlice={visibleSlice}
            latestIdx={latestIdx}
            posMsRef={posMsRef}
            activeIdxRef={activeIdxRef}
            settings={settings}
            reducedMotion={effectiveReducedMotion}
            shouldAnimate={shouldAnimate}
          />
        </Canvas>
      </div>
    </WebGLErrorBoundary>
  );
}
