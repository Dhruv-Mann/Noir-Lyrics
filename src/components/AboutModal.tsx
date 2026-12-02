import { AnimatePresence, motion } from "framer-motion";
import { ExternalLink, ShieldCheck, X } from "lucide-react";
import { useEffect } from "react";

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
}

export function AboutModal({ open, onClose }: AboutModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 p-4 backdrop-blur-md"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="About Noir-Lyrics"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-3xl border border-[#C9A96A]/25 bg-[#0A0A0B] text-[#F2EDE4] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#F2EDE4]/10 px-6 py-4">
              <div>
                <h2 className="font-display text-xl font-semibold tracking-tight">
                  About Noir-Lyrics
                </h2>
                <p className="font-time text-[11px] text-[#C9A96A]">
                  Version 1.0.0 · Windows x64
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-full p-1.5 text-[#F2EDE4]/65 transition hover:bg-[#F2EDE4]/10 hover:text-[#F2EDE4]"
                aria-label="Close About dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="noir-scroll max-h-[70vh] space-y-4 overflow-y-auto px-6 py-5 text-xs leading-relaxed text-[#F2EDE4]/80">
              <p>
                Noir-Lyrics is an independent desktop 3D lyric visualizer crafted
                with Tauri 2, Rust, React, and Three.js (React Three Fiber).
              </p>

              <div className="rounded-xl border border-[#F2EDE4]/10 bg-[#F2EDE4]/[0.03] p-3.5">
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#C9A96A]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Privacy Notice
                </div>
                <p className="text-[11px] text-[#F2EDE4]/70">
                  Noir-Lyrics uses zero accounts, zero analytics, and zero background
                  tracking. Outbound HTTPS traffic occurs only when looking up
                  lyrics (title, artist, album, and track duration) via public
                  lyric catalogs (LyricsPlus, Karalyr, LRCLIB, NetEase).
                </p>
              </div>

              <div className="space-y-1.5 text-[11px] text-[#F2EDE4]/65">
                <p>
                  <strong className="text-[#F2EDE4]/90">Credits:</strong> Tauri,
                  Three.js, React Three Fiber, Framer Motion, Lucide Icons, Windows
                  GSMTC &amp; WASAPI, plus open lyric contributors on LRCLIB,
                  LyricsPlus, Karalyr, and NetEase.
                </p>
                <p>
                  <strong className="text-[#F2EDE4]/90">License:</strong> MIT License.
                </p>
                <p>
                  <strong className="text-[#F2EDE4]/90">Compatibility:</strong>{" "}
                  Works with Apple Music for Windows. Not affiliated with or
                  endorsed by Apple Inc.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <a
                  href="https://github.com/Dhruv-Mann/Noir-Lyrics"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#F2EDE4]/15 px-3 py-1.5 text-[11px] font-medium text-[#F2EDE4] transition hover:border-[#C9A96A]/50 hover:text-[#C9A96A]"
                >
                  Website &amp; Source
                  <ExternalLink className="h-3 w-3" />
                </a>
                <a
                  href="https://github.com/Dhruv-Mann/Noir-Lyrics/issues"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#F2EDE4]/15 px-3 py-1.5 text-[11px] font-medium text-[#F2EDE4] transition hover:border-[#C9A96A]/50 hover:text-[#C9A96A]"
                >
                  Report an Issue
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
