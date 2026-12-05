/**
 * Self Agent ID gate for tester agents (Self track evidence).
 *
 * Server-only: @selfxyz/agent-sdk brings ethers v6, which must never reach a
 * client bundle. Every decision is appended to the store's `sybilLog` with the
 * `file:line` of `verifyTesterAgentForJob` (SELF_GATE_REF in src/lib/repo-refs.ts;
 * a unit test fails if that anchor drifts).
 *
 * Verification runs against Celo mainnet only:
 *   SelfAgentRegistry 0xaC3DF9ABf80d0F5c020C06B04Cced27763355944, RPC CELO_RPC_URL || forno.
 */
import "server-only";

import { HEADERS, SelfAgentVerifier, type VerificationResult } from "@selfxyz/agent-sdk";
import { getAddress, parseAbi } from "viem";

import { getCeloPublicClient } from "@/lib/attribution";
import type { ApiErrorCode, SybilLogPublic } from "@/lib/bench-model";
import { CONTRACTS } from "@/lib/celo-config";
import { SELF_GATE_REF } from "@/lib/repo-refs";
import { readSybilLimit } from "@/lib/server/self-config";
import { getStore, newId, nowIso, type Database, type JobClaim, type Store, type SybilCheckLog } from "@/lib/store";

const GATE_CODE_REF = `${SELF_GATE_REF.path}:${SELF_GATE_REF.line}`;
/** Oldest gate log entries are dropped past this, so unsigned spam cannot grow the store without bound. */
const MAX_LOG_ENTRIES = 500;
const JOB_ID = /^[A-Za-z0-9_-]{1,100}$/;

const SELF_REGISTRY_PROOF_ABI = parseAbi([
  "function hasHumanProof(uint256 agentId) view returns (bool)",
  "function isProofFresh(uint256 agentId) view returns (bool)",
]);

/* -------------------------------------------------------------------------- */
/* Dependencies (real by default; tests inject doubles explicitly)              */
/* -------------------------------------------------------------------------- */

export interface GateDeps {
  verifier: Pick<SelfAgentVerifier, "verify">;
  /** Direct registry read, independent of the SDK's cached status. */
  readHumanProof: (agentId: bigint) => Promise<{ hasHumanProof: boolean; isProofFresh: boolean }>;
  store: Store;
}

export class GateConfigError extends Error {}

let verifier: SelfAgentVerifier | undefined;

/** Lazily built mainnet verifier. Throws GateConfigError for an unsafe sybil limit. */
export function getSelfVerifier(): SelfAgentVerifier {
  if (verifier) return verifier;
  const limit = readSybilLimit();
  if (!limit.ok) throw new GateConfigError(limit.message);
  verifier = SelfAgentVerifier.create()
    .network("mainnet")
    .registry(CONTRACTS.selfAgentRegistry)
    .rpc(process.env.CELO_RPC_URL?.trim() || "https://forno.celo.org")
    // >= 2: the SDK returns the human nullifier, and a person's second agent is
    // still served so it can be held to the shared first-attempt limit below.
    .sybilLimit(limit.value)
    .replayProtection(true)
    .rateLimit({ perMinute: 30 })
    .build();
  return verifier;
}

export async function readHumanProofOnChain(agentId: bigint) {
  const client = getCeloPublicClient();
  const [hasHumanProof, isProofFresh] = await Promise.all([
    client.readContract({ address: CONTRACTS.selfAgentRegistry, abi: SELF_REGISTRY_PROOF_ABI, functionName: "hasHumanProof", args: [agentId] }),
    client.readContract({ address: CONTRACTS.selfAgentRegistry, abi: SELF_REGISTRY_PROOF_ABI, functionName: "isProofFresh", args: [agentId] }),
  ]);
  return { hasHumanProof, isProofFresh };
}

function defaultDeps(): GateDeps {
  return { verifier: getSelfVerifier(), readHumanProof: readHumanProofOnChain, store: getStore() };
}

/* -------------------------------------------------------------------------- */
/* Results                                                                      */
/* -------------------------------------------------------------------------- */

export interface VerifiedTester {
  agentAddress: `0x${string}`;
  selfAgentId: string;
  /** Full human nullifier (base-10). Server-side only; never returned to clients. */
  humanNullifier: string;
  agentCountForHuman: string;
}

export type GateResult =
  | { ok: true; status: 200; tester: VerifiedTester; claim: JobClaim; log: SybilCheckLog; reentry: boolean }
  | { ok: false; status: 400 | 403 | 409 | 429 | 503; code: ApiErrorCode; message: string; log: SybilCheckLog | null };

export interface GateOptions {
  /**
   * The exact string the agent signed. Defaults to the raw request body. Multipart
   * submissions sign their `manifest` field instead (it carries the clip's SHA-256).
   */
  signedBody?: string;
  deps?: GateDeps;
}

export const nullifierPrefix = (n: string) => (n.length > 10 ? `${n.slice(0, 10)}…` : n);

/* -------------------------------------------------------------------------- */
/* The gate                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Decides whether a tester agent may take (or submit) job `jobId`. In order:
 *
 *  1. Live Self signature: `x-self-agent-*` headers over (timestamp, method,
 *     path+query, keccak(body)); signer recovered, never trusted from headers;
 *     replay + per-agent rate limit (SelfAgentVerifier, mainnet registry).
 *  2. On-chain human proof: the SDK's isVerifiedAgent/isProofFresh, then our
 *     own registry read of `hasHumanProof(agentId) && isProofFresh(agentId)`.
 *     Any failure → 403 UNVERIFIED_AGENT.
 *  3. Human nullifier must be non-zero (a zero means the sybil check is off,
 *     which would let every agent look like a different person).
 *  4. Shared per-human limit, checked and claimed in ONE store update:
 *       first attempt: if any OTHER agent of this nullifier already claimed
 *       `jobId`, → 429 SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED (both agentIds logged).
 *       The same agent coming back (upload token, then submit) is a re-entry.
 *       retest: only the human the developer re-hired (case.retestTesterNullifier).
 *
 * Every outcome, allowed or not, is written to `sybilLog`.
 */
export async function verifyTesterAgentForJob(request: Request, jobId: string, isRetest: boolean, options: GateOptions = {}): Promise<GateResult> {
  if (!JOB_ID.test(jobId)) return { ok: false, status: 400, code: "BAD_REQUEST", message: "Invalid job id", log: null };

  let deps: GateDeps;
  try {
    deps = options.deps ?? defaultDeps();
  } catch (err) {
    if (err instanceof GateConfigError) return { ok: false, status: 503, code: "CONFIG_REQUIRED", message: err.message, log: null };
    throw err;
  }
  const base = { jobId, caseId: jobId, isRetest };

  // 1. Signature headers present? An unsigned request is a bot by definition here.
  const signature = request.headers.get(HEADERS.SIGNATURE);
  const timestamp = request.headers.get(HEADERS.TIMESTAMP);
  if (!signature || !timestamp) {
    const log = await appendLog(deps.store, {
      ...base,
      decision: "rejected_invalid_signature",
      httpStatus: 403,
      reason: `Unsigned request: missing ${HEADERS.SIGNATURE} / ${HEADERS.TIMESTAMP}. No Self Agent ID was presented.`,
    });
    return { ok: false, status: 403, code: "UNVERIFIED_AGENT", message: log.reason!, log };
  }

  const body = options.signedBody ?? (await request.clone().text());
  let result: VerificationResult;
  try {
    result = await deps.verifier.verify({
      signature,
      timestamp,
      method: request.method,
      url: request.url,
      body,
      keytype: request.headers.get(HEADERS.KEYTYPE) ?? undefined,
      agentKey: request.headers.get(HEADERS.KEY) ?? undefined,
    });
  } catch {
    const log = await appendLog(deps.store, { ...base, decision: "error_rpc", httpStatus: 503, reason: "Self registry read failed (Celo RPC). Nothing was allowed." });
    return { ok: false, status: 503, code: "RPC_ERROR", message: log.reason!, log };
  }

  const who = {
    agentAddress: isHexAddress(result.agentAddress) ? getAddress(result.agentAddress) : undefined,
    selfAgentId: result.agentId > BigInt(0) ? result.agentId.toString() : undefined,
    agentCountForHuman: result.agentCount > BigInt(0) ? result.agentCount.toString() : undefined,
    nullifierPrefix: result.nullifier > BigInt(0) ? nullifierPrefix(result.nullifier.toString()) : undefined,
  };

  // The signer is recovered from the signature. If it differs from the claimed
  // x-self-agent-address, the body, URL or timestamp was altered in transit.
  const claimed = request.headers.get(HEADERS.ADDRESS);
  if (claimed && who.agentAddress && claimed.toLowerCase() !== who.agentAddress.toLowerCase()) {
    const log = await appendLog(deps.store, {
      ...base,
      decision: "rejected_invalid_signature",
      httpStatus: 403,
      reason: "Signature does not recover to x-self-agent-address: the signed body, URL or timestamp was altered.",
    });
    return { ok: false, status: 403, code: "UNVERIFIED_AGENT", message: log.reason!, log };
  }

  if (!result.valid) {
    const { decision, status, code } = classifySdkError(result.error ?? "");
    const log = await appendLog(deps.store, { ...base, ...who, decision, httpStatus: status, reason: `Self verifier: ${result.error ?? "invalid"}` });
    return { ok: false, status, code, message: log.reason!, log };
  }

  // 2. Explicit on-chain human proof (belt and braces over the SDK's cached read).
  let proof: { hasHumanProof: boolean; isProofFresh: boolean };
  try {
    proof = await deps.readHumanProof(result.agentId);
  } catch {
    const log = await appendLog(deps.store, { ...base, ...who, decision: "error_rpc", httpStatus: 503, reason: "hasHumanProof/isProofFresh read failed (Celo RPC). Nothing was allowed." });
    return { ok: false, status: 503, code: "RPC_ERROR", message: log.reason!, log };
  }
  if (!proof.hasHumanProof || !proof.isProofFresh) {
    const log = await appendLog(deps.store, {
      ...base,
      ...who,
      decision: proof.hasHumanProof ? "rejected_proof_expired" : "rejected_not_verified",
      httpStatus: 403,
      reason: proof.hasHumanProof ? "Human proof is stale (isProofFresh = false)." : "Agent has no human proof on the Self registry (hasHumanProof = false).",
    });
    return { ok: false, status: 403, code: "UNVERIFIED_AGENT", message: log.reason!, log };
  }

  // 3. A zero nullifier would make every agent look like a new human. Refuse.
  if (result.nullifier === BigInt(0) || !who.agentAddress || !who.selfAgentId) {
    const log = await appendLog(deps.store, {
      ...base,
      ...who,
      decision: "rejected_not_verified",
      httpStatus: 403,
      reason: "Verifier returned an empty human nullifier or agent id; refusing (is the sybil limit 0?).",
    });
    return { ok: false, status: 403, code: "UNVERIFIED_AGENT", message: log.reason!, log };
  }

  const tester: VerifiedTester = {
    agentAddress: who.agentAddress,
    selfAgentId: who.selfAgentId,
    humanNullifier: result.nullifier.toString(),
    agentCountForHuman: result.agentCount.toString(),
  };

  // 4. Shared per-human limit: read and claim atomically.
  return deps.store.update((db): GateResult => {
    const at = nowIso();
    const log = (entry: Omit<SybilCheckLog, "id" | "at" | "codeRef">) => pushLog(db, { ...base, ...who, ...entry }, at);

    if (isRetest) {
      const job = db.cases.find((c) => c.id === jobId);
      if (!job?.retestOfCaseId) {
        const entry = log({ decision: "rejected_not_retest_tester", httpStatus: 409, reason: "This job is not a retest order." });
        return { ok: false, status: 409, code: "CONFLICT", message: entry.reason!, log: entry };
      }
      if (job.retestTesterNullifier !== tester.humanNullifier) {
        const entry = log({ decision: "rejected_not_retest_tester", httpStatus: 403, reason: "The developer re-hired a different human for this retest." });
        return { ok: false, status: 403, code: "NOT_RETEST_TESTER", message: entry.reason!, log: entry };
      }
      const existing = db.jobClaims.find((c) => c.jobId === jobId && c.kind === "retest" && c.humanNullifier === tester.humanNullifier);
      const claim = existing ?? addClaim(db, jobId, "retest", tester, at);
      const entry = log({ decision: "allowed", httpStatus: 200, reason: existing ? "Retest re-entry by the re-hired human." : "Retest: the original tester's human, re-hired by the developer." });
      return { ok: true, status: 200, tester, claim, log: entry, reentry: Boolean(existing) };
    }

    const prior = priorFirstAttempt(db, jobId, tester.humanNullifier);
    if (prior && prior.agentAddress.toLowerCase() !== tester.agentAddress.toLowerCase()) {
      const entry = log({
        decision: "rejected_first_attempt_already_rewarded",
        httpStatus: 429,
        priorAgentAddress: prior.agentAddress,
        priorSelfAgentId: prior.selfAgentId,
        reason: `Same human as agent #${prior.selfAgentId}, which already holds this job's first attempt. One first-attempt reward per human.`,
      });
      return { ok: false, status: 429, code: "SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED", message: entry.reason!, log: entry };
    }
    const claim = prior?.claim ?? addClaim(db, jobId, "first_attempt", tester, at);
    const entry = log({ decision: "allowed", httpStatus: 200, reason: prior ? "Re-entry by the agent that holds this human's first attempt." : "Verified human; first attempt slot claimed." });
    return { ok: true, status: 200, tester, claim, log: entry, reentry: Boolean(prior) };
  });
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                      */
/* -------------------------------------------------------------------------- */

const isHexAddress = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

function classifySdkError(error: string): { decision: SybilCheckLog["decision"]; status: 403 | 429 | 503; code: ApiErrorCode } {
  if (/rpc error/i.test(error)) return { decision: "error_rpc", status: 503, code: "RPC_ERROR" };
  if (/rate limit/i.test(error)) return { decision: "rejected_rate_limited", status: 429, code: "RATE_LIMITED" };
  if (/human has \d+ agents/i.test(error)) return { decision: "rejected_agent_limit", status: 403, code: "UNVERIFIED_AGENT" };
  if (/expired/i.test(error) && /proof/i.test(error)) return { decision: "rejected_proof_expired", status: 403, code: "UNVERIFIED_AGENT" };
  if (/not verified|not registered|provider/i.test(error)) return { decision: "rejected_not_verified", status: 403, code: "UNVERIFIED_AGENT" };
  return { decision: "rejected_invalid_signature", status: 403, code: "UNVERIFIED_AGENT" };
}

/** A first-attempt hold on `jobId` by this human: a gate claim, or a run stored before claims existed. */
function priorFirstAttempt(db: Database, jobId: string, nullifier: string): { claim?: JobClaim; agentAddress: string; selfAgentId: string } | null {
  const claim = db.jobClaims.find((c) => c.jobId === jobId && c.kind === "first_attempt" && c.humanNullifier === nullifier);
  if (claim) return { claim, agentAddress: claim.agentAddress, selfAgentId: claim.selfAgentId };
  const run = db.runs.find((r) => r.caseId === jobId && r.kind === "first_attempt" && r.humanNullifier === nullifier);
  return run ? { agentAddress: run.testerAgentAddress, selfAgentId: run.selfAgentId } : null;
}

function addClaim(db: Database, jobId: string, kind: JobClaim["kind"], t: VerifiedTester, at: string): JobClaim {
  const claim: JobClaim = { id: newId("claim"), createdAt: at, jobId, kind, humanNullifier: t.humanNullifier, agentAddress: t.agentAddress, selfAgentId: t.selfAgentId };
  db.jobClaims.push(claim);
  return claim;
}

function pushLog(db: Database, entry: Omit<SybilCheckLog, "id" | "at" | "codeRef">, at = nowIso()): SybilCheckLog {
  const full: SybilCheckLog = { id: newId("gate"), at, codeRef: GATE_CODE_REF, ...entry };
  db.sybilLog.push(full);
  if (db.sybilLog.length > MAX_LOG_ENTRIES) db.sybilLog.splice(0, db.sybilLog.length - MAX_LOG_ENTRIES);
  return full;
}

function appendLog(store: Store, entry: Omit<SybilCheckLog, "id" | "at" | "codeRef">): Promise<SybilCheckLog> {
  return store.update((db) => pushLog(db, entry));
}

/** The public Sybil demo job, signed by PocketLab's own agents (#252 and #254). Its log entries keep their agent ids. */
export const PUBLIC_DEMO_JOB_ID = "gate-demo";

const redactIds = (s: string) => s.replace(/0x[0-9a-fA-F]{40}/g, "0x…").replace(/#\d+/g, "#…");

/**
 * Public shape for API responses. Never carries a nullifier (not even a
 * prefix): it is the same for every agent a person registers, in every app.
 * Agent ids and addresses are kept only for PocketLab's own demo job; for real
 * jobs the log says what happened ("same human as an earlier agent") without
 * saying who.
 */
export function toPublicLog(e: SybilCheckLog): SybilLogPublic {
  const jobId = e.jobId ?? e.caseId ?? null;
  const reveal = jobId === PUBLIC_DEMO_JOB_ID;
  return {
    id: e.id,
    at: e.at,
    decision: e.decision,
    httpStatus: e.httpStatus ?? (e.decision === "allowed" ? 200 : 403),
    jobId,
    agentAddress: reveal ? (e.agentAddress ?? null) : null,
    selfAgentId: reveal ? (e.selfAgentId ?? null) : null,
    nullifierPrefix: null,
    sharedHumanWithEarlierAgent: Boolean(e.priorSelfAgentId || e.priorAgentAddress),
    priorSelfAgentId: reveal ? (e.priorSelfAgentId ?? null) : null,
    priorAgentAddress: reveal ? (e.priorAgentAddress ?? null) : null,
    redacted: !reveal,
    reason: e.reason ? (reveal ? e.reason : redactIds(e.reason)) : null,
    codeRef: e.codeRef,
  };
}

/** JSON body for a refused gate decision. */
export function gateErrorBody(r: Extract<GateResult, { ok: false }>) {
  return { ok: false as const, code: r.code, message: r.message, ...(r.log ? { gate: toPublicLog(r.log) } : {}) };
}
