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
