/**
 * Which bench controls may be offered for a case. Client-safe and pure.
 *
 * A run is playable only with a real source: a clip URL that has not failed to
 * load, or the scripted replay of the sample case. Locked clips (`clipUrl:
 * null`) are never playable on the public bench, so the clock, scrub bars and
 * "Jump to failure" stay off and nothing pretends to play.
 */
import type { BenchCase, BenchRun } from "@/lib/bench-model";

export type RunSource = "video" | "replay" | "none";
export type RunSide = "before" | "after";

export interface PlaybackInput {
  benchCase: Pick<BenchCase, "source" | "before" | "after">;
  /** Runs whose <video> fired `error`: treated as unplayable. */
  failed?: Partial<Record<RunSide, boolean>>;
}

export interface Playback {
  before: RunSource;
  after: RunSource;
  /** Play, speed and rewind are enabled. */
  canPlay: boolean;
  /** Both runs are playable, so the clock drives a real side-by-side comparison. */
  synced: boolean;
  /** Which run plays when only one does (null when both or none). */
  only: RunSide | null;
  /** One line for the transport, e.g. "Only Run #02 has a playable recording". */
  note: string;
  /** Set only when a run has a failure timestamp and a playable source. */
  jumpToFailure: { side: RunSide; atSec: number } | null;
  /** Master clock length: the longest playable run (min 1 s). */
  duration: number;
}

export function runSource(run: BenchRun | null, isSample: boolean, failed = false): RunSource {
  if (!run || !run.verdict) return "none";
  if (run.clipUrl && !failed) return "video";
  // The sample case has no clips: its scripted replay is the explicit source.
  if (isSample && !run.clipUrl) return "replay";
  return "none";
}

const LABEL: Record<RunSide, string> = { before: "Run #01", after: "Run #02" };

export function benchPlayback({ benchCase, failed = {} }: PlaybackInput): Playback {
  const isSample = benchCase.source === "preview";
  const before = runSource(benchCase.before, isSample, failed.before);
  const after = runSource(benchCase.after, isSample, failed.after);
  const playable = { before: before !== "none", after: after !== "none" };
  const canPlay = playable.before || playable.after;
  const synced = playable.before && playable.after;
  const only: RunSide | null = synced || !canPlay ? null : playable.before ? "before" : "after";

  const sides: RunSide[] = ["before", "after"];
  const jumpSide = sides.find((s) => playable[s] && benchCase[s]?.failure);
  const jumpToFailure = jumpSide ? { side: jumpSide, atSec: benchCase[jumpSide]!.failure!.atSec } : null;

  const duration = Math.max(1, ...sides.filter((s) => playable[s]).map((s) => benchCase[s]?.durationSec ?? 0));
  const note = synced
    ? isSample
      ? "Scripted sample replay · both runs on one clock"
      : "Both recordings on one clock"
    : only
      ? `Only ${LABEL[only]} has a playable recording · not a synced comparison`
      : "No playable recording · controls are off";

  return { before, after, canPlay, synced, only, note, jumpToFailure, duration };
}
