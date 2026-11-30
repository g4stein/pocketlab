/**
 * Client-safe view models shared by the API routes and the bench UI.
 *
 * Store records (src/lib/store.ts) are server-only. The server maps them into
 * these shapes; the calibration preview (src/lib/preview-fixture.ts) produces
 * the same shapes with `source: "preview"` and no transaction hashes.
 */
import type { TokenSymbol } from "@/lib/celo-config";

export type CaseSource = "preview" | "store";

export type NetworkProfile = "2g" | "3g" | "4g" | "5g" | "wifi";

export interface BenchDevice {
  platform: "ios" | "android" | "any";
  /** `<width>x<height>`, e.g. "360x800". */
  viewport: string;
  network: NetworkProfile;
  model?: string;
}

export interface BenchTester {
  selfAgentId: string | null;
  humanNullifier: string | null;
}

export interface BenchRun {
  id: string;
  /** "RUN #01", "RUN #02". */
  label: string;
  kind: "first_attempt" | "retest";
  verdict: "pass" | "fail" | "blocked" | null;
  /** https or same-origin clip. Null for the calibration preview (it uses the SVG replay). */
  clipUrl: string | null;
  durationSec: number;
  failure: { atSec: number; label: string } | null;
  /** When the task completed on a passing run (defaults to the clip end). */
  passAtSec: number | null;
  device: BenchDevice;
  tester: BenchTester;
}

export type ReceiptStatus = "settled" | "awaiting" | "blocked" | "simulated";

export interface BenchReceiptLine {
  id: string;
  /** Short machine label, e.g. "X402 · RUN #01". */
  step: string;
  title: string;
  detail?: string;
  token?: TokenSymbol;
  /** Atomic units as a base-10 string. */
  amount?: string;
  txHash: string | null;
  /** null = not checked; true/false = ERC-8021 decode result against our tag. */
  attributionVerified: boolean | null;
  attributionCodes: string[];
  status: ReceiptStatus;
  /** Present for LatAm wFIAT payouts with a real recipient and amount. */
  rampUrl: string | null;
  /** True when this line is a LatAm payout slot that has no settled payout yet. */
  rampPending?: boolean;
  createdAt: string | null;
}

export interface BenchCase {
  id: string;
  source: CaseSource;
  /** True only when the funding receipt has a real mainnet tx hash. */
  fundedOnchain: boolean;
  title: string;
  requesterName: string | null;
  requesterAgentAddress: string | null;
  releaseUrl: string;
  task: string;
  device: BenchDevice;
  rewardUsdt: string;
  status: string;
  before: BenchRun | null;
  after: BenchRun | null;
  receipts: BenchReceiptLine[];
  createdAt: string | null;
}

/* -------------------------------------------------------------------------- */
/* System status                                                               */
/* -------------------------------------------------------------------------- */

export interface AltanaSessionPublic {
  status: "active" | "revoked" | "expired";
  walletAddress: string;
  keyId: string;
  /** Unix seconds. */
  expiry: number;
  allowlist: { address: string; label: string }[];
  spendCaps: { token: string; tokenLabel: string; limit: string; period: string }[];
  /** USD₮ spent today (UTC), summed from stored receipts sent by the agent wallet. */
  spentTodayUsdt: string;
  grantTxHash: string | null;
  revokeTxHash: string | null;
}

export interface SystemStatus {
  chainId: number;
  attributionTag: string;
  agentWallet: string | null;
  payTo: string | null;
  erc8004AgentId: string | null;
  selfAgentId: string | null;
  sybilLimit: number;
  selfNetwork: string;
  /** "unpaid-dev": POST /api/cases accepts unfunded cases (dev or POCKETLAB_ALLOW_UNPAID_CASES=1). */
  orderMode: "unpaid-dev" | "x402-required";
  altana: AltanaSessionPublic | null;
  counts: { cases: number; runs: number; receipts: number; sybilChecks: number };
  latestTextileSwap: BenchReceiptLine | null;
  latestExternalPayout: BenchReceiptLine | null;
  generatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* API envelopes                                                               */
/* -------------------------------------------------------------------------- */

export interface ApiError {
  ok: false;
  code: "NOT_WIRED_YET" | "BAD_REQUEST" | "NOT_FOUND" | "PAYLOAD_TOO_LARGE" | "INTERNAL";
  message: string;
  endpoint?: string;
  plannedTask?: string;
  issues?: { path: string; message: string }[];
}

export interface CasesResponse {
  ok: true;
  cases: BenchCase[];
}

export interface StatusResponse {
  ok: true;
  status: SystemStatus;
}
