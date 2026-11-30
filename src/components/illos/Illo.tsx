"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Wrapper for every animated illustration: loops while on screen, pauses when not
 * (same contract as the Ferrow template's main.js). With reduced motion the CSS
 * removes the animation, so the base styles render as the still frame.
 */
export function Illo({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.style.setProperty("--illos-play", "paused");
    const io = new IntersectionObserver(([e]) => {
      el.style.setProperty("--illos-play", e.isIntersecting ? "running" : "paused");
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} data-illos role="img" aria-label={label} className={className}>
      {children}
    </div>
  );
}
