/**
 * What the diff bench may say about a case, derived only from its evidence.
 * Client-safe and pure, so the home bench, the verifier and the tests share
 * the same wording.
 *
 * Rules:
 *   - "fixed" only when Run #01 failed (or was blocked) and Run #02 passed.
 *   - Self proves the same human, not the same handset: never "same phone".
 *   - A retest by a different person, or with no same-person check, says so.
 */
import type { BenchCase, BenchRun } from "@/lib/bench-model";
import { timecode } from "@/lib/format";

export type StoryKind =
  | "no_result"
  | "fixed"
  | "passed_both"
  | "failed_both"
  | "regressed"
  | "failed_once"
  | "passed_once";

export type RunTone = "fail" | "pass" | "idle";

export interface RunStoryLabel {
  /** Header line beside the phone, e.g. "Failed @ 00:08.4". */
  role: string;
  /** Compact version for phones. */
  short: string;
  tone: RunTone;
}

export interface BenchStoryText {
  kind: StoryKind;
  /** One-line verdict for the bench heading. */
  headline: string;
  /** Who recorded the retest, when there is one. Null without a recorded retest. */
  person: string | null;
  /** The step between the two runs, e.g. "retest ordered · awaiting the run". */
  between: string;
  run1: RunStoryLabel;
  run2: RunStoryLabel;
}

/** Where the device line comes from: the tester's browser, not a verified handset. */
export const DEVICE_SOURCE_NOTE = "as reported by the tester's browser";

const isFail = (r: BenchRun | null | undefined) => r?.verdict === "fail" || r?.verdict === "blocked";
const isPass = (r: BenchRun | null | undefined) => r?.verdict === "pass";
const failWord = (r: BenchRun) => (r.verdict === "blocked" ? "Blocked" : "Failed");

function runLabel(run: BenchRun | null, emptyRole: string, emptyShort: string): RunStoryLabel {
  if (!run) return { role: emptyRole, short: emptyShort, tone: "idle" };
  if (isFail(run)) {
    const at = run.failure ? timecode(run.failure.atSec) : null;
    return { role: at ? `${failWord(run)} @ ${at}` : failWord(run), short: at ? `Fail ${at}` : "Fail", tone: "fail" };
  }
  if (isPass(run)) {
    const at = run.passAtSec ?? (run.durationSec > 0 ? run.durationSec : null);
    return { role: at !== null ? `Passed @ ${timecode(at)}` : "Passed", short: at !== null ? `Pass ${timecode(at)}` : "Pass", tone: "pass" };
  }
  return { role: "Recording in review", short: "In review", tone: "idle" };
}

/** Who recorded Run #02, in plain words. */
function personText(after: BenchRun): string {
  if (after.tester.sameHumanAsRun01 === true) return "Retest recorded by the same person (Self)";
  if (after.tester.sameHumanAsRun01 === false) return "Retest recorded by a different person";
  return "Same person not confirmed for the retest";
}

export function benchStory(c: Pick<BenchCase, "before" | "after" | "retestCaseId">): BenchStoryText {
  const before = c.before;
  const after = c.after?.verdict ? c.after : null;
  const retestOrdered = Boolean(c.retestCaseId || c.after);

  const run1 = runLabel(before, "No recording yet", "Awaiting");
  const run2 = c.after
    ? runLabel(c.after, "Retest ordered · no recording yet", "Awaiting")
    : retestOrdered
      ? { role: "Retest ordered · no recording yet", short: "Awaiting", tone: "idle" as const }
      : { role: "No retest ordered", short: "No retest", tone: "idle" as const };
  const between = after ? "retest recorded" : retestOrdered ? "retest ordered · awaiting the run" : "no retest ordered";
  const person = after ? personText(after) : null;

  if (!before || !before.verdict) return { kind: "no_result", headline: "No result yet: Run #01 has not been recorded", person, between, run1, run2 };

  if (after) {
    const same = after.tester.sameHumanAsRun01;
    const by = same === true ? "by the same person" : same === false ? "by a different person" : "(same person not confirmed)";
    if (isFail(before) && isPass(after)) {
      return { kind: "fixed", headline: `${failWord(before)}, fixed, passed on the retest ${by}`, person, between, run1, run2 };
    }
    if (isPass(before) && isPass(after)) {
      const suffix = same === true ? "" : same === false ? " · retest by a different person" : " · same person not confirmed";
      return { kind: "passed_both", headline: `Passed both runs${suffix}`, person, between, run1, run2 };
    }
    if (isFail(before) && isFail(after)) {
      return { kind: "failed_both", headline: `${failWord(before)} on Run #01 and again on the retest ${by}`, person, between, run1, run2 };
    }
    if (isPass(before) && isFail(after)) {
      return { kind: "regressed", headline: `Passed on Run #01, ${failWord(after).toLowerCase()} on the retest ${by}`, person, between, run1, run2 };
    }
  }

  if (isFail(before)) return { kind: "failed_once", headline: `${failWord(before)} on Run #01`, person, between, run1, run2 };
  if (isPass(before)) return { kind: "passed_once", headline: "Passed on Run #01", person, between, run1, run2 };
  return { kind: "no_result", headline: "No result yet: Run #01 is in review", person, between, run1, run2 };
}
