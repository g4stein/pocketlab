import { connection } from "next/server";
import { isAddress } from "viem";
import { z } from "zod";

import { defaultAltanaDeps } from "@/lib/altana";
import type { TextileQuoteResponse } from "@/lib/bench-model";
import { PAYOUT_LOCAL_TOKENS } from "@/lib/celo-config";
import { checkAdminBearer } from "@/lib/server/admin-auth";
import { altanaErrorResponse } from "@/lib/server/altana-http";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { defaultReadAllowance, settleTextilePayout } from "@/lib/server/textile-settle";
import { defaultTextileDeps, previewQuote } from "@/lib/textile-fx";

/**
 * Textile FX RFQ v2 corridors, USD₮ → cNGN · wARS · wBRL · wMXN · wCOP · IDRX (Celo 42220).
 *
 *   POST /api/textile/quote   public. Keyless `POST /v2/rfq/preview`: indicative rate, expected output,
 *                             corridor metadata and (LatAm) a Ripio ramp link. Nothing is reserved.
 *                             502/503 when Textile is unreachable; quotes are never invented.
 *   POST /api/textile/settle  admin bearer + TEXTILE_API_KEY (503 CONFIG_REQUIRED without it):
 *                             firm quote → Altana approve+swap → Altana payout to the tester.
 */
const QuoteBody = z.object({
  to: z.enum(PAYOUT_LOCAL_TOKENS),
  /** USD₮ atomic units (6 decimals). */
  amountUsdt: z.string().regex(/^[1-9]\d{0,15}$/),
  /** Optional tester address: builds a real Ripio link for LatAm corridors. */
  address: z.string().refine((v) => isAddress(v), "expected an address").optional(),
});

const SettleBody = z
  .object({
    to: z.enum(PAYOUT_LOCAL_TOKENS),
    amountUsdt: z.string().regex(/^[1-9]\d{0,15}$/),
    recipient: z.string().refine((v) => isAddress(v), "expected an address"),
    caseId: z.string().max(100).optional(),
    runId: z.string().max(100).optional(),
  })
  .strict();

/** Short in-process cache so a busy page does not burn Textile's 60/min preview budget. */
const PREVIEW_CACHE_MS = 15_000;
const previewCache = new Map<string, { at: number; value: TextileQuoteResponse }>();

export async function POST(req: Request, ctx: RouteContext<"/api/textile/[action]">) {
  await connection();
  const { action } = await ctx.params;
  if (action !== "quote" && action !== "settle") {
    return apiError(404, { code: "NOT_FOUND", message: `Unknown Textile action "${action}". Expected quote or settle.` });
  }
  const endpoint = `POST /api/textile/${action}`;

  if (action === "quote") {
    const body = await readJsonBody(req, 1024);
    if (!body.ok) return body.response;
    const parsed = QuoteBody.safeParse(body.value);
    if (!parsed.success) return badRequest("Invalid quote request", parsed.error);
    const key = `${parsed.data.to}:${parsed.data.amountUsdt}:${parsed.data.address?.toLowerCase() ?? ""}`;
    const hit = previewCache.get(key);
    if (hit && Date.now() - hit.at < PREVIEW_CACHE_MS) return json(hit.value);
    try {
      const value = await previewQuote({ to: parsed.data.to, amountUsdtAtomic: parsed.data.amountUsdt, recipient: parsed.data.address ?? null });
      previewCache.set(key, { at: Date.now(), value });
      if (previewCache.size > 200) previewCache.delete(previewCache.keys().next().value!);
      return json(value);
    } catch (err) {
      return altanaErrorResponse(err, endpoint);
    }
  }

  const auth = checkAdminBearer(req);
  if (!auth.ok) return auth.response;
  const textile = defaultTextileDeps();
  if (!textile.apiKey) {
    return apiError(503, {
      code: "CONFIG_REQUIRED",
      endpoint,
      message: "Server-side settlement needs TEXTILE_API_KEY. Without it, settle locally: npm run textile:payout -- … --send",
      missing: ["TEXTILE_API_KEY"],
    });
  }
  const body = await readJsonBody(req, 2048);
  if (!body.ok) return body.response;
  const parsed = SettleBody.safeParse(body.value);
  if (!parsed.success) return badRequest("Invalid settle request", parsed.error);
  try {
    const r = await settleTextilePayout(
      { to: parsed.data.to, amountUsdtAtomic: parsed.data.amountUsdt, recipient: parsed.data.recipient, caseId: parsed.data.caseId, runId: parsed.data.runId },
      { altana: defaultAltanaDeps(), textile, readAllowance: defaultReadAllowance },
    );
    return json({
      ok: true,
      rfqId: r.quote.rfqId,
      swapTxHash: r.swap.txHash,
      payoutTxHash: r.payout.txHash,
      received: r.swap.received,
      ripioUrl: r.ripioUrl,
      attribution: r.payout.attribution,
    });
  } catch (err) {
    return altanaErrorResponse(err, endpoint);
  }
}
