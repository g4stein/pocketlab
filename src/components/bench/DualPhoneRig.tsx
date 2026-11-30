"use client";

import { Pause, Play, RotateCcw } from "lucide-react";

import type { BenchCase } from "@/lib/bench-model";
import { timecode } from "@/lib/format";

import { PhoneViewport } from "./PhoneViewport";
import { useLockstepClock } from "./use-lockstep-clock";

export function DualPhoneRig({ benchCase }: { benchCase: BenchCase }) {
  const { before, after } = benchCase;
  const isPreview = benchCase.source === "preview";
  const duration = Math.max(before?.durationSec ?? 0, after?.durationSec ?? 0, 1);
  const clock = useLockstepClock(duration);
  const failure = before?.failure ?? null;
  const canPlay = Boolean(before || after);

  return (
    <section aria-label="Synchronized dual-phone diff rig" className="grid grid-cols-2 gap-x-4 gap-y-6 lg:grid-cols-[minmax(0,1fr)_220px_minmax(0,1fr)] lg:gap-x-8">
      <div className="min-w-0">
        <PhoneViewport
          run={before}
          runLabel={before?.label ?? "RUN #01"}
          role={failure ? `Failure @ ${timecode(failure.atSec)}` : "Failure capture"}
          roleShort={failure ? `Fail ${timecode(failure.atSec)}` : "Failure"}
          tone="fail"
          replay={isPreview ? "fail" : null}
          t={clock.t}
          playing={clock.playing}
          rate={clock.rate}
          onSeek={clock.seek}
          emptyText="Awaiting Run #01 capture"
        />
      </div>

      {/* Lockstep transport */}
      <div className="col-span-2 row-start-2 grid gap-3 rounded-2xl border border-band-line bg-band-2 p-4 lg:col-span-1 lg:row-start-auto lg:self-center">
        <div className="flex items-center justify-between gap-3 lg:flex-col lg:items-start lg:gap-1">
          <span className="label text-band-ink-2!">Master clock</span>
          <span className="font-mono text-[28px] leading-none tracking-[-0.02em] tabular-nums lg:text-[34px]" style={{ color: clock.playing ? "var(--b-warn)" : "var(--band-ink)" }}>
            {timecode(clock.t)}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
          <button type="button" className="band-btn is-primary" disabled={!canPlay} aria-pressed={clock.playing} onClick={clock.playing ? clock.pause : clock.play}>
            {clock.playing ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
            {clock.playing ? "Pause both" : "Sync play both"}
          </button>
          <button
            type="button"
            className="band-btn"
            disabled={!failure}
            onClick={() => {
              if (!failure) return;
              clock.pause();
              clock.seek(failure.atSec);
            }}
          >
            <span aria-hidden className="dot" style={{ color: "var(--b-fail)" }} />
            Jump to failure
            {failure && <span className="font-mono text-[12px] tabular-nums" style={{ color: "var(--b-fail)" }}>{timecode(failure.atSec)}</span>}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <div role="radiogroup" aria-label="Playback speed" className="grid flex-1 grid-cols-2 gap-1.5">
            {[0.5, 1].map((r) => (
              <button key={r} type="button" role="radio" aria-checked={clock.rate === r} className="band-btn h-10! px-3!" onClick={() => clock.setRate(r)}>
                {r}×
              </button>
            ))}
          </div>
          <button type="button" className="band-btn h-10! px-3!" onClick={() => clock.seek(0)} aria-label="Rewind both to zero">
            <RotateCcw size={14} aria-hidden />
          </button>
        </div>
      </div>

      <div className="min-w-0">
        <PhoneViewport
          run={after}
          runLabel={after?.label ?? "RUN #02"}
          role={after?.verdict === "pass" && after.passAtSec !== null ? `Retest passed @ ${timecode(after.passAtSec)}` : "Post-fix retest"}
          roleShort={after?.verdict === "pass" && after.passAtSec !== null ? `Pass ${timecode(after.passAtSec)}` : "Retest"}
          tone="pass"
          replay={isPreview ? "pass" : null}
          t={clock.t}
          playing={clock.playing}
          rate={clock.rate}
          onSeek={clock.seek}
          emptyText="Awaiting post-fix retest"
        />
      </div>
    </section>
  );
}
