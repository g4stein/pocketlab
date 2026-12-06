import type { NextRequest } from "next/server";

import { apiError, json } from "@/lib/server/api";
import { isCaseUnlockedFor } from "@/lib/server/bench";
import { BUYER_HEADERS, verifyBuyerRequest } from "@/lib/server/buyer-auth";
import { applyPaidUnlock, buildReport, defaultClipLinkContext, precheckUnlock, privateClipNeedsSecret, reserveUnlock, type FlowError } from "@/lib/server/paid-flows";
import { publicReceipt } from "@/lib/server/x402-receipts";
import { getStore } from "@/lib/store";
import { handlePaidRequest } from "@/lib/x402-celo";

/** Shorter than PAYMENT_INTENT_TTL_MS (3 min), see the orders route. */
export const maxDuration = 60;

const ORDER_ID = /^[A-Za-z0-9_-]{1,100}$/;

const flowError = (e: FlowError) => apiError(e.status, { code: e.code, message: e.message });

/**
 * x402-protected unlock of one completed recording: the clip playback link
 * (a 10-minute signed /api/clips link for private clips, the unlisted Blob URL
 * for legacy public ones) plus the timestamped failure report. The unlock is PRIVATE to the buyer who ordered
 * the test (the order's x402 payer); it never makes the clip public.
 *
 *   - Only the ordering buyer's wallet may pay. Any other payer is refused
 *     after verification and before settlement (403, nothing charged).
 *   - A buyer who already unlocked gets the report again for free, either by
 *     sending the buyer signature headers (x-pocketlab-buyer / -timestamp /
 *     -signature over "PocketLab unlock") or by re-sending a signed payment,
 *     which is verified and then cancelled.
 *   - Two concurrent unlock payments cannot both settle: the first reserves the
 *     unlock inside an atomic store update; the second gets 409 before settling.
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/x402/results/[orderId]/unlock">) {
  const { orderId } = await ctx.params;
  const origin = req.nextUrl.origin;

  return handlePaidRequest<{ orderId: string }>(req, {
    kind: "unlock",
    prepare: async () => {
      if (!ORDER_ID.test(orderId)) return { ok: false, response: apiError(400, { code: "BAD_REQUEST", message: "Invalid order id" }) };
      const db = await getStore().read();
      const err = precheckUnlock(db, orderId);
      if (err) return { ok: false, response: flowError(err) };
      // A private clip is only playable through a signed link: without the secret, refuse before any payment.
      if (privateClipNeedsSecret(db, orderId, defaultClipLinkContext())) {
        return {
          ok: false,
          response: apiError(503, { code: "CONFIG_REQUIRED", message: "This recording is private and the server cannot mint playback links (CLIP_URL_SECRET). Nothing was charged.", missing: ["CLIP_URL_SECRET"] }),
        };
      }
      const c = db.cases.find((x) => x.id === orderId)!;

      // Free re-read for the buyer who already paid, proven by their signature.
      const auth = await verifyBuyerRequest(req.headers, { action: "unlock", orderId });
      if (auth.ok && isCaseUnlockedFor(db, c, auth.address)) {
        return { ok: false, response: json({ ok: true, alreadyUnlocked: true, report: buildReport(db, orderId, origin) }) };
      }
      if (!auth.ok && !auth.absent) return { ok: false, response: apiError(401, { code: "UNAUTHORIZED", message: `${auth.message} Nothing was charged.` }) };
      const hasPayment = Boolean(req.headers.get("payment-signature") ?? req.headers.get("x-payment"));
      if (isCaseUnlockedFor(db, c, c.requesterAgentAddress) && !hasPayment) {
        return {
          ok: false,
          response: apiError(409, {
            code: "CONFLICT",
            message: `This order is already unlocked by its buyer. Re-read it for free by signing "PocketLab unlock" (headers ${Object.values(BUYER_HEADERS).join(", ")}). Nothing was charged.`,
          }),
        };
      }
      return { ok: true, value: { orderId } };
    },

    reserve: async ({ orderId: id }, payer) => {
      const r = await getStore().update((db) => {
        const res = reserveUnlock(db, id, payer);
        return res.ok ? res : { ...res, report: res.alreadyUnlocked ? buildReport(db, id, origin) : null };
      });
      if (r.ok) return { ok: true, intentId: r.intent.id };
      if (r.alreadyUnlocked) return { ok: false, response: json({ ok: true, alreadyUnlocked: true, charged: false, report: r.report }) };
      return { ok: false, response: flowError(r.error) };
    },

    fulfil: async ({ orderId: id }, s, intentId) => {
      const out = await getStore().update((db) => ({ ...applyPaidUnlock(db, intentId, id, s), report: buildReport(db, id, origin) }));
      return {
        status: 200,
        body: {
          ok: true,
          alreadyUnlocked: false,
          ...(out.duplicate ? { note: "This buyer had already unlocked the order; the payment is recorded as a refund owed." } : {}),
          report: out.report,
          receipt: publicReceipt(s),
        },
      };
    },
  });
}
