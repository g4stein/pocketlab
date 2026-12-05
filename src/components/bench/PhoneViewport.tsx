"use client";

import { useEffect, useRef } from "react";

import type { BenchRun } from "@/lib/bench-model";
import { networkLabel, platformLabel, timecode, viewportLabel } from "@/lib/format";

import { CheckoutReplay, type ReplayVariant } from "./CheckoutReplay";
import { Filmstrip } from "./Filmstrip";

/** Drift tolerance before a follower <video> is re-seeked to the master clock. */
const DRIFT_PLAYING = 0.12;
const DRIFT_PAUSED = 0.04;

function SyncedVideo({ src, t, playing, rate }: { src: string; t: number; playing: boolean; rate: number }) {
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

  return <video ref={ref} src={src} muted playsInline preload="auto" className="h-full w-full bg-black object-contain" />;
}

function verdictWord(run: BenchRun) {
  return run.verdict === "pass" ? "Passed" : run.verdict === "blocked" ? "Blocked" : run.verdict === "fail" ? "Failed" : "In review";
}

/** Spec list beside the phone (wide screens only). */
function Readout({ run, tone, reached, isPreview }: { run: BenchRun; tone: "fail" | "pass"; reached: boolean; isPreview: boolean }) {
  const at = run.failure?.atSec ?? run.passAtSec;
  const color = tone === "fail" ? "var(--b-fail)" : "var(--b-accent)";
  const rows: [string, string][] = [
    ["Target device", `${platformLabel(run.device.platform)} · ${viewportLabel(run.device.viewport)}`],
    ["Target network", networkLabel(run.device.network)],
    ...(run.device.model ? ([["Recorded on", run.device.model]] as [string, string][]) : []),
    ["Tester", isPreview ? "Preview" : run.tester.verifiedHuman ? "Self-verified human" : "—"],
    ...(run.tester.sameHumanAsRun01 === null ? [] : ([["Same person as Run #01", run.tester.sameHumanAsRun01 ? "Yes (Self nullifier match)" : "No"]] as [string, string][])),
    ["Clip", `${timecode(run.durationSec)} · ${run.clipUrl ? "screen recording" : run.locked ? "unlisted until the buyer unlocks it" : "scripted replay"}`],
  ];
  return (
    <dl className="hidden min-w-0 flex-1 flex-col gap-3 xl:flex">
      <div>
        <dt className="label text-band-ink-2!">Verdict</dt>
        <dd
          className="mt-2 inline-flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-[13px] tabular-nums transition-colors"
          style={reached ? { color, borderColor: color, background: `color-mix(in srgb, ${color} 12%, transparent)` } : { color: "var(--band-ink-2)", borderColor: "var(--band-line)" }}
        >
          <span aria-hidden className="dot" />
          {verdictWord(run)}
          {at !== null && at !== undefined ? ` @ ${timecode(at)}` : ""}
        </dd>
        {run.failure && <dd className="mt-2 text-[13px] leading-snug text-band-ink-2">{run.failure.label.toLowerCase().replace(/^./, (c) => c.toUpperCase())}</dd>}
      </div>
      {rows.map(([k, v]) => (
        <div key={k} className="border-t border-band-line pt-3">
          <dt className="label text-band-ink-2!">{k}</dt>
          <dd className="mt-1 truncate font-mono text-[13px] text-band-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PhoneViewport({
  run,
  runLabel,
  role,
  roleShort,
  tone,
  replay,
  t,
  playing,
  rate,
  onSeek,
  emptyText,
}: {
  run: BenchRun | null;
  runLabel: string;
  role: string;
  /** Compact subtitle for phones (< 640px). */
  roleShort: string;
  tone: "fail" | "pass";
  replay: ReplayVariant | null;
  t: number;
  playing: boolean;
  rate: number;
  onSeek: (t: number) => void;
  emptyText: string;
}) {
  const duration = run?.durationSec ?? 0;
  const local = Math.min(t, duration);
  const marker = run?.failure
    ? { atSec: run.failure.atSec, tone: "fail" as const, text: run.failure.label }
    : run?.verdict === "pass" && run.passAtSec !== null
      ? { atSec: run.passAtSec, tone: "pass" as const, text: "Task completed" }
      : null;
  const reached = Boolean(marker && local >= marker.atSec);
  const color = tone === "fail" ? "var(--b-fail)" : "var(--b-accent)";
  /*
   * The master clock can run past a shorter clip (e.g. "Jump to failure" at 00:08.4
   * on a 00:07.2 retest). Showing the clamped 00:07.2 above "Pass · 00:06.1" reads
   * as a mismatch, so once this clip has ended we show "<marker> / <clip length>".
   */
  const pastEnd = Boolean(run) && duration > 0 && t > duration + 0.05;
  const clockText = pastEnd && marker ? `${timecode(marker.atSec)} / ${timecode(duration)}` : timecode(local);
  const clockColor = pastEnd && marker ? color : playing ? "var(--b-warn)" : "var(--band-ink)";

  return (
    <section aria-label={`${runLabel} · ${role}`} className="min-w-0">
      <header className="mb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 font-mono text-[12px] tracking-[0.06em] whitespace-nowrap text-band-ink uppercase">
            <span aria-hidden className="dot" style={{ color }} />
            {runLabel}
          </div>
          <div
            className="shrink-0 font-mono text-[13px] whitespace-nowrap tabular-nums sm:text-[14px]"
            style={{ color: clockColor }}
            title={pastEnd ? `Clip ended at ${timecode(duration)}; master clock at ${timecode(t)}` : undefined}
          >
            {pastEnd && marker ? (
              <>
                {/* Phones: the two-column rig is too narrow for both values. */}
                <span className="sm:hidden">{timecode(marker.atSec)}</span>
                <span className="hidden sm:inline">{clockText}</span>
              </>
            ) : (
              clockText
            )}
          </div>
        </div>
        <div className="mt-1 font-mono text-[12px] leading-snug text-band-ink-2" style={{ color: reached ? color : undefined }}>
          <span className="sm:hidden">{roleShort}</span>
          <span className="hidden sm:inline">{role}</span>
        </div>
      </header>

      <div className="flex items-start gap-6">
        <div className="mx-auto w-full max-w-[236px] shrink-0 xl:mx-0 xl:w-[212px]">
          <div className="rounded-[22px] border border-band-line bg-black p-[6px] sm:rounded-[26px] sm:p-2">
            <div className="relative aspect-[360/780] overflow-hidden rounded-[16px] bg-black sm:rounded-[19px]">
              {run && run.clipUrl ? (
                <SyncedVideo src={run.clipUrl} t={local} playing={playing && t < duration} rate={rate} />
              ) : run && replay ? (
                <CheckoutReplay variant={replay} t={local} />
              ) : (
                <div className="flex h-full items-center justify-center bg-band-2 p-3 text-center text-[13px] text-band-ink-2">
                  {run?.locked ? "Recording unlisted · the paying buyer unlocks it over x402" : emptyText}
                </div>
              )}
            </div>
          </div>
        </div>
        {run && <Readout run={run} tone={tone} reached={reached} isPreview={!run.clipUrl && Boolean(replay)} />}
      </div>

      {run && (
        <Filmstrip duration={duration} t={t} onSeek={onSeek} marker={marker} variant={run.clipUrl ? null : replay} label={`${runLabel} scrub bar`} />
      )}
    </section>
  );
}
