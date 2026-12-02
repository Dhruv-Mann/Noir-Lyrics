import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, Disc3, Keyboard, Music2, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";

interface OnboardingModalProps {
  open: boolean;
  onComplete: () => void;
  onDismiss: () => void;
}

const STEPS = [
  {
    eyebrow: "Welcome",
    title: "Your lyrics, rendered in Obsidian & Gold",
    body: "Noir-Lyrics is a cinematic 3D lyric stage built to sit cleanly alongside Apple Music on Windows.",
    detail: "Lightweight native desktop window · No audio capture or microphone access required.",
    icon: Sparkles,
  },
  {
    eyebrow: "Zero Sign-In",
    title: "Play any song in Apple Music for Windows",
    body: "Open Apple Music for Windows and press Play on any track. No Apple ID login, API key, or browser extension is needed.",
    detail: "Works with Apple Music for Windows. Not affiliated with or endorsed by Apple Inc.",
    icon: Music2,
  },
  {
    eyebrow: "Automatic Lookup",
    title: "Instant word & line synchronization",
    body: "Noir-Lyrics reads live Windows Media Session metadata and fetches timed lyrics automatically from public catalogs.",
    detail: "Click Search Lyrics anytime to pick another release version if timing differs slightly.",
    icon: Disc3,
  },
  {
    eyebrow: "Controls & Timing",
    title: "Fine-tune your view & timing in seconds",
    body: "Drag the global offset slider on the bottom playback bar (or press [ and ] for ±50ms nudges) whenever an album master shifts slightly.",
    detail: "Shortcuts: C Camera Angle · F / F11 Fullscreen · T Always on Top · M Compact · S Settings",
    icon: Keyboard,
  },
];

export function OnboardingModal({ open, onComplete, onDismiss }: OnboardingModalProps) {
  const [stepIndex, setStepIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setStepIndex(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onDismiss();
      } else if (e.key === "ArrowRight" || e.key === "Enter") {
        e.preventDefault();
        if (stepIndex >= STEPS.length - 1) {
          onComplete();
        } else {
          setStepIndex((i) => Math.min(STEPS.length - 1, i + 1));
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setStepIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, stepIndex, onComplete, onDismiss]);

  const step = STEPS[stepIndex];
  const Icon = step.icon;
  const isLast = stepIndex === STEPS.length - 1;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 p-4 backdrop-blur-md"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Noir-Lyrics First-Run Guide"
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.97 }}
            transition={{ duration: 0.2 }}
            className="w-full max-w-lg overflow-hidden rounded-3xl border border-[#C9A96A]/25 bg-[#0A0A0B] text-[#F2EDE4] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#F2EDE4]/10 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#C9A96A]/40 bg-[#C9A96A]/10 text-[#C9A96A]">
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#C9A96A]">
                  {step.eyebrow} · {stepIndex + 1} / {STEPS.length}
                </span>
              </div>
              <button
                type="button"
                onClick={onDismiss}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[#F2EDE4]/60 transition hover:bg-[#F2EDE4]/10 hover:text-[#F2EDE4]"
              >
                Skip
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="px-6 py-6">
              <h2 className="font-display text-2xl font-semibold tracking-tight text-[#F2EDE4] sm:text-3xl">
                {step.title}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#F2EDE4]/80">
                {step.body}
              </p>
              <div className="mt-4 rounded-xl border border-[#F2EDE4]/10 bg-[#F2EDE4]/[0.03] px-3.5 py-2.5 text-xs leading-relaxed text-[#F2EDE4]/60">
                {step.detail}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-[#F2EDE4]/10 px-6 py-4">
              <div className="flex items-center gap-1.5">
                {STEPS.map((s, idx) => (
                  <button
                    key={s.eyebrow}
                    type="button"
                    aria-label={`Go to step ${idx + 1}`}
                    onClick={() => setStepIndex(idx)}
                    className={`h-1.5 rounded-full transition-all ${
                      idx === stepIndex
                        ? "w-6 bg-[#C9A96A]"
                        : "w-1.5 bg-[#F2EDE4]/25 hover:bg-[#F2EDE4]/45"
                    }`}
                  />
                ))}
              </div>

              <div className="flex items-center gap-2">
                {stepIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center gap-1 rounded-full border border-[#F2EDE4]/15 px-3.5 py-1.5 text-xs font-medium text-[#F2EDE4]/80 transition hover:bg-[#F2EDE4]/10"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (isLast) {
                      onComplete();
                    } else {
                      setStepIndex((i) => Math.min(STEPS.length - 1, i + 1));
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#F2EDE4] px-4 py-1.5 text-xs font-semibold text-[#0A0A0B] transition hover:bg-[#C9A96A]"
                >
                  {isLast ? (
                    <>
                      Get Started
                      <Check className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Next
                      <ArrowRight className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
