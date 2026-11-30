import { connection } from "next/server";
import type { z } from "zod";

import type { CasesResponse } from "@/lib/bench-model";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { listBenchCases } from "@/lib/server/bench";
import { checkRetest, NewCaseBody, newCaseRecord, RETEST_ERROR_TEXT, RetestBody, retestCaseRecord } from "@/lib/server/orders";
import { unpaidCasesAllowed } from "@/lib/server/status";
import { getStore } from "@/lib/store";

export async function GET() {
  await connection();
  const db = await getStore().read();
  return json<CasesResponse>({ ok: true, cases: listBenchCases(db, { unpaidUnlocked: unpaidCasesAllowed() }) });
}

/**
 * Unfunded orders, for local development only (or POCKETLAB_ALLOW_UNPAID_CASES=1).
 * Paid orders go through POST /api/x402/orders.
 */
export async function POST(req: Request) {
  if (!unpaidCasesAllowed()) {
    return apiError(403, {
      code: "PAYMENT_REQUIRED",
      endpoint: "POST /api/cases",
      message: "Unfunded orders are disabled on this deployment. Commission the test over x402: POST /api/x402/orders (see /api/agent-card.json).",
    });
  }

  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const raw = body.value;

  if (raw && typeof raw === "object" && "retestOfCaseId" in raw) {
    const parsed = RetestBody.safeParse(raw);
    if (!parsed.success) return badRequest("Invalid retest order", parsed.error);
    return orderRetest(parsed.data);
  }

  const parsed = NewCaseBody.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid case order", parsed.error);
  const created = await getStore().update((db) => {
    const c = newCaseRecord(parsed.data);
    db.cases.push(c);
    return c;
  });
  return json({ ok: true, case: created, funded: false }, 201);
}

async function orderRetest(input: z.infer<typeof RetestBody>) {
  const result = await getStore().update((db) => {
    const check = checkRetest(db, input.retestOfCaseId);
    if (!check.ok) return check;
    const c = retestCaseRecord(check.original, check.firstRunNullifier, input.rewardUsdt ?? check.original.rewardUsdt);
    db.cases.push(c);
    return { ok: true as const, case: c };
  });

  if (!result.ok) {
    if (result.error === "NOT_FOUND") return apiError(404, { code: "NOT_FOUND", message: `Case ${input.retestOfCaseId} not found` });
    if (result.error === "ALREADY_ORDERED") return apiError(409, { code: "CONFLICT", message: RETEST_ERROR_TEXT.ALREADY_ORDERED });
    return badRequest(RETEST_ERROR_TEXT[result.error]);
  }
  return json({ ok: true, case: result.case, funded: false }, 201);
}
