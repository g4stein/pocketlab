import { connection } from "next/server";
import { z } from "zod";

import type { GateLogResponse, GateResponse } from "@/lib/bench-model";
import { repoBlobUrl, SELF_GATE_REF } from "@/lib/repo-refs";
import { apiError, badRequest, json } from "@/lib/server/api";
import { readSybilLimit } from "@/lib/server/self-config";
import { gateErrorBody, nullifierPrefix, toPublicLog, verifyTesterAgentForJob } from "@/lib/self-gate";
import { getStore } from "@/lib/store";

/** Demo job for the three-lane gate check. Real jobs are case ids. */
const DEMO_JOB_ID = "gate-demo";

const Body = z
  .object({ jobId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional() })
  .strict()
  .optional();

/**
 * Live Self Agent ID gate check.
 *
 *   POST (signed with x-self-agent-* headers, body optional: {"jobId":"…"})
 *     200 allowed · 403 UNVERIFIED_AGENT · 429 SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED
 *   POST unsigned (e.g. the bench button or a bare curl) → real 403, logged.
 *   GET → the latest gate log entries (nullifiers truncated).
 *
 * The demo lanes are driven by `npm run self:demo` with two Self-registered
 * agent keys of the same human. Nothing here fakes a passing proof.
 */
export async function POST(req: Request) {
  const raw = await req.clone().text();
  if (raw.length > 1024) return apiError(413, { code: "PAYLOAD_TOO_LARGE", message: "Body exceeds 1024 bytes" });
  let parsedBody: unknown = undefined;
  if (raw.trim()) {
    try {
      parsedBody = JSON.parse(raw);
    } catch {
      return badRequest("Body is not valid JSON");
    }
  }
  const parsed = Body.safeParse(parsedBody);
  if (!parsed.success) return badRequest("Invalid gate request", parsed.error);
  const jobId = parsed.data?.jobId ?? DEMO_JOB_ID;

  const db = await getStore().read();
  const isRetest = Boolean(db.cases.find((c) => c.id === jobId)?.retestOfCaseId);

  const r = await verifyTesterAgentForJob(req, jobId, isRetest, { signedBody: raw });
  if (!r.ok) return json(gateErrorBody(r), r.status);
  return json<GateResponse>({
    ok: true,
    decision: "allowed",
    jobId,
    isRetest,
    agent: {
      address: r.tester.agentAddress,
      selfAgentId: r.tester.selfAgentId,
      nullifierPrefix: nullifierPrefix(r.tester.humanNullifier),
      agentCountForHuman: r.tester.agentCountForHuman,
    },
    gate: toPublicLog(r.log),
  });
}

export async function GET() {
  await connection();
  const db = await getStore().read();
  const limit = readSybilLimit();
  return json<GateLogResponse>({
    ok: true,
    sybilLimit: limit.ok ? limit.value : 0,
    codeRef: repoBlobUrl(SELF_GATE_REF),
    entries: db.sybilLog.slice(-20).reverse().map(toPublicLog),
  });
}
