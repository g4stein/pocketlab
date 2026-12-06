/** Release verdict rules: the test outcome is separate from the evidence; evidence is complete only with proof for every step. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BenchCase, BenchReceiptLine, BenchRun, ReceiptKind } from "@/lib/bench-model";
import { featuredCase, fundingOrigin, publicLedger, releaseVerdict } from "@/lib/release-verdict";
import { ReceiptEventSchema } from "@/lib/store";

const TEAM_BUYER = "0x234dd71B775F8072cE5437879CB6ed1b83245c4a";
const TEAM_TESTER = "0x610cEDff3B69074F135282D22F78D4D80BBE0C12";
const OUTSIDE = "0x7777777777777777777777777777777777777777";
const h = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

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

function line(kind: ReceiptKind, runLabel: "RUN #01" | "RUN #02" | "EARLIER RETEST", n: number, over: Partial<BenchReceiptLine> = {}): BenchReceiptLine {
  return { id: `r${n}`, kind, run: runLabel, step: kind, title: kind, txHash: h(n), attributionVerified: kind === "payout_transfer" ? true : null, attributionCodes: [], status: "settled", rampUrl: null, to: kind === "payout_transfer" ? TEAM_TESTER : null, createdAt: `2026-12-0${n % 9}T00:00:00Z`, ...over };
}

function benchCase(over: Partial<BenchCase> = {}): BenchCase {
  return {
    id: "case_1",
    source: "store",
    fundedOnchain: true,
    title: "Pay button visible",
    requesterName: null,
    requesterAgentAddress: TEAM_BUYER,
    retestCaseId: null,
    releaseUrl: "https://example.app",
    task: "Tap pay",
    device: { platform: "android", viewport: "360x800", network: "4g" },
    rewardUsdt: "9000",
    status: "paid",
    before: run(),
    after: null,
    receipts: [line("x402_payment_received", "RUN #01", 1), line("x402_unlock_received", "RUN #01", 2), line("payout_transfer", "RUN #01", 3)],
    createdAt: null,
    ...over,
  };
}

const fixed = () =>
  benchCase({
    retestCaseId: "case_2",
    before: run({ verdict: "fail", failure: { atSec: 8.4, label: "locked" }, passAtSec: null }),
    after: run({ id: "run2", label: "RUN #02", kind: "retest", tester: { verifiedHuman: true, sameHumanAsRun01: true } }),
    receipts: [
      line("x402_payment_received", "RUN #01", 1),
      line("x402_unlock_received", "RUN #01", 2),
      line("payout_transfer", "RUN #01", 3),
      line("x402_payment_received", "RUN #02", 4),
      line("x402_unlock_received", "RUN #02", 5),
      line("payout_transfer", "RUN #02", 6),
    ],
  });

const status = (v: ReturnType<typeof releaseVerdict>, key: string) => v.steps.find((s) => s.key === key)?.status;

describe("releaseVerdict", () => {
  it("fail → same-person retest pass is FIXED with complete evidence", () => {
    const v = releaseVerdict(fixed());
    assert.equal(v.outcome, "FIXED");
    assert.equal(v.evidence, "VERIFIED");
    assert.match(v.headline, /^Failed, fixed, passed on the retest by the same person/);
    assert.match(v.headline, /00:08\.4/);
    assert.deepEqual(v.missing, []);
    assert.deepEqual(
      v.steps.map((s) => [s.key, s.status]),
      [
        ["order1", "verified"],
        ["run1", "verified"],
        ["human1", "verified"],
        ["unlock1", "verified"],
        ["pay1", "verified"],
        ["order2", "verified"],
        ["run2", "verified"],
        ["human2", "verified"],
        ["same", "verified"],
        ["unlock2", "verified"],
        ["pay2", "verified"],
      ],
    );
    assert.equal(v.steps.find((s) => s.key === "run1")?.result, "fail");
    assert.equal(v.steps.find((s) => s.key === "run2")?.result, "pass");
  });

  it("a failing run with no retest is BLOCKED", () => {
    const v = releaseVerdict(benchCase({ before: run({ verdict: "blocked", failure: { atSec: 3, label: "x" }, passAtSec: null }) }));
    assert.equal(v.outcome, "BLOCKED");
    assert.equal(v.evidence, "VERIFIED");
  });

  it("no recording yet is NO_RESULT with incomplete evidence", () => {
    const v = releaseVerdict(benchCase({ before: null }));
    assert.equal(v.outcome, "NO_RESULT");
    assert.equal(v.evidence, "INCOMPLETE");
    assert.equal(status(v, "run1"), "pending");
  });

  it("the live pass → pass case reads PASS, team wallets, and never 'fixed'", () => {
    const c = fixed();
    c.before = run();
    const v = releaseVerdict(c);
    assert.equal(v.outcome, "PASS");
    assert.equal(v.headline, "Passed both runs");
    assert.doesNotMatch(v.headline, /fixed/i);
    assert.equal(v.origin, "team");
  });

  it("a pass with no unlock and no payout yet is outcome PASS, evidence INCOMPLETE", () => {
    const v = releaseVerdict(benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1)] }));
    assert.equal(v.outcome, "PASS");
    assert.equal(v.evidence, "INCOMPLETE");
    assert.equal(status(v, "unlock1"), "pending");
    assert.equal(status(v, "pay1"), "pending");
    assert.equal(v.missing.length, 2);
  });

  it("x402 steps are verified by the settled tx and carry no tag chip", () => {
    const v = releaseVerdict(benchCase());
    for (const key of ["order1", "unlock1"]) {
      const s = v.steps.find((x) => x.key === key)!;
      assert.equal(s.status, "verified", key);
      assert.equal(s.tagged, undefined, `${key} must not show a tag chip`);
      assert.match(s.detail, /registered PayTo; x402 settlements carry no per-transaction tag/);
    }
  });

  it("a payout with an unchecked tag is unknown, an untagged one is missing; both keep the evidence incomplete", () => {
    const unchecked = releaseVerdict(benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("x402_unlock_received", "RUN #01", 2), line("payout_transfer", "RUN #01", 3, { attributionVerified: null })] }));
    assert.equal(status(unchecked, "pay1"), "unknown");
    assert.equal(unchecked.steps.find((s) => s.key === "pay1")?.tagged, null);
    assert.match(unchecked.steps.find((s) => s.key === "pay1")!.detail, /tag not checked/);
    assert.equal(unchecked.evidence, "INCOMPLETE");
    assert.equal(unchecked.outcome, "PASS");

    const untagged = releaseVerdict(benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("x402_unlock_received", "RUN #01", 2), line("payout_transfer", "RUN #01", 3, { attributionVerified: false })] }));
    assert.equal(status(untagged, "pay1"), "missing");
    assert.equal(untagged.evidence, "INCOMPLETE");
  });

  it("missing evidence is INCOMPLETE, never verified", () => {
    const cases: [string, BenchCase][] = [
      ["unfunded", benchCase({ fundedOnchain: false })],
      ["no order tx", benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1, { txHash: null }), line("x402_unlock_received", "RUN #01", 2), line("payout_transfer", "RUN #01", 3)] })],
      ["no recording", benchCase({ before: null })],
      ["no Self proof", benchCase({ before: run({ tester: { verifiedHuman: false, sameHumanAsRun01: null } }) })],
      ["different retester", (() => { const c = fixed(); c.after!.tester.sameHumanAsRun01 = false; return c; })()],
      ["retest unpaid", (() => { const c = fixed(); c.receipts = c.receipts.filter((r) => !(r.kind === "x402_payment_received" && r.run === "RUN #02")); return c; })()],
      ["untagged payout", benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("x402_unlock_received", "RUN #01", 2), line("payout_transfer", "RUN #01", 3, { attributionVerified: false })] })],
    ];
    for (const [name, c] of cases) {
      const v = releaseVerdict(c);
      assert.equal(v.evidence, "INCOMPLETE", name);
      assert.ok(v.missing.length > 0, name);
      assert.ok(v.steps.some((s) => s.status !== "verified"), name);
    }
  });

  it("a different person on the retest is refused and said in the headline", () => {
    const c = fixed();
    c.after!.tester.sameHumanAsRun01 = false;
    const v = releaseVerdict(c);
    assert.equal(status(v, "same"), "refused");
    assert.equal(v.outcome, "FIXED");
    assert.match(v.headline, /by a different person/);
  });

  it("a receipt labelled RUN #02 but recorded on another retest case does not satisfy Run #02", () => {
    const c = fixed();
    c.retestCaseId = "case_3";
    c.receipts = c.receipts.map((r) => (r.run === "RUN #02" ? { ...r, caseId: "case_2" } : r));
    const v = releaseVerdict(c);
    assert.equal(status(v, "order2"), "missing");
    assert.equal(status(v, "pay2"), "pending");
    assert.equal(v.evidence, "INCOMPLETE");
  });

  it("an earlier retest's receipts never fill the Run #02 steps", () => {
    const c = fixed();
    c.receipts = c.receipts.map((r) => (r.run === "RUN #02" ? { ...r, run: "EARLIER RETEST" as const } : r));
    const v = releaseVerdict(c);
    assert.equal(status(v, "order2"), "missing");
    assert.equal(status(v, "unlock2"), "pending");
    assert.equal(status(v, "pay2"), "pending");
  });

  it("an Altana revoke is never a payment step", () => {
    const revoke = line("altana_session_revoked", "RUN #01", 9, { step: "ALTANA · REVOKE", title: "Session key revoked" });
    const c = benchCase({ receipts: [revoke] });
    const v = releaseVerdict(c);
    assert.equal(status(v, "order1"), "missing");
    assert.equal(status(v, "unlock1"), "pending");
    assert.equal(status(v, "pay1"), "pending");
  });

  it("origin: team only with a team buyer and team payees; outside otherwise; unknown when an address is missing", () => {
    assert.equal(releaseVerdict(benchCase()).origin, "team");
    assert.equal(releaseVerdict(benchCase({ requesterAgentAddress: OUTSIDE })).origin, "outside");
    // A team wallet paid, an outside tester was paid: team-funded, never "outside" (that would read as traction).
    assert.equal(releaseVerdict(benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("payout_transfer", "RUN #01", 3, { to: OUTSIDE })] })).origin, "team_funded");
    assert.equal(releaseVerdict(benchCase({ requesterAgentAddress: null })).origin, "unknown");
    assert.equal(releaseVerdict(benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("payout_transfer", "RUN #01", 3, { to: null })] })).origin, "unknown");
    assert.equal(fundingOrigin(undefined, []), "unknown");
  });
});

describe("publicLedger", () => {
  it("lists settled payments newest first with their funding origin", () => {
    const rows = publicLedger([benchCase(), benchCase({ id: "case_x", requesterAgentAddress: OUTSIDE, receipts: [line("x402_payment_received", "RUN #01", 8)] })]);
    assert.equal(rows[0].caseId, "case_x");
    assert.equal(rows[0].origin, "outside");
    assert.ok(rows.filter((r) => r.caseId === "case_1").every((r) => r.origin === "team"));
  });

  it("leaves out the Altana revoke and duplicate lines, and says unknown without a buyer", () => {
    const revoke = line("altana_session_revoked", "RUN #01", 9, { step: "ALTANA · REVOKE", title: "Session key revoked" });
    const c = benchCase({ requesterAgentAddress: null, receipts: [line("x402_payment_received", "RUN #01", 1), line("x402_payment_received", "RUN #01", 1), revoke] });
    const rows = publicLedger([c]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].origin, "unknown");
  });
});

describe("ReceiptKind", () => {
  it("matches the store's receipt kinds", () => {
    const storeKinds = [...ReceiptEventSchema.shape.kind.options].sort();
    const clientKinds: ReceiptKind[] = ["buy_call", "x402_payment_received", "x402_unlock_received", "x402_payment_sent", "payout_transfer", "textile_swap", "erc8004_register", "altana_wallet_created", "altana_session_granted", "altana_session_revoked", "altana_execute"];
    assert.deepEqual([...clientKinds].sort(), storeKinds);
  });
});

describe("featuredCase (home hero, bench and /verify open on it)", () => {
  const waiting = () =>
    benchCase({
      id: "case_new",
      status: "submitted",
      createdAt: "2026-12-06T15:00:00Z",
      before: run({ verdict: "fail", failure: { atSec: 42, label: "hidden" }, passAtSec: null, durationSec: 42 }),
      receipts: [line("x402_payment_received", "RUN #01", 7)],
    });

  it("a newer case still waiting for its buyer never replaces a complete proof", () => {
    const complete = { ...fixed(), createdAt: "2026-12-03T00:00:00Z" };
    assert.equal(featuredCase([waiting(), complete])?.id, complete.id);
  });

  it("with equal evidence the newest wins; nothing funded means nothing featured", () => {
    const a = benchCase({ id: "a", createdAt: "2026-12-01T00:00:00Z" });
    const b = benchCase({ id: "b", createdAt: "2026-12-02T00:00:00Z" });
    assert.equal(featuredCase([a, b])?.id, "b");
    assert.equal(featuredCase([benchCase({ fundedOnchain: false })]), null);
  });

  it("the waiting case stays listed and labelled team-funded when a team wallet paid", () => {
    const rows = publicLedger([waiting()]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].origin, "team");
  });
});
