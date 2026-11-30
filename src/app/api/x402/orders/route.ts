import type { NextRequest } from "next/server";
import { z } from "zod";

import { apiError, badRequest, readJsonBody } from "@/lib/server/api";
import { checkRetest, newCaseRecord, PaidNewCaseBody, PaidRetestBody, RETEST_ERROR_TEXT, retestCaseRecord } from "@/lib/server/orders";
import { publicReceipt, settlementReceipt } from "@/lib/server/x402-receipts";
import { getStore, type QACase } from "@/lib/store";
import { handlePaidRequest } from "@/lib/x402-celo";

type Order = { type: "new"; input: z.infer<typeof PaidNewCaseBody> } | { type: "retest"; originalId: string };

/**
 * x402-protected order endpoint (Celo mainnet, exact scheme).
 *
 * Body (JSON), validated BEFORE any payment is requested:
 *   new:    { releaseUrl, task, platform?, targetDevice: { viewport, network }, requesterName?, requesterErc8004AgentId? }
 *   retest: { retestOfCaseId }
 *
 * Unpaid → 402 with PAYMENT-REQUIRED (USD₮ / USDC / USA₮). Paid → the facilitator
 * settles, then the case is stored with the real tx hash, payer, asset and amount
 * (shown as VERIFIED MAINNET CASE on the bench). 503 CONFIG_REQUIRED until
 * X402_API_KEY and PAYTO_ADDRESS are set.
 */
export async function POST(req: NextRequest) {
  return handlePaidRequest<Order>(req, {
    kind: "order",
    prepare: async () => {
      const body = await readJsonBody(req.clone());
      if (!body.ok) return { ok: false, response: body.response };
      const raw = body.value;
      if (raw && typeof raw === "object" && "retestOfCaseId" in raw) {
        const parsed = PaidRetestBody.safeParse(raw);
        if (!parsed.success) return { ok: false, response: badRequest("Invalid retest order", parsed.error) };
        const check = checkRetest(await getStore().read(), parsed.data.retestOfCaseId);
        if (!check.ok) {
          const status = check.error === "NOT_FOUND" ? 404 : check.error === "ALREADY_ORDERED" ? 409 : 400;
          return { ok: false, response: apiError(status, { code: status === 404 ? "NOT_FOUND" : status === 409 ? "CONFLICT" : "BAD_REQUEST", message: RETEST_ERROR_TEXT[check.error] }) };
        }
        return { ok: true, value: { type: "retest", originalId: parsed.data.retestOfCaseId } };
      }
      const parsed = PaidNewCaseBody.safeParse(raw);
      if (!parsed.success) return { ok: false, response: badRequest("Invalid case order", parsed.error) };
      return { ok: true, value: { type: "new", input: parsed.data } };
    },

    fulfil: async (order, s) => {
      if (!s.payer) throw new Error("Settlement has no payer address");
      const payer = s.payer;
      const out = await getStore().update((db) => {
        let created: QACase | null = null;
        let conflict: string | null = null;
        const receipt = settlementReceipt("x402_payment_received", s, undefined, order.type === "new" ? "Test commissioned" : "Post-fix retest commissioned");

        if (order.type === "new") {
          created = newCaseRecord({ ...order.input, requesterAgentAddress: payer, rewardUsdt: s.amountAtomic, fundingReceiptId: receipt.id });
        } else {
          // Re-check inside the write: another paid retest may have landed since `prepare`.
          const check = checkRetest(db, order.originalId);
          if (check.ok) created = retestCaseRecord(check.original, check.firstRunNullifier, s.amountAtomic, { fundingReceiptId: receipt.id, requesterAgentAddress: payer });
          else conflict = RETEST_ERROR_TEXT[check.error];
        }

        receipt.caseId = created?.id;
        if (conflict) receipt.meta = { ...receipt.meta, detail: `${receipt.meta?.detail ?? ""} · NOT APPLIED: ${conflict} (refund owed)` };
        db.receipts.push(receipt);
        if (created) db.cases.push(created);
        return { created, conflict };
      });

      if (!out.created) {
        return { status: 409, body: { ok: false, code: "CONFLICT", message: `Payment settled but the retest could not be opened: ${out.conflict}. Keep the tx hash for a refund.`, receipt: publicReceipt(s) } };
      }
      const c = out.created;
      return {
        status: 201,
        body: {
          ok: true,
          funded: true,
          case: { id: c.id, status: c.status, task: c.task, releaseUrl: c.releaseUrl, retestOfCaseId: c.retestOfCaseId ?? null, rewardAtomic: c.rewardUsdt },
          receipt: publicReceipt(s),
          next: { unlock: `/api/x402/results/${c.id}/unlock`, bench: "/#bench" },
        },
      };
    },
  });
}
