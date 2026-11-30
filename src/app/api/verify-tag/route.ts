import { z } from "zod";

import { verifyAttributionTx } from "@/lib/attribution";
import type { VerifyTagResponse } from "@/lib/bench-model";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";

const Body = z.object({
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 0x-prefixed 32-byte Celo tx hash"),
});

/**
 * ERC-8021 tag verifier (read-only, Celo mainnet).
 *
 *   200 → { verdict: "match" | "other_tags" | "untagged", codes, tagPresent, combinedAltana, … }
 *   400 → malformed hash · 404 TX_NOT_FOUND · 502 RPC_ERROR
 *
 * Decoding: verifyTx from @celo/attribution-tags (plain calldata, Altana
 * Orchestrator intents, ERC-4337 bundles), then a raw suffix fallback.
 */
export async function POST(req: Request) {
  const body = await readJsonBody(req, 1024);
  if (!body.ok) return body.response;
  const parsed = Body.safeParse(body.value);
  if (!parsed.success) return badRequest("Invalid tx hash", parsed.error);

  const result = await verifyAttributionTx(parsed.data.hash as `0x${string}`);
  if (!result.ok) return apiError(result.status, { code: result.code, message: result.message });
  return json<VerifyTagResponse>(result);
}
