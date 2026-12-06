"use client";

import { ArrowRight, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BenchCase, BenchRun } from "@/lib/bench-model";
import { benchPlayback, type RunSide, type RunSource } from "@/lib/bench-playback";
import { benchStory } from "@/lib/bench-story";
import { timecode } from "@/lib/format";

import { CheckoutReplay } from "./CheckoutReplay";
import { runName, Slate, slateMark, SyncedVideo } from "./Slate";
import { useLockstepClock } from "./use-lockstep-clock";

/**
 * Run #01 and Run #02 as two slates. Everything it may offer comes from
 * benchPlayback() and benchStory(): frames and playback only for playable runs
 * (a loaded clip, or the sample's scripted replay), and "Compare at <timecode>"
 * only when both runs are playable. Nothing autoplays.
 */
export function SlateBench({ benchCase }: { benchCase: BenchCase }) {
  const { before, after } = benchCase;
  const isSample = benchCase.source === "preview";
  const [failed, setFailed] = useState<Partial<Record<RunSide, boolean>>>({});
  const pb = benchPlayback({ benchCase, failed });
  const story = benchStory(benchCase);
  const clock = useLockstepClock(pb.duration);
  const [wiped, setWiped] = useState(false);
  const [travel, setTravel] = useState(false);
  const travelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { playing, pause } = clock;
  useEffect(() => {
    if (!pb.canPlay && playing) pause();
  }, [pb.canPlay, playing, pause]);
  useEffect(() => () => {
    if (travelTimer.current) clearTimeout(travelTimer.current);
  }, []);

  const markFailed = (side: RunSide) => () => setFailed((f) => (f[side] ? f : { ...f, [side]: true }));
  const local = (run: BenchRun | null) => Math.min(clock.t, run?.durationSec ?? 0);

  function frame(side: RunSide, run: BenchRun | null, source: RunSource) {
    if (!run) return undefined;
    if (source === "video" && run.clipUrl) return <SyncedVideo src={run.clipUrl} t={local(run)} playing={clock.playing && clock.t < run.durationSec} rate={clock.rate} onError={markFailed(side)} />;
    if (source === "replay") return <CheckoutReplay variant={side === "before" ? "fail" : "pass"} t={local(run)} />;
    return undefined;
  }

  const compareAt = pb.jumpToFailure?.atSec ?? slateMark(before)?.atSec ?? 0;
  function compare() {
    clock.pause();
    setTravel(true);
    clock.seek(compareAt);
    setWiped((w) => !w);
    if (travelTimer.current) clearTimeout(travelTimer.current);
    travelTimer.current = setTimeout(() => setTravel(false), 650);
  }
  const seek = (t: number) => {
    setTravel(false);
    clock.seek(t);
  };

  const slate = (side: RunSide, withFrame: boolean, className = "") => {
    const run = side === "before" ? before : after;
    const source = side === "before" ? pb.before : pb.after;
    const playable = source !== "none";
    return (
      <Slate
        run={run}
        name={runName(run?.label, side === "before" ? "Run #01" : "Run #02")}
        story={side === "before" ? story.run1 : story.run2}
        isSample={isSample}
        frame={withFrame && playable ? frame(side, run, source) : undefined}
        t={playable ? local(run) : null}
        onSeek={playable ? seek : undefined}
        travel={travel}
        clipFailed={Boolean(failed[side])}
        // Locked public runs have no clip to play: replay their timeline instead.
        animate={!playable && !isSample}
        className={className}
      />
    );
  };

  const transport = pb.canPlay && (
    <div className="btn-row">
      <button type="button" className="btn ghost btn-sm" aria-pressed={clock.playing} onClick={clock.playing ? clock.pause : clock.play}>
        {clock.playing ? <Pause className="ic" aria-hidden /> : <Play className="ic" aria-hidden />}
        {clock.playing ? "Pause" : pb.synced ? "Play both" : `Play ${pb.only === "after" ? "Run #02" : "Run #01"}`}
      </button>
      <button type="button" className="btn ghost btn-sm" onClick={() => seek(0)} aria-label="Rewind to zero">
        <RotateCcw className="ic" aria-hidden />
      </button>
      {pb.synced && (
        <button type="button" className="btn btn-sm" onClick={compare} aria-pressed={wiped}>
          {wiped ? `Back to Run #01 at ${timecode(compareAt)}` : `Compare at ${timecode(compareAt)}`}
        </button>
      )}
      <span className="font-mono text-[13px] text-ink-2 tabular-nums" aria-live="off">
        {timecode(clock.t)}
      </span>
    </div>
  );

  // Both playable: one stage, Run #02 wipes over Run #01 at the same timecode.
  if (pb.synced) {
    const endedAfter = after && clock.t > after.durationSec + 0.05;
    const endedBefore = before && clock.t > before.durationSec + 0.05;
    return (
      <div className="grid min-w-0 gap-4">
        <div className={`wipe-stage ${wiped ? "is-wiped" : ""}`} aria-live="polite">
          <div className="wipe-under" aria-hidden={wiped}>
            {slate("before", true)}
          </div>
          <div className="wipe-top" aria-hidden={!wiped}>
            {slate("after", true)}
          </div>
        </div>
        {transport}
        <p className="text-[14px] text-ink-2">
          {pb.note}.{" "}
          {wiped && endedAfter && after ? `Run #02's clip ends at ${timecode(after.durationSec)}; it shows its last frame.` : null}
          {!wiped && endedBefore && before ? `Run #01's clip ends at ${timecode(before.durationSec)}; it shows its last frame.` : null}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-ink-2">
          <span className="text-ink">Run #01 · {story.run1.role.replace(" @ ", " at ")}</span>
          <ArrowRight size={14} aria-label="then" />
          <span>{story.between}</span>
          <ArrowRight size={14} aria-label="then" />
          <span className="text-ink">Run #02 · {story.run2.role.replace(" @ ", " at ")}</span>
        </p>
      </div>
    );
  }

  // Public slates side by side; a single playable run gets its frame.
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
        {slate("before", pb.before !== "none")}
        {slate("after", pb.after !== "none")}
      </div>
      {transport}
      <p className="text-[14px] text-ink-2">
        {pb.canPlay ? `${pb.note}.` : !before?.verdict && !after?.verdict ? "No recording yet." : "The verdicts and timecodes are public. The recordings are not: only the buyer who paid can unlock them."}
        {" "}
        {story.between.replace(/^./, (c) => c.toUpperCase())}.
      </p>
    </div>
  );
}
