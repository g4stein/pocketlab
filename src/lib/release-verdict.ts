/**
 * Release verdict for one QA case, built only from the public case view
 * (GET /api/cases). Client-safe and pure, so the /verify page and the tests
 * use the same rules.
 *
 * Two separate answers:
 *   - `outcome`: what the test runs say (FIXED, PASS, BLOCKED, NO_RESULT).
 *   - `evidence`: whether every step of the paid loop is backed by proof
 *     (VERIFIED) or not (INCOMPLETE, with the reasons). A step counts only
 *     with on-chain evidence (a settled tx hash, a tag-checked payout) or a
 *     recorded, Self-verified run. Missing, pending or unknown evidence never
 *     reads as verified.
 */
import type { BenchCase, BenchReceiptLine, BenchRun, ReceiptRun } from "@/lib/bench-model";
import { benchStory } from "@/lib/bench-story";
import { isTeamAddress } from "@/lib/celo-config";
import { formatToken, timecode } from "@/lib/format";

export type VerdictOutcome = "FIXED" | "PASS" | "BLOCKED" | "NO_RESULT";
export type EvidenceState = "VERIFIED" | "INCOMPLETE";
export type StepStatus = "verified" | "pending" | "missing" | "unknown" | "refused" | "not_applicable";
/** "team": buyer and every payee are team wallets. "outside": at least one is not. "unknown": a buyer or payee is missing. */
/**
 * team: buyer and every payee are PocketLab team wallets.
 * team_funded: a team wallet paid for the order, but a payee is an outside tester.
 * outside: the buyer is not a team wallet. unknown: an address is missing.
 */
export type FundingOrigin = "team" | "team_funded" | "outside" | "unknown";

export interface VerdictStep {
  key: string;
  label: string;
  status: StepStatus;
  detail: string;
  txHash: string | null;
  /** Payout steps only: the ERC-8021 tag check. Undefined means "no tag chip" (x402 settlements carry no tag). */
  tagged?: boolean | null;
  /** Run steps only: what the recording showed. */
  result?: "pass" | "fail";
}

export interface ReleaseVerdict {
  outcome: VerdictOutcome;
  /** Plain-words outcome, e.g. "Passed both runs". */
  headline: string;
  evidence: EvidenceState;
  /** Why the evidence is INCOMPLETE (empty when VERIFIED). */
  missing: string[];
  steps: VerdictStep[];
  origin: FundingOrigin;
}

/** An Altana revoke is a session event, never a payment of the case. */
export const isPaymentLine = (l: Pick<BenchReceiptLine, "kind" | "step">) => l.kind !== "altana_session_revoked" && !l.step.startsWith("ALTANA · REVOKE");

const failed = (r: BenchRun | null) => r?.verdict === "fail" || r?.verdict === "blocked";

/** The receipt of `kind` for exactly this run: same run label and, when the line names one, the same case id. */
function receipt(lines: BenchReceiptLine[], kind: BenchReceiptLine["kind"], run: ReceiptRun, caseId: string | null | undefined): BenchReceiptLine | null {
  return lines.find((l) => l.kind === kind && l.run === run && (!l.caseId || l.caseId === caseId)) ?? null;
}

const X402_NOTE = "credited to the registered PayTo; x402 settlements carry no per-transaction tag";

function x402Step(key: string, label: string, line: BenchReceiptLine | null, ifAbsent: { status: StepStatus; detail: string }): VerdictStep {
  if (!line?.txHash) return { key, label, status: ifAbsent.status, detail: ifAbsent.detail, txHash: null };
  // Amount from the atomic value, not the stored detail text (older receipts saved a rounded "0.00").
  const amount = line.amount ? ` · ${formatToken(line.amount, line.token)}` : "";
  return { key, label, status: "verified", detail: `${line.title}${amount} · ${X402_NOTE}`, txHash: line.txHash };
}

function payoutStep(key: string, label: string, line: BenchReceiptLine | null, ifAbsent: { status: StepStatus; detail: string }): VerdictStep {
  if (!line?.txHash) return { key, label, status: ifAbsent.status, detail: ifAbsent.detail, txHash: null };
  const amount = line.amount ? ` · ${formatToken(line.amount, line.token)}` : "";
  const tag = line.attributionVerified;
  const status: StepStatus = tag === true ? "verified" : tag === null ? "unknown" : "missing";
  const note = tag === true ? "ERC-8021 tag checked" : tag === null ? "tag not checked" : "ERC-8021 tag missing";
  return { key, label, status, detail: `${line.title}${amount} · ${note}`, txHash: line.txHash, tagged: tag };
}

function runStep(key: string, label: string, run: BenchRun | null, ifAbsent: { status: StepStatus; detail: string }): VerdictStep {
  if (!run || run.verdict === null) return { key, label, status: ifAbsent.status, detail: ifAbsent.detail, txHash: null };
  const device = run.device.model ? `${run.device.model} (as reported by the tester's browser)` : `${run.device.platform} · ${run.device.viewport}`;
  if (failed(run)) {
    const at = run.failure ? ` at ${timecode(run.failure.atSec)}` : "";
    return { key, label, status: "verified", result: "fail", detail: `Broke${at} on ${device} · ${run.durationSec.toFixed(1)} s recording`, txHash: null };
  }
  return { key, label, status: "verified", result: "pass", detail: `Task completed${run.passAtSec ? ` at ${timecode(run.passAtSec)}` : ""} on ${device}`, txHash: null };
}

function humanStep(key: string, label: string, run: BenchRun | null): VerdictStep {
  if (!run || run.verdict === null) return { key, label, status: "pending", detail: "No recording yet", txHash: null };
  return run.tester.verifiedHuman
    ? { key, label, status: "verified", detail: "Self Agent ID with a fresh human proof", txHash: null }
    : { key, label, status: "missing", detail: "No Self human proof on this run", txHash: null };
}

const PENDING_RUN = { status: "pending" as const, detail: "Not yet" };

/** Why a step keeps the evidence incomplete, in plain words. */
const REASON: Record<string, Partial<Record<StepStatus, string>>> = {
  order1: { missing: "The order has no settled x402 payment.", pending: "The order has no settled x402 payment yet." },
  run1: { pending: "Run #01 has not been recorded yet.", missing: "Run #01 has no recording." },
  human1: { missing: "Run #01 has no Self human proof.", pending: "Run #01 has no Self human proof yet." },
  unlock1: { pending: "The buyer has not unlocked Run #01 yet.", missing: "The Run #01 unlock has no settled x402 payment." },
  pay1: {
    pending: "The Run #01 tester has not been paid yet.",
    unknown: "The Run #01 payout's attribution tag was not checked.",
    missing: "The Run #01 payout is missing the ERC-8021 attribution tag.",
  },
  order2: { missing: "The retest order has no settled x402 payment." },
  same: { pending: "The retest has not been recorded yet.", refused: "The retest was recorded by a different person than Run #01.", unknown: "The retest has no same-person check." },
  run2: { pending: "Run #02 has not been recorded yet." },
  human2: { missing: "Run #02 has no Self human proof.", pending: "Run #02 has no Self human proof yet." },
  unlock2: { pending: "The buyer has not unlocked the retest yet.", missing: "The retest unlock has no settled x402 payment." },
  pay2: {
    pending: "The retest tester has not been paid yet.",
    unknown: "The retest payout's attribution tag was not checked.",
    missing: "The retest payout is missing the ERC-8021 attribution tag.",
  },
};

const COMPLETE: StepStatus[] = ["verified", "not_applicable"];

/** "team" only when the buyer and every payee are on TEAM_ADDRESSES; any missing address makes it "unknown". */
export function fundingOrigin(buyer: string | null | undefined, payees: readonly (string | null | undefined)[]): FundingOrigin {
  if (!buyer || payees.some((p) => !p)) return "unknown";
  if (!isTeamAddress(buyer)) return "outside";
  return payees.every((p) => isTeamAddress(p)) ? "team" : "team_funded";
}

export const ORIGIN_TEXT: Record<FundingOrigin, string> = {
  team: "PocketLab team wallets · not counted as traction",
  team_funded: "Paid for by a PocketLab team wallet, tested and paid out to an outside tester · the order is not counted as traction",
  outside: "Not a PocketLab team wallet",
  unknown: "Funding origin unverified",
};

export function releaseVerdict(c: BenchCase): ReleaseVerdict {
  const before = c.before;
  const after = c.after;
  const hasRetest = Boolean(c.retestCaseId);
  const lines = c.receipts.filter((l, i, all) => isPaymentLine(l) && all.findIndex((x) => x.id === l.id) === i);
  const one = (kind: BenchReceiptLine["kind"]) => receipt(lines, kind, "RUN #01", c.id);
  const two = (kind: BenchReceiptLine["kind"]) => receipt(lines, kind, "RUN #02", c.retestCaseId);

  const order1 = c.fundedOnchain ? one("x402_payment_received") : null;
  const pay1 = one("payout_transfer");
  const pay2 = hasRetest ? two("payout_transfer") : null;

  const steps: VerdictStep[] = [
    x402Step("order1", "Buyer paid for the test (x402)", order1, { status: "missing", detail: "No settled transaction" }),
    runStep("run1", "Run #01 on a real phone", before, { status: "pending", detail: "No recording submitted yet" }),
    humanStep("human1", "Run #01 tester is a verified human (Self)", before),
    x402Step("unlock1", "Buyer unlocked the recording (x402)", one("x402_unlock_received"), PENDING_RUN),
    payoutStep("pay1", "Tester paid from PocketLab's Altana session", pay1, PENDING_RUN),
  ];

  if (hasRetest) {
    const same = after?.verdict ? after.tester.sameHumanAsRun01 : undefined;
    steps.push(
      x402Step("order2", "Buyer ordered a retest (x402)", two("x402_payment_received"), { status: "missing", detail: "No settled transaction" }),
      runStep("run2", "Run #02 on a real phone", after, PENDING_RUN),
      humanStep("human2", "Run #02 tester is a verified human (Self)", after),
      {
        key: "same",
        label: "Same person retested",
        status: same === undefined ? "pending" : same === true ? "verified" : same === false ? "refused" : "unknown",
        detail: same === undefined ? "Not yet" : same === true ? "Same Self nullifier as Run #01" : same === false ? "A different person recorded the retest" : "No same-person check on this retest",
        txHash: null,
      },
      x402Step("unlock2", "Buyer unlocked the retest (x402)", two("x402_unlock_received"), PENDING_RUN),
      payoutStep("pay2", "Retest tester paid from PocketLab's Altana session", pay2, PENDING_RUN),
    );
  }

  const missing = steps.filter((s) => !COMPLETE.includes(s.status)).map((s) => REASON[s.key]?.[s.status] ?? `${s.label}: ${s.status.replace("_", " ")}.`);

  const latest = after?.verdict ? after : before;
  let outcome: VerdictOutcome;
  if (!before || before.verdict === null) outcome = "NO_RESULT";
  else if (failed(latest)) outcome = "BLOCKED";
  else if (failed(before) && after?.verdict === "pass") outcome = "FIXED";
  else outcome = "PASS";

  const story = benchStory(c);
  const headline =
    outcome === "BLOCKED" && latest?.failure ? `${story.headline} (at ${timecode(latest.failure.atSec)})` : outcome === "FIXED" && before?.failure ? `${story.headline} (Run #01 broke at ${timecode(before.failure.atSec)})` : story.headline;

  // Every settled payout on the case (earlier retests included) must go to a team wallet for "team".
  const payees = lines.filter((l) => l.kind === "payout_transfer" && l.txHash).map((l) => l.to);
  return { outcome, headline, evidence: missing.length ? "INCOMPLETE" : "VERIFIED", missing: [...new Set(missing)], steps, origin: fundingOrigin(c.requesterAgentAddress, payees) };
}

export type LedgerRow = BenchReceiptLine & { caseId: string; caseTitle: string; origin: FundingOrigin };

/** Every settled payment across cases (session events excluded), newest first, with its funding origin. */
export function publicLedger(cases: readonly BenchCase[]): LedgerRow[] {
  const seen = new Set<string>();
  return cases
    .flatMap((c) =>
      c.receipts
        .filter((l) => l.txHash && isPaymentLine(l))
        .filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)))
        .map((l): LedgerRow => {
          const counterparty = l.kind === "payout_transfer" || l.kind === "textile_swap" ? l.to : c.requesterAgentAddress;
          return { ...l, caseId: c.id, caseTitle: c.title, origin: fundingOrigin(counterparty, []) };
        }),
    )
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/**
 * The case to open first on the home page, the bench and /verify: the one with
 * the most on-chain evidence (complete evidence first, then the most verified
 * steps), newest on a tie. A newer case that is still waiting for its buyer stays
 * one tap away in the case picker and the ledger; it never replaces a complete
 * proof just by being newer.
 */
export function featuredCase(cases: readonly BenchCase[]): BenchCase | null {
  const funded = cases.filter((c) => c.source === "store" && c.fundedOnchain);
  if (funded.length === 0) return null;
  const score = (c: BenchCase) => {
    const v = releaseVerdict(c);
    return { complete: v.evidence === "VERIFIED" ? 1 : 0, steps: v.steps.filter((x) => COMPLETE.includes(x.status)).length, at: c.createdAt ?? "" };
  };
  return [...funded]
    .map((c) => ({ c, s: score(c) }))
    .sort((a, b) => b.s.complete - a.s.complete || b.s.steps - a.s.steps || b.s.at.localeCompare(a.s.at))[0].c;
}
