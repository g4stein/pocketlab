/**
 * What the tester desk shows, from the cases API state. Client-safe and pure.
 *
 * Paid jobs come only from the store. The sample job is never mixed into the
 * job list and never substituted when the API fails: it appears only after the
 * tester opts in to practice while no paid job is open.
 */
import type { BenchCase } from "@/lib/bench-model";
import { CALIBRATION_PREVIEW } from "@/lib/preview-fixture";

export type DeskState = "loading" | "error" | "no_jobs" | "jobs";

export interface DeskInput {
  cases: readonly BenchCase[];
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  /** The tester pressed "Practice with a sample job (not paid)". */
  practice: boolean;
}

export interface DeskView {
  state: DeskState;
  /** Open store jobs. Never contains the sample. */
  jobs: BenchCase[];
  /** The job the recording form is bound to, or null when none is selected. */
  job: BenchCase | null;
  isPractice: boolean;
}

/** Plain label for the sample job wherever it shows. */
export const PRACTICE_LABEL = "Practice · not paid";

export const isOpenJob = (c: BenchCase) => c.source === "store" && c.status === "open";

export function testerDeskView({ cases, loading, error, selectedId, practice }: DeskInput): DeskView {
  const jobs = cases.filter(isOpenJob);
  if (jobs.length > 0) return { state: "jobs", jobs, job: jobs.find((j) => j.id === selectedId) ?? jobs[0], isPractice: false };
  // A refresh in flight keeps what is on screen; a first load has nothing yet.
  if (loading) return { state: "loading", jobs, job: null, isPractice: false };
  if (error) return { state: "error", jobs, job: null, isPractice: false };
  return { state: "no_jobs", jobs, job: practice ? CALIBRATION_PREVIEW : null, isPractice: practice };
}

/** True when switching jobs would throw away a recording that was picked but not submitted. */
export function switchNeedsConfirm(hasClip: boolean, submitted: boolean): boolean {
  return hasClip && !submitted;
}

/** Chrome's errors when a picked file can no longer be read (Android withdrew the page's access). */
export function isUnreadableFileError(err: unknown): boolean {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  const message = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : "";
  return name === "NotReadableError" || name === "NotFoundError" || /could not be read|permission problems/i.test(message);
}

/**
 * Android can withdraw a page's access to a picked file later (the tester switches to
 * Self, a wallet or the recorder; the clip came from Google Photos or a cloud copy).
 * Chrome then throws NotReadableError. Reading the bytes once, right after the pick,
 * and uploading that in-memory copy avoids it.
 */
export function clipReadErrorMessage(err: unknown): string {
  if (isUnreadableFileError(err)) {
    return "Your phone stopped this page from reading the video. Pick the recording again from Files or Gallery. Use a copy saved on the phone, not one still in Google Photos or the cloud, and keep this tab open while it uploads.";
  }
  return "This video could not be read. Pick the recording again.";
}

/** The tester's receipt line for a verdict: "Bug found at 00:08.4 · Pay button hidden" or "Passed". */
export function verdictLine(verdict: string, failure: { atSec: number; label: string } | null | undefined, timecode: (s: number) => string): string {
  if (verdict === "pass") return "Passed: the task worked";
  const what = verdict === "blocked" ? "Blocked" : "Bug found";
  return failure ? `${what} at ${timecode(failure.atSec)} · ${failure.label}` : what;
}

/** True when the failure mark sits on the clip's last moment (often an unmoved playhead, worth a second look). */
export function markAtClipEnd(failAt: number, durationSec: number | null): boolean {
  return durationSec !== null && durationSec > 1 && failAt >= durationSec - 0.3;
}
