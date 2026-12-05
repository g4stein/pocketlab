import type { NextRequest } from "next/server";

import { apiError, badRequest, readJsonBody } from "@/lib/server/api";
import { PaidNewCaseBody, PaidRetestBody } from "@/lib/server/orders";
import { applyPaidOrder, precheckOrder, reserveOrder, type FlowError, type PaidOrder } from "@/lib/server/paid-flows";
import { publicReceipt } from "@/lib/server/x402-receipts";
import { getStore } from "@/lib/store";
import { handlePaidRequest } from "@/lib/x402-celo";

const flowError = (e: FlowError) => apiError(e.status, { code: e.code, message: e.message });

/**
 * Shorter than PAYMENT_INTENT_TTL_MS (3 min): a reservation still `reserved`
 * after its TTL belongs to a function that died, so it is treated as uncertain.
 */
export const maxDuration = 60;

/**
 * x402-protected order endpoint (Celo mainnet, exact scheme).
 *
 * Body (JSON), validated BEFORE any payment is requested:
 *   new:    { releaseUrl, task, platform?, targetDevice: { viewport, network }, requesterName?, requesterErc8004AgentId? }
 *   retest: { retestOfCaseId }
 *
 * Unpaid → 402 with PAYMENT-REQUIRED (USD₮ / USDC / USA₮). Paid → the payment is
 * verified, the order is re-checked and reserved (a retest that is already
 * open or in flight is refused here, before anything settles), the facilitator
 * settles, then the case is stored with the real tx hash, payer, asset and amount.
 * 503 CONFIG_REQUIRED until X402_API_KEY and PAYTO_ADDRESS are set.
 */
export async function POST(req: NextRequest) {
  return handlePaidRequest<PaidOrder>(req, {
    kind: "order",
    prepare: async () => {
      const body = await readJsonBody(req.clone());
      if (!body.ok) return { ok: false, response: body.response };
      const raw = body.value;
      let order: PaidOrder;
      if (raw && typeof raw === "object" && "retestOfCaseId" in raw) {
        const parsed = PaidRetestBody.safeParse(raw);
        if (!parsed.success) return { ok: false, response: badRequest("Invalid retest order", parsed.error) };
        order = { type: "retest", originalId: parsed.data.retestOfCaseId };
      } else {
        const parsed = PaidNewCaseBody.safeParse(raw);
        if (!parsed.success) return { ok: false, response: badRequest("Invalid case order", parsed.error) };
        order = { type: "new", input: parsed.data };
      }
      const err = precheckOrder(await getStore().read(), order, Date.now());
      return err ? { ok: false, response: flowError(err) } : { ok: true, value: order };
    },

    reserve: async (order, ctx) => {
      const r = await getStore().update((db) => reserveOrder(db, order, ctx));
      return r.ok ? { ok: true, intentId: r.intent.id } : { ok: false, response: flowError(r.error) };
    },

    fulfil: async (order, s, intentId) => {
      const out = await getStore().update((db) => applyPaidOrder(db, intentId, order, s));
      if (!out.created) {
        return {
          status: 409,
          body: { ok: false, code: "CONFLICT", message: `Payment settled but the retest could not be opened: ${out.conflict}. It is recorded as a refund owed (intent ${intentId}).`, intentId, receipt: publicReceipt(s) },
        };
      }
      const c = out.created;
      return {
        status: 201,
        body: {
          ok: true,
          funded: true,
          case: { id: c.id, status: c.status, task: c.task, releaseUrl: c.releaseUrl, retestOfCaseId: c.retestOfCaseId ?? null, rewardAtomic: c.rewardUsdt },
          receipt: publicReceipt(s),
          next: { unlock: `/api/x402/results/${c.id}/unlock`, accept: `/api/orders/${c.id}/accept`, bench: "/#bench" },
        },
      };
    },
  });
}
