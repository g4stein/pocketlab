/**
 * Order validation and case creation shared by POST /api/cases (unfunded, dev
 * only) and POST /api/x402/orders (paid on Celo).
 */
import "server-only";

import { z } from "zod";

import { newId, nowIso, TargetDeviceSchema, type Database, type QACase } from "@/lib/store";

const HttpUrl = z.url({ protocol: /^https?$/, hostname: z.regexes.domain }).max(2048);
const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 0x-prefixed 20-byte address");
/** $1–$10 in USD₮ atomic units (6 decimals). */
export const RewardUsdt = z
  .string()
  .regex(/^\d+$/)
  .refine((v) => BigInt(v) >= BigInt(1_000_000) && BigInt(v) <= BigInt(10_000_000), "reward must be 1–10 USD₮");

const CaseFields = {
  requesterName: z.string().trim().min(1).max(80).optional(),
  releaseUrl: HttpUrl,
  task: z.string().trim().min(1).max(500),
  platform: z.enum(["ios", "android", "any"]).default("android"),
  targetDevice: TargetDeviceSchema,
};

/** Unfunded dev order: the requester and reward come from the body. */
export const NewCaseBody = z.object({ ...CaseFields, requesterAgentAddress: Address, rewardUsdt: RewardUsdt });
/** Paid order: the requester is the x402 payer and the reward is the settled amount. */
export const PaidNewCaseBody = z.object({ ...CaseFields, requesterErc8004AgentId: z.string().regex(/^\d+$/).max(78).optional() }).strict();

export const RetestBody = z.object({ retestOfCaseId: z.string().min(1).max(100), rewardUsdt: RewardUsdt.optional() });
export const PaidRetestBody = z.object({ retestOfCaseId: z.string().min(1).max(100) }).strict();

export type RetestCheck = { ok: true; original: QACase; firstRunNullifier: string } | { ok: false; error: "NOT_FOUND" | "IS_RETEST" | "NO_RUN" | "ALREADY_ORDERED" };

/** A retest is allowed once per original case that has a Run #01. */
export function checkRetest(db: Database, originalId: string): RetestCheck {
  const original = db.cases.find((c) => c.id === originalId);
  if (!original) return { ok: false, error: "NOT_FOUND" };
  if (original.retestOfCaseId) return { ok: false, error: "IS_RETEST" };
  const firstRun = db.runs
    .filter((r) => r.caseId === original.id && r.kind === "first_attempt")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
  if (!firstRun) return { ok: false, error: "NO_RUN" };
  // One open retest at a time, so a buyer never pays twice for the same pending run.
  if (db.cases.some((c) => c.retestOfCaseId === original.id && (c.status === "open" || c.status === "claimed"))) return { ok: false, error: "ALREADY_ORDERED" };
  return { ok: true, original, firstRunNullifier: firstRun.humanNullifier };
}

export const RETEST_ERROR_TEXT: Record<Exclude<RetestCheck, { ok: true }>["error"], string> = {
  NOT_FOUND: "Case not found",
  IS_RETEST: "Order the retest against the original case, not a retest",
  NO_RUN: "This case has no Run #01 yet, so there is nothing to retest",
  ALREADY_ORDERED: "A retest for this case is already open",
};

export function newCaseRecord(input: {
  requesterAgentAddress: string;
  requesterErc8004AgentId?: string;
  requesterName?: string;
  releaseUrl: string;
  task: string;
  platform: QACase["platform"];
  targetDevice: QACase["targetDevice"];
  rewardUsdt: string;
  fundingReceiptId?: string;
}): QACase {
  const at = nowIso();
  return { id: newId("case"), createdAt: at, updatedAt: at, status: "open", ...input };
}

export function retestCaseRecord(original: QACase, firstRunNullifier: string, rewardUsdt: string, extra: { fundingReceiptId?: string; requesterAgentAddress?: string } = {}): QACase {
  const at = nowIso();
  return {
    id: newId("case"),
    createdAt: at,
    updatedAt: at,
    requesterAgentAddress: extra.requesterAgentAddress ?? original.requesterAgentAddress,
    requesterErc8004AgentId: original.requesterErc8004AgentId,
    requesterName: original.requesterName,
    releaseUrl: original.releaseUrl,
    task: original.task,
    platform: original.platform,
    targetDevice: original.targetDevice,
    rewardUsdt,
    status: "open",
    retestOfCaseId: original.id,
    retestTesterNullifier: firstRunNullifier,
    fundingReceiptId: extra.fundingReceiptId,
  };
}
