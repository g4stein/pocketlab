import { connection } from "next/server";
import { z } from "zod";

import { acceptSubmission, executePayout, publicPayout } from "@/lib/server/auto-payout";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { BUYER_HEADERS, verifyBuyerRequest } from "@/lib/server/buyer-auth";
import { getStore, type Payout } from "@/lib/store";

/** A Textile corridor payout is two relay executes plus receipts; leave room for both. */
export const maxDuration = 120;

const ORDER_ID = /^[A-Za-z0-9_-]{1,100}$/;
const AcceptBody = z.object({ submissionId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) }).strict();

const STATUS_CODE: Record<Payout["status"], number> = {
  paid: 200,
  processing: 202,
  needs_review: 202,
  partial: 502,
  failed: 502,
};

/**
 * The buyer accepts a submitted run, and the agent pays the tester.
 *
 * Auth: the buyer who ordered the test signs (EIP-191)
 *   "PocketLab accept\norder: <orderId>\nsubmission: <submissionId>\ntimestamp: <unix ms>"
 * and sends x-pocketlab-buyer / x-pocketlab-timestamp / x-pocketlab-signature.
 * Body: { submissionId } (the one the buyer reviewed after the paid unlock).
 *
 * Then, under the Altana session key (spend caps, allowlist, expiry enforced):
 *   USD₮ payout   → ERC-20 transfer to the tester's signed payout address;
 *   local payout  → Textile FX swap USD₮ → cNGN/wBRL/wARS/wMXN/wCOP/IDRX, then transfer.
 *
 * Idempotent: calling again returns the stored payout, or retries one that
 * failed before broadcasting (or resumes the transfer after a partial swap).
 */
export async function POST(req: Request, ctx: RouteContext<"/api/orders/[orderId]/accept">) {
  await connection();
  const { orderId } = await ctx.params;
  if (!ORDER_ID.test(orderId)) return apiError(400, { code: "BAD_REQUEST", message: "Invalid order id" });

  const body = await readJsonBody(req, 1024);
  if (!body.ok) return body.response;
  const parsed = AcceptBody.safeParse(body.value);
  if (!parsed.success) return badRequest("Send { submissionId }", parsed.error);
  const { submissionId } = parsed.data;

  const auth = await verifyBuyerRequest(req.headers, { action: "accept", orderId, submissionId });
  if (!auth.ok) {
    return apiError(401, {
      code: "UNAUTHORIZED",
      message: `${auth.message} Sign "PocketLab accept\\norder: ${orderId}\\nsubmission: ${submissionId}\\ntimestamp: <unix ms>" with the ordering wallet and send ${Object.values(BUYER_HEADERS).join(", ")}.`,
    });
  }

  const store = getStore();
  const claim = await store.update((db) => acceptSubmission(db, { orderId, submissionId, buyer: auth.address, nowMs: Date.now() }));
  if (!claim.ok) return apiError(claim.error.status, { code: claim.error.code, message: claim.error.message });

  const payout = claim.execute ? await executePayout(store, claim.payout.id) : claim.payout;
  return json({ ok: payout.status === "paid", accepted: true, orderId, payout: publicPayout(payout) }, STATUS_CODE[payout.status]);
}
