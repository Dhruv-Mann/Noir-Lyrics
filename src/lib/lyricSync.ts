import type { LyricLine, LyricWord, PlaybackClock } from "../types/noirLyrics";

/**
 * Samples the continuous monotonic audio playback clock (in ms) without Date.now() or React render lag.
 */
export function samplePlaybackClockMs(
  clock: PlaybackClock,
  nowPerf = typeof performance !== "undefined" ? performance.now() : 0
): number {
  if (!clock.isPlaying || clock.status !== "playing") {
    return Math.max(0, clock.basePosMs);
  }
  const elapsed = Math.max(0, nowPerf - clock.anchorPerfMs);
  const raw = clock.basePosMs + elapsed;
  return clock.durationMs > 0 ? Math.min(clock.durationMs, raw) : raw;
}

/**
 * Returns the active line index for a given playback position (in ms).
 * Returns -1 if playback is before the first timestamped line.
 */
export function findActiveLineIndex(lines: LyricLine[], positionMs: number): number {
  if (lines.length === 0) return -1;
  if (positionMs < lines[0].timeMs) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let result = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return result;
}

/**
 * Computes normalized progress [0..1] across a single line.
 */
export function getLineProgress(
  lines: LyricLine[],
  lineIndex: number,
  positionMs: number
): number {
  if (lineIndex < 0 || lineIndex >= lines.length) return 0;
  const line = lines[lineIndex];
  const nextLine = lines[lineIndex + 1];
  const inferredEnd =
    line.endMs > line.timeMs
      ? line.endMs
      : nextLine
      ? Math.max(line.timeMs + 800, nextLine.timeMs - 120)
      : line.timeMs + 4200;
  const span = Math.max(400, inferredEnd - line.timeMs);
  return Math.max(0, Math.min(1, (positionMs - line.timeMs) / span));
}

/**
 * Computes the duration in milliseconds for an individual word token.
 */
export function getWordDurationMs(
  word: LyricWord,
  wordIndex: number,
  words: LyricWord[],
  lineEndMs: number
): number {
  const nextWord = words[wordIndex + 1];
  const inferredEnd =
    word.endMs > word.timeMs
      ? word.endMs
      : nextWord && nextWord.timeMs > word.timeMs
      ? nextWord.timeMs
      : lineEndMs > word.timeMs
      ? lineEndMs
      : word.timeMs + 420;
  return Math.max(90, inferredEnd - word.timeMs);
}

/**
 * Maps a word duration (ms) to a normalized expressive weight in [0..1].
 * Fast/staccato words (<= 200ms) yield ~0.1-0.2; held/pressed words (>= 650ms) approach 1.0.
 */
export function getWordWeight(durationMs: number): number {
  if (durationMs <= 140) return 0.1;
  if (durationMs <= 200) {
    return 0.1 + ((durationMs - 140) / 60) * 0.1;
  }
  const t = (durationMs - 200) / (650 - 200);
  const clamped = Math.max(0, Math.min(1, t));
  return 0.2 + clamped * 0.8;
}

/**
 * Synthesizes clean word tokens when an LRC line has no word-level sub-timings,
 * so experimental kinetic visualizers still perform richly on standard LRC files.
 */
export function getResolvedLineWords(line: LyricLine, nextLineTimeMs?: number): LyricWord[] {
  if (line.words.length > 0) return line.words;
  const tokens = line.text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const rawLineEnd =
    line.endMs > line.timeMs
      ? line.endMs
      : nextLineTimeMs && nextLineTimeMs > line.timeMs
      ? Math.max(line.timeMs + 900, nextLineTimeMs - 120)
      : line.timeMs + 3600;
  const estSungSpan = Math.min(2500, Math.max(650, tokens.length * 230));
  const lineEnd = Math.min(rawLineEnd, line.timeMs + estSungSpan);
  const span = Math.max(600, lineEnd - line.timeMs);
  const totalChars = tokens.reduce((acc, t) => acc + Math.max(2, t.length), 0);
  let cursor = line.timeMs;
  return tokens.map((tok, i) => {
    const share = Math.max(2, tok.length) / totalChars;
    const dur = Math.max(140, Math.round(span * share));
    const start = cursor;
    const end = i === tokens.length - 1 ? lineEnd : Math.min(lineEnd, start + dur);
    cursor = end;
    return {
      timeMs: start,
      endMs: end,
      text: i < tokens.length - 1 ? `${tok} ` : tok,
      isEstimated: true,
    };
  });
}

/**
 * Computes normalized highlight progress [0..1] for an individual word inside an active line.
 */
export function getWordProgress(
  word: LyricWord,
  wordIndex: number,
  words: LyricWord[],
  lineEndMs: number,
  positionMs: number
): number {
  if (positionMs < word.timeMs) return 0;
  const duration = getWordDurationMs(word, wordIndex, words, lineEndMs);
  return Math.max(0, Math.min(1, (positionMs - word.timeMs) / duration));
}

/**
 * Formats milliseconds into crisp m:ss timecodes.
 */
export function formatTimeMs(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * Formats milliseconds into mm:ss.cc editorial timecodes.
 */
export function formatTimePreciseMs(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const cs = Math.floor((clamped % 1000) / 10);
  return `${mins.toString().padStart(2, "0")}:${secs
    .toString()
    .padStart(2, "0")}.${cs.toString().padStart(2, "0")}`;
}
