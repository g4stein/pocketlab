/**
 * GET /api/cases receipt labels with more than one retest: only the shown
 * retest's receipts are "RUN #02"; an earlier retest's receipts cannot satisfy
 * the Run #02 verdict steps. A revoke is a session event, never a payment.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isPaymentLine, publicLedger, releaseVerdict } from "@/lib/release-verdict";
import { listBenchCases } from "@/lib/server/bench";
import { emptyDatabase, type Database, type ReceiptEvent } from "@/lib/store";

import { hash, TESTER, WALLET } from "./helpers/chain-fakes";
import { BUYER, seedSubmittedCase } from "./helpers/flow-fixtures";

function payout(caseId: string, n: number, createdAt: string): ReceiptEvent {
  return {
    id: `rcpt_payout_${caseId}`,
    createdAt,
    kind: "payout_transfer",
    chainId: 42220,
    txHash: hash(n),
    from: WALLET,
    to: TESTER,
    token: "USDT",
    amount: "9000",
    attributionCodes: ["altana", "celo_66e4368ef8c6"],
    attributionVerified: true,
    caseId,
  };
}

/** case_1 (Run #01) with two retests: retest_a (earlier, paid out) and retest_b (latest, no payout yet). */
function twoRetests(): Database {
  const db = emptyDatabase();
  seedSubmittedCase(db);
  for (const [id, at] of [
    ["retest_a", "2026-11-30T13:00:00.000Z"],
    ["retest_b", "2026-11-30T14:00:00.000Z"],
  ] as const) {
    const { c, run, sub } = seedSubmittedCase(db, { caseId: id });
    c.retestOfCaseId = "case_1";
    c.createdAt = at;
    run.kind = "retest";
    run.createdAt = at;
    sub.createdAt = at;
    sub.verdict = "pass";
    sub.failure = undefined;
    db.receipts.find((r) => r.id === `rcpt_fund_${id}`)!.createdAt = at;
  }
  db.receipts.push(payout("retest_a", 0xa1, "2026-11-30T13:30:00.000Z"));
  db.receipts.push({
    id: "rcpt_revoke",
    createdAt: "2026-11-30T15:00:00.000Z",
    kind: "altana_session_revoked",
    chainId: 42220,
    txHash: hash(0xdead),
    from: WALLET,
    to: WALLET,
    attributionCodes: [],
    attributionVerified: null,
  } as ReceiptEvent);
  return db;
}

describe("bench receipts with two retests", () => {
  it("shows the latest retest as Run #02 and labels the earlier retest's receipts distinctly", () => {
    const [c] = listBenchCases(twoRetests());
    assert.equal(c.retestCaseId, "retest_b");
    const earlier = c.receipts.filter((l) => l.caseId === "retest_a");
    assert.ok(earlier.length >= 2, "funding and payout of the earlier retest");
    for (const l of earlier) {
      assert.equal(l.run, "EARLIER RETEST");
      assert.doesNotMatch(l.step, /RUN #02/);
    }
    assert.ok(c.receipts.filter((l) => l.caseId === "retest_b").every((l) => l.run === "RUN #02"));
    assert.ok(c.receipts.filter((l) => l.caseId === "case_1").every((l) => l.run === "RUN #01"));
    assert.equal(new Set(c.receipts.map((l) => l.id)).size, c.receipts.length, "no duplicate lines");
  });

  it("the earlier retest's payout cannot satisfy the Run #02 payout step", () => {
    const [c] = listBenchCases(twoRetests());
    const v = releaseVerdict(c);
    assert.equal(v.steps.find((s) => s.key === "order2")?.status, "verified");
    assert.equal(v.steps.find((s) => s.key === "pay2")?.status, "pending");
    assert.equal(v.steps.find((s) => s.key === "pay2")?.txHash, null);
    assert.equal(v.evidence, "INCOMPLETE");
  });

  it("keeps the revoke as a session event but never counts it as a payment", () => {
    const [c] = listBenchCases(twoRetests());
    const revoke = c.receipts.find((l) => l.kind === "altana_session_revoked");
    assert.ok(revoke, "revoke still listed");
    assert.equal(isPaymentLine(revoke), false);
    assert.ok(!publicLedger([c]).some((r) => r.kind === "altana_session_revoked"));
    assert.equal(c.requesterAgentAddress, BUYER);
  });
});
