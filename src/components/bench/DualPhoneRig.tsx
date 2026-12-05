"use client";

import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

import type { BenchCase } from "@/lib/bench-model";
import { benchPlayback, type RunSide } from "@/lib/bench-playback";
import { benchStory } from "@/lib/bench-story";
import { timecode } from "@/lib/format";

import { PhoneViewport } from "./PhoneViewport";
import { useLockstepClock } from "./use-lockstep-clock";

export function DualPhoneRig({ benchCase }: { benchCase: BenchCase }) {
  const { before, after } = benchCase;
  const isSample = benchCase.source === "preview";
  // Clips whose <video> fired `error` are treated as unplayable.
  const [failed, setFailed] = useState<Partial<Record<RunSide, boolean>>>({});
  const pb = benchPlayback({ benchCase, failed });
  const story = benchStory(benchCase);
  const clock = useLockstepClock(pb.duration);
  const jump = pb.jumpToFailure;

  // The clock never runs without a playable source (e.g. the only clip just failed to load).
  const { playing, pause } = clock;
  useEffect(() => {
    if (!pb.canPlay && playing) pause();
  }, [pb.canPlay, playing, pause]);

  const markFailed = (side: RunSide) => () => setFailed((f) => (f[side] ? f : { ...f, [side]: true }));

  return (
    <section aria-label={pb.synced ? "Synchronized dual-phone comparison" : "Run #01 and Run #02"} className="grid grid-cols-2 gap-x-4 gap-y-6 lg:grid-cols-[minmax(0,1fr)_220px_minmax(0,1fr)] lg:gap-x-8">
      <div className="min-w-0">
        <PhoneViewport
          run={before}
          runLabel={before?.label ?? "RUN #01"}
          role={story.run1.role}
          roleShort={story.run1.short}
          tone={story.run1.tone}
          source={pb.before}
          replay={isSample ? "fail" : null}
          t={clock.t}
          playing={clock.playing}
          rate={clock.rate}
          onSeek={clock.seek}
          onClipError={markFailed("before")}
          emptyText="No Run #01 recording yet"
        />
      </div>

      {/* Transport: shown only when something can actually play. */}
      <div className="col-span-2 row-start-2 grid gap-3 rounded-2xl border border-band-line bg-band-2 p-4 lg:col-span-1 lg:row-start-auto lg:self-center">
        {pb.canPlay ? (
          <>
            <div className="flex items-center justify-between gap-3 lg:flex-col lg:items-start lg:gap-1">
              <span className="label text-band-ink-2!">{pb.synced ? "Master clock" : "Clock"}</span>
              <span className="font-mono text-[28px] leading-none tracking-[-0.02em] tabular-nums lg:text-[34px]" style={{ color: clock.playing ? "var(--b-warn)" : "var(--band-ink)" }}>
                {timecode(clock.t)}
              </span>
            </div>
            <p className="text-[12px] leading-snug text-band-ink-2">{pb.note}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
              <button type="button" className="band-btn is-primary" aria-pressed={clock.playing} onClick={clock.playing ? clock.pause : clock.play}>
                {clock.playing ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
                {clock.playing ? (pb.synced ? "Pause both" : "Pause") : pb.synced ? "Sync play both" : `Play ${pb.only === "after" ? "Run #02" : "Run #01"}`}
              </button>
              {jump && (
                <button
                  type="button"
                  className="band-btn"
                  onClick={() => {
                    clock.pause();
                    clock.seek(jump.atSec);
                  }}
                >
                  <span aria-hidden className="dot" style={{ color: "var(--b-fail)" }} />
                  Jump to failure
                  <span className="font-mono text-[12px] tabular-nums" style={{ color: "var(--b-fail)" }}>
                    {timecode(jump.atSec)}
                  </span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div role="radiogroup" aria-label="Playback speed" className="grid flex-1 grid-cols-2 gap-1.5">
                {[0.5, 1].map((r) => (
                  <button key={r} type="button" role="radio" aria-checked={clock.rate === r} className="band-btn h-10! px-3!" onClick={() => clock.setRate(r)}>
                    {r}×
                  </button>
                ))}
              </div>
              <button type="button" className="band-btn h-10! px-3!" onClick={() => clock.seek(0)} aria-label={pb.synced ? "Rewind both to zero" : "Rewind to zero"}>
                <RotateCcw size={14} aria-hidden />
              </button>
            </div>
          </>
        ) : (
          <div className="grid gap-1.5 text-[13px] leading-snug text-band-ink-2">
            <span className="label text-band-ink-2!">Playback off</span>
            <p>
              {!before?.verdict && !after?.verdict
                ? "No recording yet."
                : before?.clipUrl || after?.clipUrl
                  ? "The recording could not be loaded in this browser."
                  : "The recordings are not public. Only the buyer who paid can unlock them, under My orders on the order page. The verdicts and timestamps are public."}
            </p>
          </div>
        )}
      </div>

      <div className="min-w-0">
        <PhoneViewport
          run={after}
          runLabel={after?.label ?? "RUN #02"}
          role={story.run2.role}
          roleShort={story.run2.short}
          tone={story.run2.tone}
          source={pb.after}
          replay={isSample ? "pass" : null}
          t={clock.t}
          playing={clock.playing}
          rate={clock.rate}
          onSeek={clock.seek}
          onClipError={markFailed("after")}
          emptyText={story.run2.role}
        />
      </div>
    </section>
  );
}
