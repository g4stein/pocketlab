/** Seed data for the paid-flow and payout tests. No network. */
import type { Address, Hex } from "viem";

import { X402_ASSETS } from "@/lib/celo-config";
import type { Database, QACase, ReceiptEvent, Submission, TestRun } from "@/lib/store";
import type { Settlement } from "@/lib/x402-celo";

import { hash, TESTER, WALLET } from "./chain-fakes";

export const BUYER = "0x4444444444444444444444444444444444444444" as Address;
export const STRANGER = "0x5555555555555555555555555555555555555555" as Address;
export const NOW = Date.parse("2026-11-30T12:00:00Z");
export const REWARD = "2500000";

export function settlement(over: Partial<Settlement> = {}): Settlement {
  const txHash = over.txHash ?? hash(0x5e771e);
  return {
    txHash,
    transaction: txHash ?? "pending",
    payer: BUYER,
    network: "eip155:42220",
    asset: X402_ASSETS[0],
    amountAtomic: REWARD,
    payTo: WALLET,
    ...over,
  };
}

export const payerCtx = (payer: Address = BUYER, nowMs = NOW) => ({ payer, payTo: WALLET, asset: X402_ASSETS[0].address, amountAtomic: REWARD, nowMs });

const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();

/**
 * One funded case with a submitted Run #01. `payoutToken` is what the tester
 * signed into the manifest.
 */
export function seedSubmittedCase(db: Database, opts: { payoutToken?: TestRun["payoutToken"]; caseId?: string } = {}) {
  const caseId = opts.caseId ?? "case_1";
  const funding: ReceiptEvent = {
    id: `rcpt_fund_${caseId}`,
    createdAt: iso(-60_000),
    kind: "x402_payment_received",
    chainId: 42220,
    txHash: hash(0xf00d),
    from: BUYER,
    to: WALLET,
    token: "USDT",
    amount: REWARD,
    attributionCodes: [],
    attributionVerified: null,
    caseId,
  };
  const c: QACase = {
    id: caseId,
    createdAt: iso(-60_000),
    updatedAt: iso(-60_000),
    requesterAgentAddress: BUYER,
    releaseUrl: "https://staging.example.app/checkout",
    task: "Add an address and tap Place order",
    platform: "android",
    targetDevice: { viewport: "360x800", network: "3g" },
    rewardUsdt: REWARD,
    status: "submitted",
    fundingReceiptId: funding.id,
  };
  const run: TestRun = {
    id: `run_${caseId}`,
    caseId,
    kind: "first_attempt",
    createdAt: iso(-30_000),
    updatedAt: iso(-30_000),
    testerAgentAddress: TESTER,
    selfAgentId: "101",
    humanNullifier: "1234567890",
    payoutToken: opts.payoutToken ?? "USDT",
    payoutAddress: TESTER,
    status: "submitted",
  };
  const sub: Submission = {
    id: `sub_${caseId}`,
    runId: run.id,
    caseId,
    createdAt: iso(-20_000),
    clipUrl: "https://abc.public.blob.vercel-storage.com/clips/case_1/clip-secret.mp4",
    clipSha256: "a".repeat(64),
    clipDurationSec: 11,
    device: { platform: "android", model: "Pixel 7" },
    verdict: "blocked",
    failure: { atSec: 8.4, label: "CTA hidden by keyboard" },
  };
  db.receipts.push(funding);
  db.cases.push(c);
  db.runs.push(run);
  db.submissions.push(sub);
  return { c, run, sub };
}

/** The buyer's paid unlock, as `applyPaidUnlock` would store it. */
export function unlockReceipt(caseId: string, from: Address = BUYER, txHash: Hex = hash(0x0dd)): ReceiptEvent {
  return {
    id: `rcpt_unlock_${from.slice(2, 6)}`,
    createdAt: iso(-10_000),
    kind: "x402_unlock_received",
    chainId: 42220,
    txHash,
    from,
    to: WALLET,
    token: "USDT",
    amount: "250000",
    attributionCodes: [],
    attributionVerified: null,
    caseId,
  };
}
