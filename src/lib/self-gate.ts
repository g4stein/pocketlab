/**
 * Self Agent ID gate.
 *
 * Decides whether a tester agent may claim a QA case. A claim is allowed only when:
 *   1. the request is signed by an agent registered with Self Agent ID on Celo
 *      mainnet, with a fresh human proof (SelfAgentVerifier reads the registry), and
 *   2. no agent belonging to the same human (same Self nullifier) already holds a
 *      first-attempt claim on that case.
 *
 * Rule 2 is the per-person limit: two agents from one person share one limit,
 * because they share one nullifier.
 *
 * Every decision is appended to the SybilCheckLog with `codeRef` pointing here.
 */
import "server-only";

import { SelfAgentVerifier, type VerificationResult } from "@selfxyz/agent-sdk";
import { z } from "zod";
import {
  getStore,
  newId,
  nowIso,
  type SybilCheckLog,
  type TestRun,
} from "@/lib/store";

/** Where judges can find the decision logic. Update if the functions move. */
export const CODE_REF = {
  verify: "src/lib/self-gate.ts#verifySelfRequest",
  firstAttempt: "src/lib/self-gate.ts#decideFirstAttemptClaim",
} as const;

/* -------------------------------------------------------------------------- */
/* Verifier                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * maxAgentsPerHuman must be >= 1: at 0 the SDK skips the sybil read and returns
 * nullifier 0n, which would break the per-human rule (docs/SDK_NOTES.md §6.1).
 */
function maxAgentsPerHuman(): number {
  const n = Number(process.env.SELF_MAX_AGENTS_PER_HUMAN ?? "5");
  if (!Number.isInteger(n) || n < 1) {
    throw new Error("SELF_MAX_AGENTS_PER_HUMAN must be an integer >= 1");
  }
  return n;
}

const globalForVerifier = globalThis as unknown as { __selfVerifier?: SelfAgentVerifier };

function getVerifier(): SelfAgentVerifier {
  globalForVerifier.__selfVerifier ??= SelfAgentVerifier.create()
    .network(process.env.SELF_NETWORK === "testnet" ? "testnet" : "mainnet")
    .rpc(process.env.CELO_RPC_URL || "https://forno.celo.org")
    .sybilLimit(maxAgentsPerHuman())
    .replayProtection(true)
    .rateLimit({ perMinute: 30 })
    .build();
  return globalForVerifier.__selfVerifier;
}

export type GateDecision = SybilCheckLog["decision"];

export interface SelfCheck {
  ok: boolean;
  decision: GateDecision;
  httpStatus: 200 | 401 | 429 | 503;
  reason?: string;
  agent?: { address: string; agentId: bigint; nullifier: bigint; agentCount: bigint };
}

function classify(result: VerificationResult): Omit<SelfCheck, "ok" | "agent"> {
  const err = result.error ?? "";
  if (/rate limit/i.test(err)) return { decision: "rejected_rate_limited", httpStatus: 429, reason: err };
  if (/expired/i.test(err) && /proof/i.test(err)) return { decision: "rejected_proof_expired", httpStatus: 401, reason: err };
  if (/unavailable|rpc error/i.test(err)) return { decision: "rejected_not_verified", httpStatus: 503, reason: err };
  if (/not verified|proof provider|Human has \d+ agents/i.test(err)) {
    return { decision: "rejected_not_verified", httpStatus: 401, reason: err };
  }
  return { decision: "rejected_invalid_signature", httpStatus: 401, reason: err || "invalid signature" };
}

/**
 * Verify the `x-self-agent-*` headers against the exact raw body.
 * The agent identity comes from the signature, never from a header value.
 */
export async function verifySelfRequest(request: Request, rawBody: string): Promise<SelfCheck> {
  const h = request.headers;
  const signature = h.get("x-self-agent-signature");
  const timestamp = h.get("x-self-agent-timestamp");
  if (!signature || !timestamp) {
    return { ok: false, decision: "rejected_invalid_signature", httpStatus: 401, reason: "Missing Self agent headers" };
  }

  let result: VerificationResult;
  try {
    result = await getVerifier().verify({
      signature,
      timestamp,
      method: request.method,
      url: request.url,
      body: rawBody,
      keytype: h.get("x-self-agent-keytype") ?? undefined,
      agentKey: h.get("x-self-agent-key") ?? undefined,
    });
  } catch (err) {
    return {
      ok: false,
      decision: "rejected_not_verified",
      httpStatus: 503,
      reason: `Self registry unreachable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!result.valid) {
    return {
      ok: false,
      ...classify(result),
      agent: result.agentId
        ? { address: result.agentAddress, agentId: result.agentId, nullifier: result.nullifier, agentCount: result.agentCount }
        : undefined,
    };
  }
  if (result.nullifier === BigInt(0)) {
    // Should not happen with sybilLimit >= 1; fail closed rather than skip the per-human rule.
    return { ok: false, decision: "rejected_not_verified", httpStatus: 503, reason: "Verifier returned no human nullifier" };
  }
  return {
    ok: true,
    decision: "allowed",
    httpStatus: 200,
    agent: {
      address: result.agentAddress,
      agentId: result.agentId,
      nullifier: result.nullifier,
      agentCount: result.agentCount,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* First-attempt claim                                                         */
/* -------------------------------------------------------------------------- */

export const ClaimBodySchema = z.object({
  payoutAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  payoutToken: z.enum(["USDT", "cNGN", "IDRX", "wARS", "wBRL", "wMXN", "wCOP"]).default("USDT"),
});
export type ClaimBody = z.infer<typeof ClaimBodySchema>;

export type ClaimOutcome =
  | { ok: true; run: TestRun }
  | { ok: false; httpStatus: 401 | 404 | 409 | 429 | 503; decision: GateDecision | "case_not_claimable"; reason: string; existingRunId?: string };

/** Runs that still count against the per-human limit on a case. */
const ACTIVE_RUN_STATUSES: ReadonlySet<TestRun["status"]> = new Set([
  "claimed",
  "recording",
  "submitted",
  "accepted",
  "paying",
  "paid",
]);

/**
 * Verify the agent, then atomically check and record the first-attempt claim.
 * The check and the insert run inside one store transaction, so two parallel
 * requests from the same human cannot both pass.
 */
export async function decideFirstAttemptClaim(
  request: Request,
  rawBody: string,
  caseId: string,
  body: ClaimBody,
): Promise<ClaimOutcome> {
  const check = await verifySelfRequest(request, rawBody);
  const store = getStore();

  if (!check.ok || !check.agent) {
    await store.update((db) => {
      db.sybilLog.push({
        id: newId("syb"),
        at: nowIso(),
        agentAddress: check.agent?.address,
        selfAgentId: check.agent?.agentId ? check.agent.agentId.toString() : undefined,
        humanNullifier: check.agent?.nullifier ? check.agent.nullifier.toString() : undefined,
        agentCountForHuman: check.agent?.agentCount ? check.agent.agentCount.toString() : undefined,
        caseId,
        decision: check.decision,
        reason: check.reason,
        codeRef: CODE_REF.verify,
      });
    });
    return {
      ok: false,
      httpStatus: check.httpStatus === 200 ? 401 : check.httpStatus,
      decision: check.decision,
      reason: check.reason ?? "Agent not verified",
    };
  }

  const agent = check.agent;
  const nullifier = agent.nullifier.toString();

  return store.update<ClaimOutcome>((db) => {
    const log = (decision: GateDecision, reason?: string) =>
      db.sybilLog.push({
        id: newId("syb"),
        at: nowIso(),
        agentAddress: agent.address,
        selfAgentId: agent.agentId.toString(),
        humanNullifier: nullifier,
        agentCountForHuman: agent.agentCount.toString(),
        caseId,
        decision,
        reason,
        codeRef: CODE_REF.firstAttempt,
      });

    const qaCase = db.cases.find((c) => c.id === caseId);
    if (!qaCase || !["open", "claimed"].includes(qaCase.status) || qaCase.retestOfCaseId) {
      return {
        ok: false,
        httpStatus: 404,
        decision: "case_not_claimable",
        reason: qaCase ? `Case is ${qaCase.retestOfCaseId ? "a retest" : qaCase.status}` : "Case not found",
      };
    }

    // Per-human limit: any active first attempt by ANY agent of this human blocks a new one.
    const existing = db.runs.find(
      (r) =>
        r.caseId === caseId &&
        r.kind === "first_attempt" &&
        r.humanNullifier === nullifier &&
        ACTIVE_RUN_STATUSES.has(r.status),
    );
    if (existing) {
      const sameAgent = existing.testerAgentAddress.toLowerCase() === agent.address.toLowerCase();
      const reason = sameAgent
        ? "This agent already claimed this case"
        : "Another agent of the same verified human already claimed this case";
      log("rejected_first_attempt_already_rewarded", reason);
      return {
        ok: false,
        httpStatus: 409,
        decision: "rejected_first_attempt_already_rewarded",
        reason,
        existingRunId: existing.id,
      };
    }

    const now = nowIso();
    const run: TestRun = {
      id: newId("run"),
      caseId,
      kind: "first_attempt",
      createdAt: now,
      updatedAt: now,
      testerAgentAddress: agent.address,
      selfAgentId: agent.agentId.toString(),
      humanNullifier: nullifier,
      payoutToken: body.payoutToken,
      payoutAddress: body.payoutAddress,
      status: "claimed",
    };
    db.runs.push(run);
    qaCase.status = "claimed";
    qaCase.updatedAt = now;
    log("allowed");
    return { ok: true, run };
  });
}
