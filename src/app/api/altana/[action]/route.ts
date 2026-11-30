import { connection } from "next/server";
import { isAddress, type Hex } from "viem";
import { z } from "zod";

import {
  defaultAltanaDeps,
  executeScopedTokenPayout,
  getAltanaAdminClient,
  recordVerifiedRevoke,
  revokeWithAdminKey,
  runOverCapProbe,
} from "@/lib/altana";
import { isSessionPayoutToken, SESSION_PAYOUT_TOKENS } from "@/lib/altana-policy";
import type { AltanaOverCapResponse } from "@/lib/bench-model";
import { checkAdminBearer } from "@/lib/server/admin-auth";
import { altanaErrorResponse } from "@/lib/server/altana-http";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { toProofPublic } from "@/lib/server/status";

/**
 * Altana session controls (Celo mainnet).
 *
 *   POST /api/altana/overcap          public. Relay simulation of a payment the session must not make:
 *                                     over the cap while armed, any payment once revoked/expired.
 *                                     Aliases: over-cap, blocked-payment. One fresh simulation a minute;
 *                                     the stored proof is served in between. Never broadcasts.
 *   POST /api/altana/revoke           admin bearer. Body {revokeTxHash}: checked on Celo (success, agent
 *                                     wallet, tag, key gone) before saving. Body {execute:true}: local dev
 *                                     only, with AGENT_PRIVATE_KEY present and never on Vercel.
 *   POST /api/altana/payout           admin bearer. Body {token,to,amountAtomic,caseId?}: scoped ERC-20 payout.
 */
const ACTIONS = ["overcap", "over-cap", "blocked-payment", "revoke", "payout"] as const;
type Action = (typeof ACTIONS)[number];

const RevokeBody = z.union([
  z.object({ revokeTxHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict(),
  z.object({ execute: z.literal(true) }).strict(),
]);

const PayoutBody = z
  .object({
    token: z.enum(SESSION_PAYOUT_TOKENS),
    to: z.string().refine((v) => isAddress(v), "expected an address"),
    amountAtomic: z.string().regex(/^[1-9]\d{0,40}$/),
    caseId: z.string().max(100).optional(),
    runId: z.string().max(100).optional(),
  })
  .strict();

export async function POST(req: Request, ctx: RouteContext<"/api/altana/[action]">) {
  await connection();
  const { action } = await ctx.params;
  if (!(ACTIONS as readonly string[]).includes(action)) {
    return apiError(404, { code: "NOT_FOUND", message: `Unknown Altana action "${action}". Expected one of: ${ACTIONS.join(", ")}` });
  }
  const endpoint = `POST /api/altana/${action}`;
  try {
    switch (action as Action) {
      case "overcap":
      case "over-cap":
      case "blocked-payment": {
        const deps = defaultAltanaDeps();
        const r = await runOverCapProbe(deps);
        return json<AltanaOverCapResponse>({ ok: true, freshness: r.freshness, proof: toProofPublic(r.proof) });
      }
      case "revoke": {
        const auth = checkAdminBearer(req);
        if (!auth.ok) return auth.response;
        const body = await readJsonBody(req, 1024);
        if (!body.ok) return body.response;
        const parsed = RevokeBody.safeParse(body.value);
        if (!parsed.success) return badRequest("Send {revokeTxHash} (verified on Celo) or, in local dev only, {execute:true}", parsed.error);
        const deps = defaultAltanaDeps();
        if ("revokeTxHash" in parsed.data) {
          const state = await recordVerifiedRevoke(parsed.data.revokeTxHash as Hex, deps);
          return json({ ok: true, mode: "recorded", status: state.status, revokeTxHash: state.revokeTxHash });
        }
        const adminKey = process.env.AGENT_PRIVATE_KEY?.trim();
        if (process.env.VERCEL || process.env.NODE_ENV === "production" || !adminKey) {
          return apiError(403, {
            code: "UNAUTHORIZED",
            endpoint,
            message: "Executing a revoke here needs local dev with AGENT_PRIVATE_KEY. On the deployment, run `npm run altana:revoke -- --send --sync` and send {revokeTxHash}.",
          });
        }
        const r = await revokeWithAdminKey(getAltanaAdminClient(adminKey), deps);
        return json({ ok: true, mode: "executed", status: r.state.status, revokeTxHash: r.txHash });
      }
      case "payout": {
        const auth = checkAdminBearer(req);
        if (!auth.ok) return auth.response;
        const body = await readJsonBody(req, 2048);
        if (!body.ok) return body.response;
        const parsed = PayoutBody.safeParse(body.value);
        if (!parsed.success || !isSessionPayoutToken(parsed.data.token)) return badRequest("Invalid payout request", parsed.success ? undefined : parsed.error);
        const r = await executeScopedTokenPayout(parsed.data);
        return json({ ok: true, txHash: r.txHash, spentInPeriod: r.spentInPeriod, attribution: r.attribution, receiptId: r.receipt.id });
      }
    }
  } catch (err) {
    return altanaErrorResponse(err, endpoint);
  }
}
