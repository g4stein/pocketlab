/**
 * Accept → pay: when the buyer accepts a run, the agent pays the tester the
 * order's reward at the address the tester signed into the Self-gated manifest.
 *
 *   USD₮ payout    one Altana session execute: ERC-20 transfer (tagged altana,<tag>).
 *   local payout   Textile FX RFQ v2: Altana approve + swap (tagged), then an
 *                  Altana transfer of the exact amount received (tagged).
 *
 * The session key's spend caps, contract allowlist and expiry apply to every
 * call (runScopedCalls: local guard + relay simulation before execute).
 *
 * State lives on a Payout record so the flow is idempotent and resumable:
 *   processing → paid
 *              → failed        refused/failed before anything was broadcast; accept again to retry
 *              → partial       swap landed, transfer did not; a retry sends only the transfer
 *              → needs_review  a tx may have been broadcast without a confirmed result
 */
import "server-only";

import type { Address } from "viem";

import { AltanaConfigError, AltanaExecutionError, AltanaRefusalError, defaultAltanaDeps, executeScopedTokenPayout, GuardNotTriggeredError, type AltanaRuntimeDeps } from "@/lib/altana";
import { PolicyError } from "@/lib/altana-policy";
import { TOKENS } from "@/lib/celo-config";
import { isCaseUnlockedFor } from "@/lib/server/bench";
import { completedRecording, type FlowError } from "@/lib/server/paid-flows";
import { sameAddress } from "@/lib/server/payment-intents";
import { defaultReadAllowance, PartialSettlementError, settleTextilePayout, type SettleDeps } from "@/lib/server/textile-settle";
import { readHumanProofOnChain } from "@/lib/self-gate";
import { newId, type Database, type Payout, type Store } from "@/lib/store";
import { defaultTextileDeps, TextileError } from "@/lib/textile-fx";

/** A `processing` payout older than this is no longer running (the function timed out). */
export const PAYOUT_LEASE_MS = 5 * 60_000;

export interface PayoutDeps extends SettleDeps {
  altana: AltanaRuntimeDeps;
  /** Self registry read, repeated right before paying: a tester whose proof went stale is not paid. */
  readHumanProof: (agentId: bigint) => Promise<{ hasHumanProof: boolean; isProofFresh: boolean }>;
}

export function defaultPayoutDeps(): PayoutDeps {
  return { altana: defaultAltanaDeps(), textile: defaultTextileDeps(), readAllowance: defaultReadAllowance, readHumanProof: readHumanProofOnChain };
}

/** Thrown before anything is sent when the tester's Self proof is missing or stale at payout time. */
export class TesterProofError extends Error {
  constructor(
    message: string,
    readonly code: "SELF_PROOF_STALE" | "RPC_ERROR",
  ) {
    super(message);
    this.name = "TesterProofError";
  }
}

export type AcceptOutcome = { ok: true; payout: Payout; execute: boolean } | { ok: false; error: FlowError };

/**
 * Inside `store.update`: checks the buyer may accept this submission and claims
 * the payout. `execute` is true when the caller must run `executePayout` now.
 */
export function acceptSubmission(db: Database, args: { orderId: string; submissionId: string; buyer: string; nowMs: number }): AcceptOutcome {
  const c = db.cases.find((x) => x.id === args.orderId);
  if (!c) return { ok: false, error: { status: 404, code: "NOT_FOUND", message: `Order ${args.orderId} not found` } };
  if (!sameAddress(c.requesterAgentAddress, args.buyer)) {
    return { ok: false, error: { status: 403, code: "UNAUTHORIZED", message: "Only the buyer who ordered this test can accept it." } };
  }
  const funding = c.fundingReceiptId ? db.receipts.find((r) => r.id === c.fundingReceiptId && r.txHash) : undefined;
  if (!funding) return { ok: false, error: { status: 409, code: "CONFLICT", message: "Only orders funded over x402 on Celo pay out to testers." } };
  const rec = completedRecording(db, c.id);
  if (!rec?.run || !rec.sub) return { ok: false, error: { status: 409, code: "CONFLICT", message: "This order has no submitted recording to accept." } };
  if (rec.sub.id !== args.submissionId) {
    return { ok: false, error: { status: 409, code: "CONFLICT", message: `Submission ${args.submissionId} is not this order's latest recording (${rec.sub.id}).` } };
  }
  if (!isCaseUnlockedFor(db, c, args.buyer)) {
    return { ok: false, error: { status: 409, code: "CONFLICT", message: `Unlock and review the recording before accepting it: POST /api/x402/results/${c.id}/unlock.` } };
  }

  const run = rec.run;
  const at = new Date(args.nowMs).toISOString();
  const lease = new Date(args.nowMs + PAYOUT_LEASE_MS).toISOString();
  // One payout per funded order, whatever run or submission it was for. The
  // first accepted submission is locked in: no other recording can be paid.
  const existing = db.payouts.find((p) => p.caseId === c.id);
  if (existing && existing.submissionId !== rec.sub.id) {
    return {
      ok: false,
      error: { status: 409, code: "CONFLICT", message: `Order ${c.id} already accepted submission ${existing.submissionId} (payout ${existing.status}). One funded order pays one tester once.` },
    };
  }

  if (existing) {
    switch (existing.status) {
      case "paid":
      case "needs_review":
        return { ok: true, payout: existing, execute: false };
      case "processing":
        if (existing.leaseUntil && Date.parse(existing.leaseUntil) > args.nowMs) {
          return { ok: false, error: { status: 409, code: "CONFLICT", message: "This payout is already running. Check again in a minute." } };
        }
        // The run that held the lease died mid-flight; a tx may exist. Never auto-retry.
        Object.assign(existing, { status: "needs_review", updatedAt: at, error: { code: "LEASE_EXPIRED", message: "The payout stopped before reporting a result. Check Celoscan for the agent wallet before retrying." } });
        return { ok: true, payout: existing, execute: false };
      case "failed":
      case "partial":
        Object.assign(existing, { status: "processing", attempts: existing.attempts + 1, leaseUntil: lease, updatedAt: at, error: undefined });
        return { ok: true, payout: existing, execute: true };
    }
  }

  const payout: Payout = {
    id: newId("payout"),
    createdAt: at,
    updatedAt: at,
    caseId: c.id,
    runId: run.id,
    submissionId: rec.sub.id,
    recipient: run.payoutAddress,
    token: run.payoutToken,
    amountUsdt: c.rewardUsdt,
    status: "processing",
    attempts: 1,
    leaseUntil: lease,
  };
  db.payouts.push(payout);
  c.status = "accepted";
  c.updatedAt = at;
  run.status = "accepted";
  run.updatedAt = at;
  return { ok: true, payout, execute: true };
}

type Finish = Pick<Payout, "status"> & Partial<Pick<Payout, "swapTxHash" | "payoutTxHash" | "receivedAtomic" | "ripioUrl" | "error">>;

function classify(err: unknown, swapTxHash?: Payout["swapTxHash"]): Finish {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
  const preBroadcast = err instanceof AltanaRefusalError || err instanceof AltanaConfigError || err instanceof PolicyError;
  if (err instanceof PartialSettlementError) {
    // The swap landed. Whether the transfer may have gone out depends on why it failed.
    const inner = err.cause;
    const safe = inner instanceof AltanaRefusalError || inner instanceof AltanaConfigError || inner instanceof PolicyError;
    return { status: safe ? "partial" : "needs_review", swapTxHash: err.swapTxHash, error: { code: "PARTIAL_SETTLEMENT", message } };
  }
  if (swapTxHash) return preBroadcast ? { status: "partial", swapTxHash, error: { code: "PAYOUT_FAILED", message } } : { status: "needs_review", swapTxHash, error: { code: "UPSTREAM_ERROR", message } };
  if (err instanceof TesterProofError) return { status: "failed", error: { code: err.code, message } };
  if (err instanceof AltanaRefusalError) return { status: "failed", error: { code: err.refusal.code, message } };
  if (err instanceof AltanaConfigError) return { status: "failed", error: { code: "CONFIG_REQUIRED", message } };
  if (err instanceof TextileError) return { status: "failed", error: { code: err.code, message } };
  if (err instanceof PolicyError || err instanceof GuardNotTriggeredError) return { status: "failed", error: { code: "POLICY", message } };
  // AltanaExecutionError and anything unknown: the relay may have broadcast. A person checks first.
  if (err instanceof AltanaExecutionError) return { status: "needs_review", error: { code: "UPSTREAM_ERROR", message } };
  return { status: "needs_review", error: { code: "INTERNAL", message } };
}

async function finish(store: Store, payoutId: string, f: Finish, nowMs: number): Promise<Payout> {
  return store.update((db) => {
    const p = db.payouts.find((x) => x.id === payoutId);
    if (!p) throw new Error(`Payout ${payoutId} disappeared`);
    const at = new Date(nowMs).toISOString();
    Object.assign(p, f, { updatedAt: at, leaseUntil: undefined });
    if (f.status !== "partial" && f.status !== "failed" && !f.error) p.error = undefined;
    if (f.status === "paid") {
      const c = db.cases.find((x) => x.id === p.caseId);
      const run = db.runs.find((x) => x.id === p.runId);
      if (c) Object.assign(c, { status: "paid", updatedAt: at });
      if (run) Object.assign(run, { status: "paid", updatedAt: at });
    }
    return { ...p };
  });
}

/**
 * Runs a claimed payout. Never throws for payout failures: the outcome is
 * stored on the Payout and returned. `makeDeps` is called lazily so a missing
 * server config becomes a stored `failed` payout instead of a crash.
 */
export async function executePayout(store: Store, payoutId: string, makeDeps: () => PayoutDeps = defaultPayoutDeps, nowMs: () => number = Date.now): Promise<Payout> {
  const db = await store.read();
  const p = db.payouts.find((x) => x.id === payoutId);
  if (!p) throw new Error(`Payout ${payoutId} not found`);
  if (p.status !== "processing") return p;

  let deps: PayoutDeps;
  try {
    deps = makeDeps();
  } catch (err) {
    return finish(store, payoutId, classify(err), nowMs());
  }

  const meta = { payoutId: p.id, submissionId: p.submissionId };
  const swap = db.receipts.find((r) => r.kind === "textile_swap" && r.runId === p.runId && r.txHash && r.meta?.buyToken === p.token);
  try {
    await assertTesterStillVerified(db, p, deps);
    if (p.token === "USDT") {
      const r = await executeScopedTokenPayout({ token: "USDT", to: p.recipient, amountAtomic: p.amountUsdt, caseId: p.caseId, runId: p.runId, meta: { detail: "Tester payout · USD₮", ...meta } }, deps.altana);
      return finish(store, payoutId, { status: "paid", payoutTxHash: r.txHash }, nowMs());
    }
    if (swap?.meta?.buyAmount) {
      // Resume after a partial settlement: the swap already landed, send only the transfer.
      const received = swap.meta.buyAmount;
      const r = await executeScopedTokenPayout(
        { token: p.token, to: p.recipient, amountAtomic: received, caseId: p.caseId, runId: p.runId, meta: { detail: `Textile FX payout · ${TOKENS[p.token].displaySymbol}`, swapTxHash: swap.txHash!, ...meta } },
        deps.altana,
      );
      return finish(store, payoutId, { status: "paid", swapTxHash: swap.txHash, payoutTxHash: r.txHash, receivedAtomic: received }, nowMs());
    }
    const r = await settleTextilePayout({ to: p.token, amountUsdtAtomic: p.amountUsdt, recipient: p.recipient as Address, caseId: p.caseId, runId: p.runId }, deps);
    return finish(store, payoutId, { status: "paid", swapTxHash: r.swap.txHash, payoutTxHash: r.payout.txHash, receivedAtomic: r.swap.received, ...(r.ripioUrl ? { ripioUrl: r.ripioUrl } : {}) }, nowMs());
  } catch (err) {
    return finish(store, payoutId, classify(err, swap?.txHash), nowMs());
  }
}

/**
 * The Self gate checked the tester when they submitted. Proofs expire, so the
 * registry is read again right before money moves. Nothing is sent otherwise,
 * and the payout stays retryable once the tester refreshes their proof.
 */
async function assertTesterStillVerified(db: Database, p: Payout, deps: PayoutDeps): Promise<void> {
  const run = db.runs.find((r) => r.id === p.runId);
  if (!run?.selfAgentId) throw new TesterProofError("The run has no Self agent id, so the tester cannot be re-checked.", "SELF_PROOF_STALE");
  let proof: { hasHumanProof: boolean; isProofFresh: boolean };
  try {
    proof = await deps.readHumanProof(BigInt(run.selfAgentId));
  } catch {
    throw new TesterProofError("Could not read the tester's Self proof from Celo. Nothing was sent; accept again to retry.", "RPC_ERROR");
  }
  if (!proof.hasHumanProof || !proof.isProofFresh) {
    throw new TesterProofError(
      proof.hasHumanProof ? "The tester's Self proof expired after they submitted. Nothing was sent; the tester refreshes it in the Self app, then accept again." : "The tester's agent has no human proof on the Self registry. Nothing was sent.",
      "SELF_PROOF_STALE",
    );
  }
}

/** Public view of a payout (no internal lease data). */
export function publicPayout(p: Payout) {
  return {
    id: p.id,
    status: p.status,
    token: p.token,
    tokenLabel: TOKENS[p.token].displaySymbol,
    recipient: p.recipient,
    amountUsdt: p.amountUsdt,
    receivedAtomic: p.receivedAtomic ?? null,
    swapTxHash: p.swapTxHash ?? null,
    payoutTxHash: p.payoutTxHash ?? null,
    ripioUrl: p.ripioUrl ?? null,
    attempts: p.attempts,
    error: p.error ?? null,
    updatedAt: p.updatedAt,
  };
}
