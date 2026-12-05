/** Release verdict rules: green only with evidence, UNVERIFIED otherwise. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BenchCase, BenchReceiptLine, BenchRun, ReceiptKind } from "@/lib/bench-model";
import { publicLedger, releaseVerdict } from "@/lib/release-verdict";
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

function line(kind: ReceiptKind, runLabel: "RUN #01" | "RUN #02", n: number, over: Partial<BenchReceiptLine> = {}): BenchReceiptLine {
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

describe("releaseVerdict", () => {
  it("fail → same-person retest pass is FIXED, with every step green", () => {
    const v = releaseVerdict(fixed());
    assert.equal(v.state, "FIXED");
    assert.match(v.headline, /00:08\.4/);
    assert.deepEqual(v.missing, []);
    assert.deepEqual(
      v.steps.map((s) => s.status),
      ["ok", "fail", "ok", "ok", "ok", "ok", "ok", "ok", "ok", "ok"],
    );
  });

  it("a failing run with no retest is BLOCKED", () => {
    const v = releaseVerdict(benchCase({ before: run({ verdict: "blocked", failure: { atSec: 3, label: "x" }, passAtSec: null }) }));
    assert.equal(v.state, "BLOCKED");
  });

  it("the live pass → pass case reads PASS and team-run", () => {
    const c = fixed();
    c.before = run();
    const v = releaseVerdict(c);
    assert.equal(v.state, "PASS");
    assert.equal(v.origin, "team");
  });

  it("missing evidence is UNVERIFIED, never green", () => {
    const cases: [string, BenchCase][] = [
      ["unfunded", benchCase({ fundedOnchain: false })],
      ["no order tx", benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1, { txHash: null })] })],
      ["no recording", benchCase({ before: null })],
      ["no Self proof", benchCase({ before: run({ tester: { verifiedHuman: false, sameHumanAsRun01: null } }) })],
      ["different retester", (() => { const c = fixed(); c.after!.tester.sameHumanAsRun01 = false; return c; })()],
      ["retest unpaid", (() => { const c = fixed(); c.receipts = c.receipts.filter((r) => !(r.kind === "x402_payment_received" && r.run === "RUN #02")); return c; })()],
      ["untagged payout", benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("payout_transfer", "RUN #01", 3, { attributionVerified: false })] })],
    ];
    for (const [name, c] of cases) {
      const v = releaseVerdict(c);
      assert.equal(v.state, "UNVERIFIED", name);
      assert.ok(v.missing.length > 0, name);
    }
  });

  it("an outside buyer or an outside tester makes the case independent", () => {
    assert.equal(releaseVerdict(benchCase({ requesterAgentAddress: OUTSIDE })).origin, "independent");
    assert.equal(releaseVerdict(benchCase({ receipts: [line("x402_payment_received", "RUN #01", 1), line("payout_transfer", "RUN #01", 3, { to: OUTSIDE })] })).origin, "independent");
  });
});

describe("publicLedger", () => {
  it("lists settled receipts newest first and labels team wallets", () => {
    const rows = publicLedger([benchCase(), benchCase({ id: "case_x", requesterAgentAddress: OUTSIDE, receipts: [line("x402_payment_received", "RUN #01", 8)] })]);
    assert.equal(rows[0].caseId, "case_x");
    assert.equal(rows[0].team, false);
    assert.ok(rows.filter((r) => r.caseId === "case_1").every((r) => r.team));
  });
});

describe("ReceiptKind", () => {
  it("matches the store's receipt kinds", () => {
    const storeKinds = [...ReceiptEventSchema.shape.kind.options].sort();
    const clientKinds: ReceiptKind[] = ["buy_call", "x402_payment_received", "x402_unlock_received", "x402_payment_sent", "payout_transfer", "textile_swap", "erc8004_register", "altana_wallet_created", "altana_session_granted", "altana_session_revoked", "altana_execute"];
    assert.deepEqual([...clientKinds].sort(), storeKinds);
  });
});
