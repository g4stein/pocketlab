/**
 * Pure UI rules behind the home bench and the tester desk: what the bench may
 * say about a case, when playback controls exist, and which job the tester
 * desk binds the recording form to.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BenchCase, BenchRun } from "@/lib/bench-model";
import { benchPlayback } from "@/lib/bench-playback";
import { benchStory } from "@/lib/bench-story";
import { CALIBRATION_PREVIEW } from "@/lib/preview-fixture";
import { switchNeedsConfirm, testerDeskView } from "@/lib/tester-desk";

function run(over: Partial<BenchRun> = {}): BenchRun {
  return {
    id: "run",
    label: "RUN #01",
    kind: "first_attempt",
    verdict: "pass",
    clipUrl: null,
    locked: true,
    durationSec: 12,
    failure: null,
    passAtSec: 12,
    device: { platform: "android", viewport: "360x800", network: "4g", model: "Pixel 7 · Android 14" },
    tester: { verifiedHuman: true, sameHumanAsRun01: null },
    ...over,
  };
}
const retest = (over: Partial<BenchRun> = {}) => run({ id: "run2", label: "RUN #02", kind: "retest", tester: { verifiedHuman: true, sameHumanAsRun01: true }, ...over });
const failing = (over: Partial<BenchRun> = {}) => run({ verdict: "fail", failure: { atSec: 8.4, label: "x" }, passAtSec: null, ...over });

function storeCase(over: Partial<BenchCase> = {}): BenchCase {
  return {
    id: "case_1",
    source: "store",
    fundedOnchain: true,
    title: "t",
    requesterName: null,
    requesterAgentAddress: null,
    retestCaseId: null,
    releaseUrl: "https://example.app",
    task: "Tap pay",
    device: { platform: "android", viewport: "360x800", network: "4g" },
    rewardUsdt: "9000",
    status: "paid",
    before: run(),
    after: null,
    receipts: [],
    createdAt: null,
    ...over,
  };
}

const allText = (s: ReturnType<typeof benchStory>) => [s.headline, s.person, s.between, s.run1.role, s.run1.short, s.run2.role, s.run2.short].join(" | ");

describe("benchStory", () => {
  it("pass → pass says 'Passed both runs' and never 'fixed' or 'same phone'", () => {
    const s = benchStory({ before: run(), after: retest(), retestCaseId: "case_2" });
    assert.equal(s.kind, "passed_both");
    assert.equal(s.headline, "Passed both runs");
    assert.doesNotMatch(allText(s), /fix/i);
    assert.doesNotMatch(allText(s), /same phone/i);
    assert.equal(s.run1.tone, "pass", "a passing Run #01 is not painted as a failure");
  });

  it("fail → pass by the same person is 'Failed, fixed, passed on the retest by the same person'", () => {
    const s = benchStory({ before: failing(), after: retest(), retestCaseId: "case_2" });
    assert.equal(s.kind, "fixed");
    assert.equal(s.headline, "Failed, fixed, passed on the retest by the same person");
    assert.doesNotMatch(allText(s), /same phone/i);
  });

  it("a retest by a different person, or with no check, says so", () => {
    const diff = benchStory({ before: failing(), after: retest({ tester: { verifiedHuman: true, sameHumanAsRun01: false } }), retestCaseId: "case_2" });
    assert.match(diff.headline, /by a different person/);
    assert.match(diff.person ?? "", /different person/);
    const passDiff = benchStory({ before: run(), after: retest({ tester: { verifiedHuman: true, sameHumanAsRun01: false } }), retestCaseId: "case_2" });
    assert.equal(passDiff.headline, "Passed both runs · retest by a different person");
    const unknown = benchStory({ before: run(), after: retest({ tester: { verifiedHuman: true, sameHumanAsRun01: null } }), retestCaseId: "case_2" });
    assert.match(unknown.headline, /same person not confirmed/);
  });

  it("one run only: 'Failed on Run #01' / 'Passed on Run #01', no 'fixed'", () => {
    const f = benchStory({ before: failing(), after: null, retestCaseId: null });
    assert.equal(f.headline, "Failed on Run #01");
    assert.equal(f.between, "no retest ordered");
    const p = benchStory({ before: run(), after: null, retestCaseId: null });
    assert.equal(p.headline, "Passed on Run #01");
    for (const s of [f, p]) assert.doesNotMatch(allText(s), /fix/i);
  });

  it("never says 'fixed' unless Run #01 failed and Run #02 passed", () => {
    const combos: [BenchRun | null, BenchRun | null][] = [
      [run(), retest()],
      [run(), retest({ verdict: "fail", failure: { atSec: 2, label: "x" }, passAtSec: null })],
      [failing(), retest({ verdict: "fail", failure: { atSec: 2, label: "x" }, passAtSec: null })],
      [failing(), null],
      [failing(), retest({ verdict: null })],
      [null, null],
    ];
    for (const [before, after] of combos) assert.doesNotMatch(benchStory({ before, after, retestCaseId: after ? "c2" : null }).headline, /fixed/i);
  });
});

describe("benchPlayback", () => {
  it("no playable source: controls off, no jump to failure", () => {
    const pb = benchPlayback({ benchCase: storeCase({ before: failing(), after: retest() }) });
    assert.equal(pb.canPlay, false);
    assert.equal(pb.synced, false);
    assert.equal(pb.jumpToFailure, null, "a failure timestamp alone is not enough");
    assert.equal(pb.before, "none");
    assert.equal(pb.after, "none");
  });

  it("one playable run: says which one, not a synced comparison", () => {
    const pb = benchPlayback({ benchCase: storeCase({ before: run(), after: retest({ clipUrl: "https://x.test/b.mp4", locked: false }) }) });
    assert.equal(pb.canPlay, true);
    assert.equal(pb.synced, false);
    assert.equal(pb.only, "after");
    assert.match(pb.note, /Only Run #02/);
    assert.match(pb.note, /not a synced comparison/);
  });

  it("a clip that fails to load is unplayable", () => {
    const pb = benchPlayback({ benchCase: storeCase({ before: failing({ clipUrl: "https://x.test/a.mp4", locked: false }) }), failed: { before: true } });
    assert.equal(pb.canPlay, false);
    assert.equal(pb.jumpToFailure, null);
  });

  it("jump to failure only with a failure timestamp and a playable source", () => {
    const playableFail = benchPlayback({ benchCase: storeCase({ before: failing({ clipUrl: "https://x.test/a.mp4", locked: false }) }) });
    assert.deepEqual(playableFail.jumpToFailure, { side: "before", atSec: 8.4 });
    const playablePass = benchPlayback({ benchCase: storeCase({ before: run({ clipUrl: "https://x.test/a.mp4", locked: false }) }) });
    assert.equal(playablePass.jumpToFailure, null);
  });

  it("the sample case plays its scripted replay on both phones", () => {
    const pb = benchPlayback({ benchCase: CALIBRATION_PREVIEW });
    assert.equal(pb.synced, true);
    assert.equal(pb.before, "replay");
    assert.ok(pb.jumpToFailure);
  });

  it("the live pass → pass case (both locked) has no playback", () => {
    const pb = benchPlayback({ benchCase: storeCase({ before: run(), after: retest(), retestCaseId: "case_2" }) });
    assert.equal(pb.canPlay, false);
  });
});

describe("testerDeskView", () => {
  const open = storeCase({ id: "job_1", status: "open" });
  const base = { cases: [] as BenchCase[], loading: false, error: null as string | null, selectedId: null as string | null, practice: false };

  it("loading, error and no-jobs are distinct states with no job bound", () => {
    assert.equal(testerDeskView({ ...base, loading: true }).state, "loading");
    const err = testerDeskView({ ...base, error: "HTTP 500" });
    assert.equal(err.state, "error");
    assert.equal(err.job, null, "the sample is never substituted on error");
    const none = testerDeskView({ ...base, cases: [storeCase({ status: "paid" })] });
    assert.equal(none.state, "no_jobs");
    assert.equal(none.job, null, "the sample is opt-in");
  });

  it("practice selects the sample only when there is no paid job", () => {
    const v = testerDeskView({ ...base, practice: true });
    assert.equal(v.state, "no_jobs");
    assert.equal(v.isPractice, true);
    assert.equal(v.job?.source, "preview");
    assert.equal(testerDeskView({ ...base, practice: true, error: "boom" }).job, null);
  });

  it("paid jobs never include the sample, and practice is ignored while jobs are open", () => {
    const v = testerDeskView({ ...base, cases: [open, CALIBRATION_PREVIEW], practice: true });
    assert.equal(v.state, "jobs");
    assert.deepEqual(v.jobs.map((j) => j.id), ["job_1"]);
    assert.equal(v.job?.id, "job_1");
    assert.equal(v.isPractice, false);
  });

  it("asks before dropping a picked, unsubmitted recording", () => {
    assert.equal(switchNeedsConfirm(true, false), true);
    assert.equal(switchNeedsConfirm(true, true), false);
    assert.equal(switchNeedsConfirm(false, false), false);
  });
});

describe("tester clip that Android stopped letting the page read", () => {
  it("recognises Chrome's NotReadableError and gives a fix the tester can act on", async () => {
    const { clipReadErrorMessage, isUnreadableFileError } = await import("@/lib/tester-desk");
    const chrome = new DOMException("The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.", "NotReadableError");
    assert.equal(isUnreadableFileError(chrome), true);
    assert.equal(isUnreadableFileError(new DOMException("gone", "NotFoundError")), true);
    assert.equal(isUnreadableFileError(new TypeError("Failed to fetch")), false);
    assert.match(clipReadErrorMessage(chrome), /Pick the recording again/);
    assert.ok(!/permission problems/.test(clipReadErrorMessage(chrome)), "never shows Chrome's raw text");
  });

  it("the tester page reads the clip once at pick time and uploads that copy", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/tester/TesterDesk.tsx", "utf8");
    assert.match(src, /await file\.arrayBuffer\(\)/);
    assert.match(src, /const clipSha256 = clip\.sha256;/);
    assert.ok(!/sha256Hex\(clip\.file\)/.test(src), "no second read of the picked file at submit time");
  });
});
