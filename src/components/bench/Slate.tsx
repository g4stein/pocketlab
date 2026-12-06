"use client";

import Link from "next/link";
import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { useTimelineReplay } from "@/components/bench/use-timeline-replay";
import { Chip, SampleChip } from "@/components/ui";
import type { BenchDevice, BenchRun } from "@/lib/bench-model";
import { DEVICE_SOURCE_NOTE, type RunStoryLabel } from "@/lib/bench-story";
import { platformLabel, timecode, viewportLabel } from "@/lib/format";

/* -------------------------------------------------------------------------- */
/* Presentation helpers                                                        */
/* -------------------------------------------------------------------------- */

/** "RUN #01" → "Run #01". */
export const runName = (label: string | null | undefined, fallback = "Run #01") => (label ? label.replace(/^RUN\b/, "Run").replace(/^EARLIER RETEST$/, "Earlier retest") : fallback);

const NETWORK: Record<string, string> = { wifi: "Wi-Fi", "5g": "5G", "4g": "4G", "3g": "3G", "2g": "2G" };
export const networkName = (n: string) => NETWORK[n] ?? n;

/** Target device in plain words: "Android · 360×800 · 5G". */
export const targetLine = (d: Pick<BenchDevice, "platform" | "viewport" | "network">) => `${platformLabel(d.platform)} · ${viewportLabel(d.viewport)} · ${networkName(d.network)}`;

const ACRONYMS = new Set(["CTA", "URL", "UI", "OTP", "PIN", "API", "QR", "OK"]);
/** Sentence case for machine labels like "CTA OCCLUDED BY KEYBOARD"; mixed-case text is left alone. */
export function sentence(text: string): string {
  if (text !== text.toUpperCase()) return text;
  const words = text.toLowerCase().split(" ");
  return words.map((w, i) => (ACRONYMS.has(w.toUpperCase()) ? w.toUpperCase() : i === 0 ? w.replace(/^./, (c) => c.toUpperCase()) : w)).join(" ");
}

/** The second a slate is about: the failure, else the pass, else nothing yet. */
export function slateMark(run: BenchRun | null): { atSec: number; tone: "fail" | "pass" } | null {
  if (!run || !run.verdict) return null;
  if ((run.verdict === "fail" || run.verdict === "blocked") && run.failure) return { atSec: run.failure.atSec, tone: "fail" };
  if (run.verdict === "pass") {
    const at = run.passAtSec ?? (run.durationSec > 0 ? run.durationSec : null);
    return at === null ? null : { atSec: at, tone: "pass" };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Rail: ticks every second, a pin, an optional playhead                       */
/* -------------------------------------------------------------------------- */

const pct = (v: number, d: number) => (d > 0 ? Math.min(1, Math.max(0, v / d)) : 0);
const p = (v: number): CSSProperties => ({ ["--p" as string]: v });

export function Rail({
  duration,
  pin,
  t = null,
  onSeek,
  onRelease,
  label,
  travel = false,
  pinKey,
  scrubbing = false,
  valueText,
}: {
  duration: number;
  pin: { atSec: number; tone: "fail" | "pass" } | null;
  /** Playhead time; null hides the playhead (nothing plays). */
  t?: number | null;
  /** Makes the rail a slider. */
  onSeek?: (t: number) => void;
  /** Pointer up / key up after a seek. */
  onRelease?: () => void;
  label?: string;
  /** Playhead travels (600 ms, --ease-travel) instead of jumping. */
  travel?: boolean;
  /** Change to replay the pin drop. */
  pinKey?: number | string;
  scrubbing?: boolean;
  valueText?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tick = duration > 0 ? `${(100 / duration).toFixed(4)}%` : "10%";
  const interactive = Boolean(onSeek);
  const now = t ?? 0;

  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || duration <= 0 || !onSeek) return;
    const r = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    onSeek(Math.round(frac * duration * 10) / 10);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onSeek) return;
    const step = e.shiftKey ? 1 : 0.1;
    const round = (v: number) => Math.round(Math.min(duration, Math.max(0, v)) * 10) / 10;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") onSeek(round(now + step));
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") onSeek(round(now - step));
    else if (e.key === "Home") onSeek(0);
    else if (e.key === "End") onSeek(round(duration));
    else return;
    e.preventDefault();
  };

  return (
    <div className="grid gap-1.5">
      <div
        ref={ref}
        className={`rail ${travel ? "travel" : ""}`}
        style={{ ["--tick" as string]: tick }}
        {...(interactive
          ? {
              role: "slider",
              tabIndex: 0,
              "aria-label": label,
              "aria-valuemin": 0,
              "aria-valuemax": Number(duration.toFixed(1)),
              "aria-valuenow": Number(now.toFixed(1)),
              "aria-valuetext": valueText ?? timecode(now),
              onKeyDown: onKey,
              onKeyUp: (e: KeyboardEvent<HTMLDivElement>) => {
                if (/^Arrow|^Home$|^End$/.test(e.key)) onRelease?.();
              },
              onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                fromPointer(e);
              },
              onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
                if (e.buttons === 1) fromPointer(e);
              },
              onPointerUp: () => onRelease?.(),
            }
          : { "aria-hidden": true })}
      >
        <span className="rail-ticks" aria-hidden />
        {t !== null && <span className="rail-fill" style={p(pct(now, duration))} aria-hidden />}
        {pin && duration > 0 && <span key={pinKey} className={`pin ${pin.tone === "pass" ? "is-pass" : ""} ${pinKey !== undefined ? "drop" : ""}`} style={p(pct(pin.atSec, duration))} aria-hidden />}
        {t !== null && <span className={`playhead ${scrubbing ? "is-scrubbing" : ""}`} style={p(pct(now, duration))} aria-hidden />}
      </div>
      <div className="rail-scale" aria-hidden>
        <span>{timecode(0)}</span>
        {t !== null && <span className="text-ink">{timecode(Math.min(now, duration))}</span>}
        <span>{timecode(duration)}</span>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Video that follows the master clock (drift-corrected)                       */
/* -------------------------------------------------------------------------- */

const DRIFT_PLAYING = 0.12;
const DRIFT_PAUSED = 0.04;

export function SyncedVideo({ src, t, playing, rate, onError }: { src: string; t: number; playing: boolean; rate: number; onError: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.playbackRate = rate;
    const ended = Number.isFinite(v.duration) && t >= v.duration - 0.02;
    if (playing && !ended) v.play().catch(() => {});
    else v.pause();
  }, [playing, rate, t]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !Number.isFinite(v.duration)) return;
    const target = Math.min(t, v.duration);
    if (Math.abs(v.currentTime - target) > (playing ? DRIFT_PLAYING : DRIFT_PAUSED)) v.currentTime = target;
  }, [t, playing]);

  useEffect(() => {
    const v = ref.current;
    return () => v?.pause();
  }, []);

  return <video ref={ref} src={src} muted playsInline preload="auto" onError={onError} className="h-full w-full bg-black object-contain" />;
}

/* -------------------------------------------------------------------------- */
/* The Slate                                                                   */
/* -------------------------------------------------------------------------- */

function verdictText(run: BenchRun | null, story: RunStoryLabel): string {
  if (!run) return story.role;
  if (!run.verdict) return "Recording in review";
  return story.role.replace(" @ ", " at ");
}

/**
 * One test run as a film slate: run label, device, the big timecode at the second
 * it broke (or passed), a pin on the rail, the verdict. Public slates carry no
 * frame: clips are buyer-only. Pass `frame` only for the sample's scripted replay
 * or a recording the viewer is allowed to play.
 */
export function Slate({
  run,
  name,
  story,
  isSample,
  frame,
  t = null,
  onSeek,
  travel = false,
  headChip,
  className = "",
  showLockNote = true,
  clipFailed = false,
  animate = false,
}: {
  run: BenchRun | null;
  name: string;
  /** From benchStory(): the slate only renders it. */
  story: RunStoryLabel;
  isSample: boolean;
  frame?: ReactNode;
  t?: number | null;
  onSeek?: (t: number) => void;
  travel?: boolean;
  /** Overrides the default head chip (at most one). */
  headChip?: ReactNode;
  className?: string;
  showLockNote?: boolean;
  clipFailed?: boolean;
  /** Replay the timeline (count-up + playhead) once on view. Only for public slates without a frame or playhead. */
  animate?: boolean;
}) {
  const mark = slateMark(run);
  const root = useRef<HTMLElement>(null);
  const replayable = animate && !frame && t === null && Boolean(mark);
  const replay = useTimelineReplay(root, mark?.atSec ?? null, replayable);
  const shownAt = replay.t ?? mark?.atSec ?? null;
  const playing = replay.t !== null;
  const failed = mark?.tone === "fail";
  const duration = run?.durationSec ?? 0;
  const device = run ? (run.device.model && !isSample ? `${targetLine(run.device)} · ${run.device.model}` : targetLine(run.device)) : null;
  const chip =
    headChip !== undefined
      ? headChip
      : isSample
        ? <SampleChip text="Sample" />
        : run?.verdict
          ? run.tester.verifiedHuman
            ? <Chip kind="verified">Verified human (Self)</Chip>
            : <Chip kind="missing">No Self proof</Chip>
          : null;

  return (
    <section ref={root} className={`slate ${className}`} aria-label={`${name}: ${verdictText(run, story)}`}>
      <header className="slate-head">
        <div className="min-w-0">
          <h3 className="slate-run">{name}</h3>
          {device && (
            <p className="slate-device" title={run?.device.model && !isSample ? `Device ${DEVICE_SOURCE_NOTE}` : undefined}>
              {device}
            </p>
          )}
        </div>
        {chip}
      </header>

      <div className={`slate-body ${frame ? "has-frame" : ""}`}>
        {frame && <div className="slate-frame">{frame}</div>}
        <div className="slate-tc-wrap">
          <span className="slate-tc-label">{failed ? (run?.verdict === "blocked" ? "Blocked at" : "Broke at") : mark ? "Passed at" : run ? "No result yet" : "No run yet"}</span>
          {replayable ? (
            <button
              type="button"
              className={`tc ${playing ? "" : failed ? "is-fail" : ""} text-left`}
              onClick={replay.replay}
              aria-label={`${failed ? "Broke" : "Passed"} at ${timecode(mark!.atSec)}. Replay the timeline`}
              title="Replay the timeline (the recording itself is private)"
            >
              {timecode(shownAt ?? 0)}
            </button>
          ) : (
            <span className={`tc ${failed ? "is-fail" : mark ? "" : "is-idle"}`}>{mark ? timecode(mark.atSec) : "--:--.-"}</span>
          )}
          {run?.failure && <span className="text-[14px] text-ink-2">{sentence(run.failure.label)}</span>}
        </div>
      </div>

      {run && duration > 0 && run.verdict && (
        <Rail duration={duration} pin={playing ? null : mark} t={playing ? replay.t : t} onSeek={onSeek} travel={travel} label={`${name} scrub bar`} />
      )}

      <p className="slate-verdict">
        {verdictText(run, story)}
        {run?.verdict && !frame && showLockNote && run.locked && (
          <>
            {" · "}Recording not public, only the buyer who paid can unlock it.{" "}
            <Link href="/order#my-orders" className="link text-ink">
              My orders
            </Link>
          </>
        )}
        {clipFailed && <> · The recording could not be loaded in this browser.</>}
      </p>
    </section>
  );
}
