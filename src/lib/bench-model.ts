/**
 * Client-safe view models shared by the API routes and the bench UI.
 *
 * Store records (src/lib/store.ts) are server-only. The server maps them into
 * these shapes; the calibration preview (src/lib/preview-fixture.ts) produces
 * the same shapes with `source: "preview"` and no transaction hashes.
 */
import type { TokenSymbol } from "@/lib/celo-config";

export type CaseSource = "preview" | "store";

/** Mirrors ReceiptEvent["kind"] in the server-only store (kept in sync by tests/release-verdict.test.ts). */
export type ReceiptKind =
  | "buy_call"
  | "x402_payment_received"
  | "x402_unlock_received"
  | "x402_payment_sent"
  | "payout_transfer"
  | "textile_swap"
  | "erc8004_register"
  | "altana_wallet_created"
  | "altana_session_granted"
  | "altana_session_revoked"
  | "altana_execute";

export type NetworkProfile = "2g" | "3g" | "4g" | "5g" | "wifi";

export interface BenchDevice {
  platform: "ios" | "android" | "any";
  /** `<width>x<height>`, e.g. "360x800". */
  viewport: string;
  network: NetworkProfile;
  model?: string;
}

/**
 * What the PUBLIC bench says about a tester: facts, never identifiers. A Self
 * agent id maps to its human nullifier on the public registry, so publishing
 * either one lets anyone link the tester across every app they use.
 */
export interface BenchTester {
  /** The run was submitted by a Self-registered agent with a human proof. */
  verifiedHuman: boolean;
  /** Retest only: the same person (same Self nullifier) as Run #01. Null on a first attempt. */
  sameHumanAsRun01: boolean | null;
}

export interface BenchRun {
  id: string;
  /** "RUN #01", "RUN #02". */
  label: string;
  kind: "first_attempt" | "retest";
  verdict: "pass" | "fail" | "blocked" | null;
  /** https or same-origin clip. Null when locked, and for the sample preview (it uses the SVG replay). */
  clipUrl: string | null;
  /** True when a recording exists but its clip and failure label wait for the buyer's x402 unlock. */
  locked: boolean;
  durationSec: number;
  failure: { atSec: number; label: string } | null;
  /** When the task completed on a passing run (defaults to the clip end). */
  passAtSec: number | null;
  device: BenchDevice;
  tester: BenchTester;
  /** Status of the order this run belongs to (Run #01: the original, Run #02: its retest). */
  caseStatus?: string;
}

export type ReceiptStatus = "settled" | "awaiting" | "blocked" | "simulated";

/**
 * Which run an order, unlock or payout line belongs to. "RUN #02" is only the
 * retest shown as Run #02 (the latest one); receipts of older retests of the
 * same case are "EARLIER RETEST" and never satisfy a Run #02 step.
 */
export type ReceiptRun = "RUN #01" | "RUN #02" | "EARLIER RETEST";

export interface BenchReceiptLine {
  id: string;
  /** Machine kind of the receipt (absent on most preview lines). */
  kind?: ReceiptKind;
  /** Run label for order, unlock and payout lines. */
  run?: ReceiptRun;
  /** The store case this receipt was recorded against (the original or one of its retests). */
  caseId?: string;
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
  /** Recipient (payouts) or counterparty contract, when known. */
  to?: string | null;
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
  /** Id of the post-fix retest case, once one was ordered (the "after" run belongs to it). */
  retestCaseId?: string | null;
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
  /** Latest over-cap refusal (relay simulation, no tx). */
  overCapProof: AltanaProofPublic | null;
  /** Latest refusal after revoke or expiry (relay simulation, no tx). */
  postRevokeProof: AltanaProofPublic | null;
}

/** Evidence that the session key was stopped. There is never a tx hash: the relay refused before broadcasting. */
export interface AltanaProofPublic {
  id: string;
  createdAt: string;
  kind: "over_cap" | "post_revoke" | "expired" | "allowlist";
  code: AltanaRefusalCode;
  /** Always "relay simulation refused · no tx sent". */
  label: string;
  altanaCode: string;
  selector: string | null;
  revertName: string | null;
  relayMessage: string | null;
  token: TokenSymbol;
  to: string;
  attemptedAmount: string;
  headroom: string | null;
  source: "server" | "local-script";
}

export type AltanaRefusalCode = "OVER_CAP_REVERT" | "ALLOWLIST_REVERT" | "SESSION_REVOKED" | "SESSION_EXPIRED" | "RELAY_ERROR";

/** POST /api/altana/overcap (and its aliases). */
export interface AltanaOverCapResponse {
  ok: true;
  /** "fresh": a new relay simulation ran now. "cached": the stored proof (simulations are rate limited). */
  freshness: "fresh" | "cached";
  proof: AltanaProofPublic;
}

/** POST /api/textile/quote: an indicative Textile FX RFQ v2 preview (no reservation, no taker). */
export interface TextileQuoteResponse {
  ok: true;
  kind: "preview";
  status: "preview" | "no_quote";
  noQuoteReason: string | null;
  retryAfterMs: number | null;
  corridor: {
    from: TokenSymbol;
    to: TokenSymbol;
    fromDisplay: string;
    toDisplay: string;
    fromDecimals: number;
    toDecimals: number;
    fiat: string;
    chainId: number;
    reactor: string;
  };
  /** Atomic units, base-10 strings. */
  sellAmount: string;
  buyAmount: string | null;
  feeAmount: string | null;
  takerPays: string | null;
  /** Textile's RAY-scaled (1e27) rate string, as returned. */
  rateRay: string | null;
  /** Human rate: local units per 1 USD₮, from the quoted amounts. */
  rate: string | null;
  /** Previews carry no expiry; firm quotes live 60 s. This is when this preview should be refreshed. */
  expiresAt: string;
  /** Ripio ramp for LatAm corridors, built for the expected payout (address needed for a real link). */
  ripioUrl: string | null;
  source: "textile-rfq-v2-preview";
  fetchedAt: string;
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
  /** Where new recordings go: "private" = private store + signed links; "unlisted" = public store, unguessable URL; "local" = dev disk. */
  clipStorage: "private" | "unlisted" | "local" | "misconfigured";
  /** Celo x402 seller: configured when X402_API_KEY and PAYTO_ADDRESS are set. Prices in 6-decimal atomic units. */
  x402: { configured: boolean; orderPriceAtomic: string; unlockPriceAtomic: string; assets: string[] };
  altana: AltanaSessionPublic | null;
  counts: { cases: number; runs: number; receipts: number; sybilChecks: number };
  latestTextileSwap: BenchReceiptLine | null;
  latestExternalPayout: BenchReceiptLine | null;
  generatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* API envelopes                                                               */
/* -------------------------------------------------------------------------- */

export type ApiErrorCode =
  | "NOT_WIRED_YET"
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "INTERNAL"
  /** Missing server env (x402 key, PayTo, Blob token…). Nothing was charged or stored. */
  | "CONFIG_REQUIRED"
  /** The Celo RPC (or the Self registry read) failed; nothing was decided. */
  | "RPC_ERROR"
  | "TX_NOT_FOUND"
  /** Self gate: missing/invalid signature, unregistered agent or stale human proof. */
  | "UNVERIFIED_AGENT"
  /** Self gate: a retest order may only be taken by the original tester's human. */
  | "NOT_RETEST_TESTER"
  /** Self gate: another agent of the same human already took this job's first attempt. */
  | "SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED"
  | "RATE_LIMITED"
  /** Admin endpoints: missing or wrong `Authorization: Bearer POCKETLAB_ADMIN_TOKEN`. */
  | "UNAUTHORIZED"
  /** An upstream service (Textile FX, Altana relay) did not answer or answered off-schema. */
  | "UPSTREAM_ERROR"
  /** A submitted tx hash failed RPC validation (reverted, wrong sender, untagged, wrong transfer). */
  | "TX_INVALID"
  /** Altana session key stopped: over cap, off allowlist, revoked or expired. */
  | AltanaRefusalCode
  /** x402: payment missing, invalid or settlement failed. */
  | "PAYMENT_REQUIRED"
  | "PAYMENT_FAILED";

export interface ApiError {
  ok: false;
  code: ApiErrorCode;
  message: string;
  endpoint?: string;
  plannedTask?: string;
  issues?: { path: string; message: string }[];
  /** Live gate log entry for Self gate decisions. */
  gate?: SybilLogPublic;
  /** Settled tx hash, when funds moved but a later step failed. */
  txHash?: string;
  /** x402 402 body: the terms to pay (also in the PAYMENT-REQUIRED header). */
  payment?: X402Terms;
  /** CONFIG_REQUIRED: names of the missing env vars (never their values). */
  missing?: string[];
  /** Altana refusals: the stored relay-simulation evidence. */
  proof?: AltanaProofPublic;
}

export interface X402Terms {
  x402Version: number;
  network: string;
  payTo: string;
  accepts: { symbol: string; asset: string; decimals: number; amount: string; extra: { name: string; version: string } }[];
}

/* -------------------------------------------------------------------------- */
/* Live rails (Task 3)                                                         */
/* -------------------------------------------------------------------------- */

export interface VerifyTagResponse {
  ok: true;
  hash: string;
  chainId: number;
  celoscanUrl: string;
  verdict: "match" | "other_tags" | "untagged";
  expectedTag: string;
  codes: string[];
  schemaId: number | null;
  sender: string | null;
  method: "verifyTx" | "raw_suffix" | "none";
  credited: boolean;
  from: string;
  to: string | null;
  receiptStatus: "success" | "reverted" | "pending";
  blockNumber: string | null;
  tagPresent: boolean;
  combinedAltana: boolean;
  lastCodeIsOurs: boolean;
}

/** A Self gate decision as shown publicly (nullifiers truncated). */
export interface SybilLogPublic {
  id: string;
  at: string;
  decision: string;
  httpStatus: number;
  jobId: string | null;
  agentAddress: string | null;
  selfAgentId: string | null;
  /** Always null in public responses: a nullifier identifies the person across every app. Kept for older clients. */
  nullifierPrefix: null;
  /** For a 429: another agent of the same person already holds this job's first-attempt slot. */
  sharedHumanWithEarlierAgent: boolean;
  /** That agent's id and address: only on PocketLab's own demo job. */
  priorSelfAgentId: string | null;
  priorAgentAddress: string | null;
  /** True when agent ids and addresses were removed (every job except the public demo job). */
  redacted: boolean;
  reason: string | null;
  codeRef: string;
}

export interface GateResponse {
  ok: true;
  decision: "allowed";
  jobId: string;
  isRetest: boolean;
  /** The signer's own agent (returned to the signer only). */
  agent: { address: string; selfAgentId: string; agentCountForHuman: string };
  gate: SybilLogPublic;
}

export interface GateLogResponse {
  ok: true;
  sybilLimit: number;
  codeRef: string;
  entries: SybilLogPublic[];
}

export interface CasesResponse {
  ok: true;
  cases: BenchCase[];
}

export interface StatusResponse {
  ok: true;
  status: SystemStatus;
}
