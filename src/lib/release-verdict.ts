/**
 * Release verdict for one QA case, built only from the public case view
 * (GET /api/cases). Client-safe and pure, so the /verify page and the tests
 * use the same rules.
 *
 * Rule: a step is green only with on-chain evidence (a settled tx hash, a
 * tagged payout) or a recorded, Self-verified run. Anything missing turns the
 * whole verdict UNVERIFIED, never green.
 */
import type { BenchCase, BenchReceiptLine, BenchRun } from "@/lib/bench-model";
import { isTeamAddress } from "@/lib/celo-config";
import { formatToken, timecode } from "@/lib/format";

export type VerdictState = "FIXED" | "PASS" | "BLOCKED" | "UNVERIFIED";
export type StepStatus = "ok" | "fail" | "missing" | "pending";

export interface VerdictStep {
  key: string;
  label: string;
  status: StepStatus;
  detail: string;
  txHash: string | null;
  /** Payout steps: ERC-8021 tag check from the receipt. */
  tagged?: boolean | null;
}

export interface ReleaseVerdict {
  state: VerdictState;
  headline: string;
  /** Why the verdict is UNVERIFIED (empty otherwise). */
  missing: string[];
  steps: VerdictStep[];
  /** "team" when the buyer and every payout recipient are team wallets. */
  origin: "team" | "independent";
}

const failed = (r: BenchRun | null) => r?.verdict === "fail" || r?.verdict === "blocked";
const receipt = (c: BenchCase, kind: BenchReceiptLine["kind"], run: "RUN #01" | "RUN #02") => c.receipts.find((l) => l.kind === kind && l.run === run) ?? null;

function payStep(key: string, label: string, line: BenchReceiptLine | null, expected: boolean): VerdictStep {
  if (!line?.txHash) return { key, label, status: expected ? "missing" : "pending", detail: expected ? "No settled transaction" : "Not yet", txHash: null };
  // Amount from the atomic value, not the stored detail text (older receipts saved a rounded "0.00").
  const amount = line.amount ? ` · ${formatToken(line.amount, line.token)}` : "";
  return { key, label, status: "ok", detail: `${line.title}${amount}`, txHash: line.txHash, tagged: line.kind === "payout_transfer" ? line.attributionVerified : undefined };
}

function runStep(key: string, label: string, run: BenchRun | null, required: boolean): VerdictStep {
  if (!run || run.verdict === null) return { key, label, status: required ? "missing" : "pending", detail: required ? "No recording submitted" : "Not yet", txHash: null };
  const device = run.device.model ?? `${run.device.platform} · ${run.device.viewport}`;
  if (failed(run)) {
    const at = run.failure ? ` at ${timecode(run.failure.atSec)}` : "";
    return { key, label, status: "fail", detail: `Broke${at} on ${device} (${run.durationSec.toFixed(1)} s clip; the buyer sees the frame and the note)`, txHash: null };
  }
  return { key, label, status: "ok", detail: `Task completed${run.passAtSec ? ` at ${timecode(run.passAtSec)}` : ""} on ${device}`, txHash: null };
}

export function releaseVerdict(c: BenchCase): ReleaseVerdict {
  const missing: string[] = [];
  const before = c.before;
  const after = c.after;
  const hasRetest = Boolean(c.retestCaseId);

  const order1 = receipt(c, "x402_payment_received", "RUN #01");
  const unlock1 = receipt(c, "x402_unlock_received", "RUN #01");
  const pay1 = receipt(c, "payout_transfer", "RUN #01");
  const order2 = receipt(c, "x402_payment_received", "RUN #02");
  const unlock2 = receipt(c, "x402_unlock_received", "RUN #02");
  const pay2 = receipt(c, "payout_transfer", "RUN #02");

  const steps: VerdictStep[] = [
    payStep("order1", "Buyer paid for the test (x402)", order1, true),
    runStep("run1", "Run #01 on a real phone", before, true),
    {
      key: "human1",
      label: "Tester is a verified human (Self)",
      status: before ? (before.tester.verifiedHuman ? "ok" : "missing") : "pending",
      detail: before ? (before.tester.verifiedHuman ? "Self Agent ID with a fresh human proof" : "No Self proof on this run") : "Not yet",
      txHash: null,
    },
    payStep("unlock1", "Buyer unlocked the report (x402)", unlock1, false),
    payStep("pay1", "Tester paid from the Altana session", pay1, false),
  ];

  if (hasRetest) {
    steps.push(
      payStep("order2", "Buyer ordered a retest after the fix (x402)", order2, true),
      {
        key: "same",
        label: "Same person retested",
        status: after ? (after.tester.sameHumanAsRun01 ? "ok" : "fail") : "pending",
        detail: after ? (after.tester.sameHumanAsRun01 ? "Same Self nullifier as Run #01" : "A different person recorded the retest") : "Not yet",
        txHash: null,
      },
      runStep("run2", "Run #02 on the fixed build", after, false),
      payStep("unlock2", "Buyer unlocked the retest (x402)", unlock2, false),
      payStep("pay2", "Retest tester paid", pay2, false),
    );
  }

  if (!c.fundedOnchain || !order1?.txHash) missing.push("The order has no settled x402 payment.");
  if (!before || before.verdict === null) missing.push("No recording was submitted.");
  else if (!before.tester.verifiedHuman) missing.push("Run #01 has no Self human proof.");
  if (after && after.tester.sameHumanAsRun01 !== true) missing.push("The retest was not recorded by the Run #01 tester.");
  if (hasRetest && !order2?.txHash) missing.push("The retest order has no settled x402 payment.");
  for (const p of [pay1, pay2]) if (p?.txHash && p.attributionVerified === false) missing.push("A payout is missing the ERC-8021 attribution tag.");

  const latest = after?.verdict ? after : before;
  let state: VerdictState;
  let headline: string;
  if (missing.length) {
    state = "UNVERIFIED";
    headline = "Evidence is missing, so this case is not counted as a verdict.";
  } else if (failed(latest)) {
    state = "BLOCKED";
    headline = `Release blocked: ${latest === after ? "the retest" : "Run #01"} failed${latest?.failure ? ` at ${timecode(latest.failure.atSec)}` : ""}.`;
  } else if (failed(before) && after?.verdict === "pass") {
    state = "FIXED";
    headline = `Blocked by Run #01${before?.failure ? ` at ${timecode(before.failure.atSec)}` : ""}, fixed, and passed on the retest by the same person.`;
  } else {
    state = "PASS";
    headline = after?.verdict === "pass" ? "Passed on Run #01 and again on the same-person retest." : "Passed on Run #01.";
  }

  const payees = c.receipts.filter((l) => l.kind === "payout_transfer" && l.txHash).map((l) => l.to);
  const origin = isTeamAddress(c.requesterAgentAddress) && payees.every((a) => isTeamAddress(a)) ? "team" : "independent";

  return { state, headline, missing: [...new Set(missing)], steps, origin };
}

/** Every settled receipt across cases, newest first, labelled team-run or independent. */
export function publicLedger(cases: readonly BenchCase[]) {
  return cases
    .flatMap((c) =>
      c.receipts
        .filter((l) => l.txHash)
        .map((l) => {
          const counterparty = l.kind === "payout_transfer" || l.kind === "textile_swap" ? l.to : c.requesterAgentAddress;
          return { ...l, caseId: c.id, caseTitle: c.title, team: isTeamAddress(counterparty) };
        }),
    )
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}
