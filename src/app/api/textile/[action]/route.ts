import { z } from "zod";

import { PAYOUT_LOCAL_TOKENS } from "@/lib/celo-config";
import { apiError, badRequest, notWiredYet, readJsonBody } from "@/lib/server/api";

const QuoteBody = z.object({
  to: z.enum(PAYOUT_LOCAL_TOKENS),
  /** USD₮ atomic units. */
  amountUsdt: z.string().regex(/^\d+$/),
});

/** Textile FX RFQ v2 (plain REST, no SDK). Task 5 wires quote + swap through Altana execute. */
export async function POST(req: Request, ctx: RouteContext<"/api/textile/[action]">) {
  const { action } = await ctx.params;
  if (action !== "quote" && action !== "swap") {
    return apiError(404, { code: "NOT_FOUND", message: `Unknown Textile action "${action}". Expected quote or swap.` });
  }
  if (action === "quote") {
    const body = await readJsonBody(req, 1024);
    if (!body.ok) return body.response;
    const parsed = QuoteBody.safeParse(body.value);
    if (!parsed.success) return badRequest("Invalid quote request", parsed.error);
  }
  return notWiredYet(
    `POST /api/textile/${action}`,
    "Task 5",
    action === "quote"
      ? "Textile FX RFQ quotes are not wired yet. No rate was requested."
      : "Textile FX swaps are not wired yet. No conversion was sent.",
  );
}
