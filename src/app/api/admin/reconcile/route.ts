import { connection } from "next/server";
import type { Hex } from "viem";
import { z } from "zod";

import { checkAdminBearer } from "@/lib/server/admin-auth";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { defaultReconcileDeps, intentsNeedingAttention, reconcileIntent, releaseIntent } from "@/lib/server/reconcile";
import { getStore } from "@/lib/store";

const IntentId = z.string().regex(/^pi_[0-9a-f-]{36}$/);
const Body = z.union([
  z.object({ intentId: IntentId, txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional() }).strict(),
  z.object({ intentId: IntentId, release: z.literal(true) }).strict(),
]);

/**
 * /api/admin/reconcile — bearer POCKETLAB_ADMIN_TOKEN.
 *   GET  lists payment intents that need attention: uncertain ones (settle timed out,
 *        settled but unrecorded, or abandoned mid-settlement), which block a competing
 *        payment for the same unlock or retest, and refunds owed.
 *   POST { intentId, txHash? } re-checks the settlement on Celo and applies the stored order or unlock.
 *   POST { intentId, release: true } releases an uncertain intent that never settled
 *        (check the payer's wallet on Celoscan first), so the buyer can pay again.
 */
export async function GET(req: Request) {
  await connection();
  const auth = checkAdminBearer(req);
  if (!auth.ok) return auth.response;
  const db = await getStore().read();
  const nowMs = Date.now();
  const open = intentsNeedingAttention(db.paymentIntents, nowMs);
  return json({
    ok: true,
    intents: open.map((i) => ({
      id: i.id,
      kind: i.kind,
      status: i.status,
      ...(i.status === "reserved" ? { abandoned: true } : {}),
      payer: i.payer,
      amountAtomic: i.amountAtomic,
      asset: i.asset,
      txHash: i.txHash ?? null,
      caseId: i.caseId ?? (i.kind === "order" ? null : i.key),
      note: i.note ?? null,
      createdAt: i.createdAt,
    })),
  });
}

export async function POST(req: Request) {
  await connection();
  const auth = checkAdminBearer(req);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(req, 1024);
  if (!body.ok) return body.response;
  const parsed = Body.safeParse(body.value);
  if (!parsed.success) return badRequest("Send { intentId, txHash? } or { intentId, release: true }", parsed.error);
  const store = getStore();
  const r =
    "release" in parsed.data
      ? await releaseIntent({ intentId: parsed.data.intentId }, { store, nowMs: () => Date.now() })
      : await reconcileIntent({ intentId: parsed.data.intentId, txHash: parsed.data.txHash as Hex | undefined }, defaultReconcileDeps(store));
  if (!r.ok) return apiError(r.status, { code: r.code, message: r.message });
  return json({ ok: true, alreadyDone: r.alreadyDone, intent: { id: r.intent.id, status: r.intent.status, caseId: r.intent.caseId ?? null, txHash: r.intent.txHash ?? null } });
}
