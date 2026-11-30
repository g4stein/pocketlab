"use client";

import { memo, useRef, type KeyboardEvent, type PointerEvent } from "react";

import { timecode } from "@/lib/format";

import { CheckoutReplay, type ReplayVariant } from "./CheckoutReplay";

const FRAMES = 8;

const FrameThumbs = memo(function FrameThumbs({ variant, duration }: { variant: ReplayVariant | null; duration: number }) {
  return (
    <div className="pointer-events-none grid h-full grid-cols-8 gap-px">
      {Array.from({ length: FRAMES }, (_, i) => {
        const ft = ((i + 0.5) / FRAMES) * duration;
        return (
          <div key={i} className="relative overflow-hidden bg-band-2 first:rounded-l-[9px] last:rounded-r-[9px]">
            {variant ? (
              <div className="absolute inset-x-0 top-0 opacity-60">
                <CheckoutReplay variant={variant} t={ft} showAnnotations={false} />
              </div>
            ) : (
              <div className="absolute inset-0 bg-[repeating-linear-gradient(90deg,var(--band-line)_0_1px,transparent_1px_6px)]" />
            )}
          </div>
        );
      })}
    </div>
  );
});

/**
 * Frame-accurate scrub bar. 0.1 s per step (arrow keys), 1 s with Shift.
 * Seeking moves the shared clock, so both viewports follow.
 */
export function Filmstrip({
  duration,
  t,
  onSeek,
  marker,
  variant,
  label,
}: {
  duration: number;
  t: number;
  onSeek: (t: number) => void;
  marker: { atSec: number; tone: "fail" | "pass"; text: string } | null;
  variant: ReplayVariant | null;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const local = Math.min(t, duration);
  const pct = duration > 0 ? (local / duration) * 100 : 0;
  const markerColor = marker?.tone === "fail" ? "var(--b-fail)" : "var(--b-accent)";

  const seekFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || duration <= 0) return;
    const r = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    onSeek(Math.round(frac * duration * 10) / 10);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 1 : 0.1;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") onSeek(local + step);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") onSeek(local - step);
    else if (e.key === "Home") onSeek(0);
    else if (e.key === "End") onSeek(duration);
    else return;
    e.preventDefault();
  };

  return (
    <div className="mt-3">
      <div
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Number(duration.toFixed(1))}
        aria-valuenow={Number(local.toFixed(1))}
        aria-valuetext={timecode(local)}
        onKeyDown={onKey}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          seekFromPointer(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) seekFromPointer(e);
        }}
        className="relative h-11 cursor-ew-resize touch-none rounded-[10px] border border-band-line bg-band select-none"
      >
        <FrameThumbs variant={variant} duration={duration} />
        <div className="pointer-events-none absolute inset-y-0 left-0 rounded-l-[9px] bg-white/10" style={{ width: `${pct}%` }} />
        {marker && duration > 0 && (
          <div
            className="pointer-events-none absolute -top-1.5 bottom-0 w-0.5"
            style={{ left: `${(Math.min(marker.atSec, duration) / duration) * 100}%`, backgroundColor: markerColor }}
          >
            <span className="absolute -top-1 -left-[4px] h-2.5 w-2.5 rounded-full" style={{ backgroundColor: markerColor }} />
          </div>
        )}
        <div className="pointer-events-none absolute -inset-y-1 w-0.5 rounded-full bg-band-ink" style={{ left: `${pct}%` }} />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 font-mono text-[11px] text-band-ink-2 tabular-nums">
        <span className="hidden sm:inline">{timecode(0)}</span>
        {marker && (
          <span className="flex min-w-0 items-center gap-1.5 truncate" style={{ color: markerColor }}>
            <span aria-hidden className="dot" />
            <span className="truncate">
              {timecode(marker.atSec)}
              <span className="hidden sm:inline"> · {marker.text}</span>
            </span>
          </span>
        )}
        <span>{timecode(duration)}</span>
      </div>
    </div>
  );
}
