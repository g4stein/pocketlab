"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Wrapper for every animated illustration. It plays once, the first time it is on
 * screen, then rests on its final frame (which equals the still frame) with a small
 * replay button. Nothing loops. With reduced motion the CSS removes the animation,
 * so the still frame shows and no replay button appears.
 *
 * `captions` are the illustration's labels as HTML text: legible at every width,
 * unlike SVG text that scales down with the art.
 */
export function Illo({ label, className = "", captions, children }: { label: string; className?: string; captions?: string[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [round, setRound] = useState(0);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let alive = true;
    const play = () => {
      el.style.setProperty("--illos-play", "running");
      const anims = el.getAnimations({ subtree: true });
      Promise.all(anims.map((a) => a.finished))
        .then(() => alive && setDone(true))
        .catch(() => {});
    };
    if (round > 0) {
      play();
      return () => {
        alive = false;
      };
    }
    el.style.setProperty("--illos-play", "paused");
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      play();
    });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [round]);

  return (
    <figure className={`illo ${className}`}>
      <div ref={ref} data-illos role="img" aria-label={label}>
        {/* A new key restarts every CSS animation from its first frame. */}
        <div key={round}>{children}</div>
      </div>
      {captions && captions.length > 0 && (
        <figcaption aria-hidden>
          <ul className="illo-captions">
            {captions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </figcaption>
      )}
      {done && (
        <button
          type="button"
          className="icon-btn illo-replay"
          aria-label="Replay the illustration"
          onClick={() => {
            setDone(false);
            setRound((r) => r + 1);
          }}
        >
          <RotateCcw aria-hidden strokeWidth={1.6} />
        </button>
      )}
    </figure>
  );
}
