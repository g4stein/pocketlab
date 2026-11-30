import { connection } from "next/server";
import type { Hex } from "viem";
import { z } from "zod";

import { checkAdminBearer } from "@/lib/server/admin-auth";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { defaultReconcileDeps, reconcileIntent } from "@/lib/server/reconcile";
import { getStore } from "@/lib/store";

const Body = z
  .object({
    intentId: z.string().regex(/^pi_[0-9a-f-]{36}$/),
    txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  })
  .strict();

/**
 * POST /api/admin/reconcile — bearer POCKETLAB_ADMIN_TOKEN.
 *   GET  lists payment intents that need attention (unrecorded, indeterminate, refund owed).
 *   POST { intentId, txHash? } re-checks the settlement on Celo and applies the stored order or unlock.
 */
export async function GET(req: Request) {
  await connection();
  const auth = checkAdminBearer(req);
  if (!auth.ok) return auth.response;
  const db = await getStore().read();
  const open = db.paymentIntents.filter((i) => i.status === "settled_unrecorded" || i.status === "indeterminate" || i.status === "refund_owed");
  return json({
    ok: true,
    intents: open.map((i) => ({ id: i.id, kind: i.kind, status: i.status, payer: i.payer, amountAtomic: i.amountAtomic, asset: i.asset, txHash: i.txHash ?? null, caseId: i.caseId ?? null, note: i.note ?? null, createdAt: i.createdAt })),
  });
}

export async function POST(req: Request) {
  await connection();
  const auth = checkAdminBearer(req);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(req, 1024);
  if (!body.ok) return body.response;
  const parsed = Body.safeParse(body.value);
  if (!parsed.success) return badRequest("Send { intentId, txHash? }", parsed.error);
  const store = getStore();
  const r = await reconcileIntent({ intentId: parsed.data.intentId, txHash: parsed.data.txHash as Hex | undefined }, defaultReconcileDeps(store));
  if (!r.ok) return apiError(r.status, { code: r.code, message: r.message });
  return json({ ok: true, alreadyDone: r.alreadyDone, intent: { id: r.intent.id, status: r.intent.status, caseId: r.intent.caseId ?? null, txHash: r.intent.txHash ?? null } });
}
