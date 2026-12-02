import { AnimatePresence, motion } from "framer-motion";
import { Check, Loader2, Search, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { formatTimeMs } from "../lib/lyricSync";
import { searchLyricsCandidates } from "../lib/tauri";
import type { LyricsCandidate, PlaybackState } from "../types/noirLyrics";

interface LyricsSearchModalProps {
  open: boolean;
  playback: PlaybackState;
  currentSourceName?: string;
  onClose: () => void;
  onSelectCandidate: (candidate: LyricsCandidate) => Promise<void>;
}

export function LyricsSearchModal({
  open,
  playback,
  currentSourceName,
  onClose,
  onSelectCandidate,
}: LyricsSearchModalProps) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [results, setResults] = useState<LyricsCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);

  const runSearch = async (searchQuery: string) => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const items = await searchLyricsCandidates(
        trimmed,
        playback.durationMs > 0 ? playback.durationMs : undefined
      );
      setResults(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const defaultQuery = [playback.title, playback.artist].filter(Boolean).join(" ").trim();
    setQuery(defaultQuery);
    setResults([]);
    setError(null);
    if (defaultQuery) {
      void runSearch(defaultQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, playback.trackId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleChoose = async (cand: LyricsCandidate) => {
    setApplyingId(cand.id);
    setError(null);
    try {
      await onSelectCandidate(cand);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply lyrics");
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Search & Match Lyrics"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#F2EDE4]/12 bg-[#0A0A0B] text-[#F2EDE4] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3.5">
              <div>
                <h2 className="text-sm font-semibold tracking-wide">
                  Search &amp; Match Lyrics
                </h2>
                <p className="text-[11px] text-zinc-400">
                  Queries LRCLIB &amp; NetEase · Current source:{" "}
                  <span className="text-[#C9A96A]">
                    {currentSourceName || "Auto"}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-full p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch(query);
              }}
              className="flex items-center gap-2 border-b border-white/8 px-4 py-3"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Track name, artist, or romanized title…"
                  className="w-full rounded-xl border border-[#F2EDE4]/12 bg-black/50 py-2 pl-8 pr-3 text-xs text-[#F2EDE4] outline-none transition focus:border-[#C9A96A]/70"
                />
              </div>
              <button
                type="submit"
                disabled={loading || !query.trim()}
                className="rounded-xl bg-[#F2EDE4] px-3.5 py-2 text-xs font-semibold text-[#0A0A0B] transition hover:bg-[#C9A96A] disabled:opacity-40"
              >
                {loading ? "Searching…" : "Search"}
              </button>
            </form>

            <div className="noir-scroll flex-1 space-y-2 overflow-y-auto p-4">
              {error && (
                <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </div>
              )}

              {loading && results.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-xs text-zinc-400">
                  <Loader2 className="mb-2 h-5 w-5 animate-spin text-[#C9A96A]" />
                  Searching across multi-provider lyric catalogs…
                </div>
              ) : results.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  No matches found for that query. Try stripping remix/feature tags or searching another script.
                </div>
              ) : (
                results.map((cand) => {
                  const busy = applyingId === cand.id;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      disabled={Boolean(applyingId)}
                      onClick={() => void handleChoose(cand)}
                      className="flex w-full items-start justify-between gap-3 rounded-xl border border-[#F2EDE4]/10 bg-[#F2EDE4]/[0.03] p-3 text-left transition hover:border-[#C9A96A]/45 hover:bg-[#C9A96A]/10 disabled:opacity-50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#F2EDE4]">
                            {cand.trackTitle}
                          </span>
                          {cand.isWordSynced ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#C9A96A]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#C9A96A]">
                              <Sparkles className="h-2.5 w-2.5" />
                              Word-Synced
                            </span>
                          ) : cand.hasSynced ? (
                            <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              Synced
                            </span>
                          ) : (
                            <span className="rounded-full bg-zinc-700/40 px-1.5 py-0.5 text-[10px] text-zinc-300">
                              Plain
                            </span>
                          )}
                          <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-[10px] text-zinc-400">
                            {cand.sourceName}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-zinc-300">
                          {cand.artistName}
                          {cand.durationMs ? ` · ${formatTimeMs(cand.durationMs)}` : ""}
                        </p>
                        {cand.preview && (
                          <p className="mt-1 truncate text-[11px] text-zinc-500">
                            {cand.preview}
                          </p>
                        )}
                      </div>
                      <span className="mt-1 shrink-0 text-zinc-400">
                        {busy ? (
                          <Loader2 className="h-4 w-4 animate-spin text-purple-300" />
                        ) : (
                          <Check className="h-4 w-4 opacity-50" />
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
