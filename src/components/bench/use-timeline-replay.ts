"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Replays a run's timeline on a public slate, where the recording itself is
 * private: the timecode counts up from 00:00.0 to the marked second while the
 * playhead travels the rail, once, when the slate first scrolls into view.
 * `replay()` runs it again. With reduced motion nothing moves and the final
 * value shows. Returns null when idle (show the final value, no playhead).
 */
export function useTimelineReplay(ref: RefObject<HTMLElement | null>, target: number | null, enabled: boolean): { t: number | null; replay: () => void } {
  const [t, setT] = useState<number | null>(null);
  const frame = useRef<number | null>(null);

  const run = useCallback(() => {
    if (target === null || target <= 0) return;
    if (typeof window === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (frame.current) cancelAnimationFrame(frame.current);
    // About 1.6 s whatever the clip length, so a 42 s mark and an 8 s mark both read as a replay.
    const ms = 1600;
    const start = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      setT(target * eased);
      if (k < 1) frame.current = requestAnimationFrame(tick);
      else {
        frame.current = null;
        setT(null);
      }
    };
    setT(0);
    frame.current = requestAnimationFrame(tick);
  }, [target]);

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || target === null) return;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      run();
    }, { threshold: 0.4 });
    io.observe(el);
    return () => {
      io.disconnect();
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, [enabled, target, ref, run]);

  return { t, replay: run };
}
