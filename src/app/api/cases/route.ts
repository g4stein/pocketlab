import { connection } from "next/server";
import { z } from "zod";

import type { CasesResponse } from "@/lib/bench-model";
import { apiError, badRequest, json, notWiredYet, readJsonBody } from "@/lib/server/api";
import { listBenchCases } from "@/lib/server/bench";
import { unpaidCasesAllowed } from "@/lib/server/status";
import { getStore, newId, nowIso, TargetDeviceSchema, type QACase } from "@/lib/store";

export async function GET() {
  await connection();
  const db = await getStore().read();
  return json<CasesResponse>({ ok: true, cases: listBenchCases(db) });
}

const HttpUrl = z.url({ protocol: /^https?$/, hostname: z.regexes.domain }).max(2048);
const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 0x-prefixed 20-byte address");
/** $1–$10 in USD₮ atomic units (6 decimals). */
const RewardUsdt = z
  .string()
  .regex(/^\d+$/)
  .refine((v) => BigInt(v) >= BigInt(1_000_000) && BigInt(v) <= BigInt(10_000_000), "reward must be 1–10 USD₮");

const NewCaseBody = z.object({
  requesterAgentAddress: Address,
  requesterName: z.string().trim().min(1).max(80).optional(),
  releaseUrl: HttpUrl,
  task: z.string().trim().min(1).max(500),
  platform: z.enum(["ios", "android", "any"]).default("android"),
  targetDevice: TargetDeviceSchema,
  rewardUsdt: RewardUsdt,
});

const RetestBody = z.object({
  retestOfCaseId: z.string().min(1).max(100),
  rewardUsdt: RewardUsdt.optional(),
});

export async function POST(req: Request) {
  if (!unpaidCasesAllowed()) {
    return notWiredYet(
      "POST /api/cases",
      "Task 3",
      "Cases are commissioned over x402 once the paywall lands. Unfunded cases are accepted only in development or with POCKETLAB_ALLOW_UNPAID_CASES=1.",
    );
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
  const input = parsed.data;

  const created = await getStore().update((db) => {
    const at = nowIso();
    const c: QACase = {
      id: newId("case"),
      createdAt: at,
      updatedAt: at,
      requesterAgentAddress: input.requesterAgentAddress,
      requesterName: input.requesterName,
      releaseUrl: input.releaseUrl,
      task: input.task,
      platform: input.platform,
      targetDevice: input.targetDevice,
      rewardUsdt: input.rewardUsdt,
      status: "open",
    };
    db.cases.push(c);
    return c;
  });
  return json({ ok: true, case: created, funded: false }, 201);
}

async function orderRetest(input: z.infer<typeof RetestBody>) {
  const result = await getStore().update((db) => {
    const original = db.cases.find((c) => c.id === input.retestOfCaseId);
    if (!original) return { error: "NOT_FOUND" as const };
    if (original.retestOfCaseId) return { error: "IS_RETEST" as const };
    const firstRun = db.runs
      .filter((r) => r.caseId === original.id && r.kind === "first_attempt")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .at(-1);
    if (!firstRun) return { error: "NO_RUN" as const };

    const at = nowIso();
    const c: QACase = {
      id: newId("case"),
      createdAt: at,
      updatedAt: at,
      requesterAgentAddress: original.requesterAgentAddress,
      requesterErc8004AgentId: original.requesterErc8004AgentId,
      requesterName: original.requesterName,
      releaseUrl: original.releaseUrl,
      task: original.task,
      platform: original.platform,
      targetDevice: original.targetDevice,
      rewardUsdt: input.rewardUsdt ?? original.rewardUsdt,
      status: "open",
      retestOfCaseId: original.id,
      retestTesterNullifier: firstRun.humanNullifier,
    };
    db.cases.push(c);
    return { case: c };
  });

  if ("error" in result) {
    if (result.error === "NOT_FOUND") {
      return apiError(404, { code: "NOT_FOUND", message: `Case ${input.retestOfCaseId} not found` });
    }
    return badRequest(
      result.error === "IS_RETEST"
        ? "Order the retest against the original case, not a retest"
        : "This case has no Run #01 yet, so there is nothing to retest",
    );
  }
  return json({ ok: true, case: result.case, funded: false }, 201);
}
