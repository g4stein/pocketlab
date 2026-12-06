/**
 * Tester submission edge cases seen on a real phone: Submit tapped again after
 * success, a retry after a lost response, a closed job, and a local-currency
 * payout on a reward below Textile's 1 USD₮ minimum. Pure store logic.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { closedJobMessage, localPayoutAllowed, LOCAL_PAYOUT_MIN_USDT_ATOMIC } from "@/lib/payout-rules";
import { checkJob, checkPayoutToken, findRepeatSubmission } from "@/lib/server/submissions";
import { emptyDatabase } from "@/lib/store";
import { markAtClipEnd, verdictLine } from "@/lib/tester-desk";
import { MIN_SELL_USDT_ATOMIC } from "@/lib/textile-fx";
import { timecode } from "@/lib/format";

import { seedSubmittedCase } from "./helpers/flow-fixtures";

function db(reward?: string) {
  const d = emptyDatabase();
  const { c, sub } = seedSubmittedCase(d);
  if (reward) c.rewardUsdt = reward;
  return { d, c, sub };
}

describe("Submit tapped again, or retried after a lost response", () => {
  it("the same clip on the same job finds the stored submission (receipt, nothing new stored)", () => {
    const { d, sub } = db();
    const hit = findRepeatSubmission(d, { jobId: "case_1", clipSha256: sub.clipSha256 });
    assert.equal(hit?.submission.id, sub.id);
    assert.equal(d.submissions.length, 1);
  });

  it("a different clip on a closed job is not a repeat: it gets the plain 'job closed' message", () => {
    const { d } = db();
    assert.equal(findRepeatSubmission(d, { jobId: "case_1", clipSha256: "b".repeat(64) }), null);
    const job = checkJob(d, "case_1");
    assert.ok(!job.ok && job.status === 409);
    assert.match(!job.ok ? job.message : "", /already has a recording and is waiting for the buyer/);
    assert.ok(!/case_1/.test(!job.ok ? job.message : ""), "no raw case id in the tester's message");
  });

  it("every closed status reads as a sentence", () => {
    for (const st of ["submitted", "accepted", "paid", "cancelled"]) assert.match(closedJobMessage(st), /Pick another open job\./);
  });
});

describe("local-currency payouts need at least 1 USD₮", () => {
  it("matches Textile FX's own minimum", () => {
    assert.equal(LOCAL_PAYOUT_MIN_USDT_ATOMIC, MIN_SELL_USDT_ATOMIC);
  });

  it("a 0.009 USD₮ job refuses cNGN before the upload is stored; USD₮ is fine", () => {
    const { d, c } = db("9000");
    c.status = "open";
    assert.equal(localPayoutAllowed("9000"), false);
    assert.equal(checkPayoutToken(d, { jobId: "case_1", payoutToken: "cNGN" }).ok, false);
    assert.equal(checkPayoutToken(d, { jobId: "case_1", payoutToken: "USDT" }).ok, true);
  });

  it("a 1 USD₮ job may pay out in a local currency", () => {
    const { d } = db("1000000");
    assert.equal(checkPayoutToken(d, { jobId: "case_1", payoutToken: "wBRL" }).ok, true);
  });
});

describe("tester receipt wording", () => {
  it("says what happened instead of a bare 'fail'", () => {
    assert.equal(verdictLine("fail", { atSec: 8.4, label: "Pay button hidden" }, timecode), `Bug found at ${timecode(8.4)} · Pay button hidden`);
    assert.equal(verdictLine("pass", null, timecode), "Passed: the task worked");
    assert.match(verdictLine("blocked", null, timecode), /^Blocked/);
  });

  it("flags a failure marked on the clip's last moment", () => {
    assert.equal(markAtClipEnd(42, 42), true);
    assert.equal(markAtClipEnd(8.4, 42), false);
    assert.equal(markAtClipEnd(0.5, null), false);
  });
});
