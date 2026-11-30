/**
 * CALIBRATION PREVIEW: a scripted walkthrough so the bench is usable before the
 * first live mainnet capture.
 *
 * Rules: no tx hashes, no addresses, no agent ids, no nullifiers. Every field
 * that would come from the chain is null and renders as AWAITING MAINNET TX or
 * PREVIEW. The UI labels this case `PREVIEW — NO MAINNET TX` everywhere.
 */
import type { BenchCase } from "@/lib/bench-model";

export const PREVIEW_CASE_ID = "calibration-preview";

/** Timeline of the scripted Android checkout replay, in seconds. */
export const PREVIEW_TIMELINE = {
  run1: { durationSec: 11.0, failureAtSec: 8.4 },
  run2: { durationSec: 7.2, passAtSec: 6.1 },
} as const;

const device = { platform: "android", viewport: "360x800", network: "3g", model: "Android · 360×800" } as const;
const tester = { selfAgentId: null, humanNullifier: null };

export const CALIBRATION_PREVIEW: BenchCase = {
  id: PREVIEW_CASE_ID,
  source: "preview",
  fundedOnchain: false,
  title: "[CALIBRATION PREVIEW] Checkout CTA under soft keyboard",
  requesterName: "Calibration sample · fictional team",
  requesterAgentAddress: null,
  releaseUrl: "https://preview.pocketlab.invalid/checkout",
  task: "Enter a delivery address and phone number, then tap Place order.",
  device,
  rewardUsdt: "2000000",
  status: "paid",
  before: {
    id: "preview-run-01",
    label: "RUN #01",
    kind: "first_attempt",
    verdict: "blocked",
    clipUrl: null,
    locked: false,
    durationSec: PREVIEW_TIMELINE.run1.durationSec,
    failure: { atSec: PREVIEW_TIMELINE.run1.failureAtSec, label: "CTA OCCLUDED BY KEYBOARD" },
    passAtSec: null,
    device,
    tester,
  },
  after: {
    id: "preview-run-02",
    label: "RUN #02",
    kind: "retest",
    verdict: "pass",
    clipUrl: null,
    locked: false,
    durationSec: PREVIEW_TIMELINE.run2.durationSec,
    failure: null,
    passAtSec: PREVIEW_TIMELINE.run2.passAtSec,
    device,
    tester,
  },
  receipts: [
    {
      id: "p1",
      step: "PRE-FLIGHT",
      title: "usebuy.ai reachability probe",
      detail: "Release URL answered 200 before commissioning",
      token: "USDT",
      amount: "10000",
      txHash: null,
      attributionVerified: null,
      attributionCodes: [],
      status: "awaiting",
      rampUrl: null,
      createdAt: null,
    },
    {
      id: "p2",
      step: "X402 · RUN #01",
      title: "Test commissioned by developer agent",
      detail: "Celo native facilitator · PayTo = agent wallet",
      token: "USDT",
      amount: "2000000",
      txHash: null,
      attributionVerified: null,
      attributionCodes: [],
      status: "awaiting",
      rampUrl: null,
      createdAt: null,
    },
    {
      id: "p3",
      step: "PAYOUT · RUN #01",
      title: "Tester payout · USD₮ to wARS",
      detail: "Textile FX RFQ v2 quote pending",
      token: "USDT",
      amount: "2000000",
      txHash: null,
      attributionVerified: null,
      attributionCodes: [],
      status: "awaiting",
      rampUrl: null,
      rampPending: true,
      createdAt: null,
    },
    {
      id: "p4",
      step: "X402 · RUN #02",
      title: "Post-fix retest commissioned",
      detail: "Same tester, same device profile",
      token: "USDT",
      amount: "2000000",
      txHash: null,
      attributionVerified: null,
      attributionCodes: [],
      status: "awaiting",
      rampUrl: null,
      createdAt: null,
    },
    {
      id: "p5",
      step: "PAYOUT · RUN #02",
      title: "Retest payout · USD₮",
      token: "USDT",
      amount: "2000000",
      txHash: null,
      attributionVerified: null,
      attributionCodes: [],
      status: "awaiting",
      rampUrl: null,
      createdAt: null,
    },
    {
      id: "p6",
      step: "ALTANA · REVOKE",
      title: "Session key revoked",
      detail: "Agent stopped; post-revoke payment must revert",
      txHash: null,
      attributionVerified: null,
      attributionCodes: [],
      status: "awaiting",
      rampUrl: null,
      createdAt: null,
    },
  ],
  createdAt: null,
};
