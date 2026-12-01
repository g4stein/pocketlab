import { connection } from "next/server";
import { isAddress, type Address } from "viem";
import { z } from "zod";

import { recordVerifiedGrant, TxCheckError } from "@/lib/altana";
import { getCeloPublicClient } from "@/lib/attribution";
import { checkAdminBearer } from "@/lib/server/admin-auth";
import { apiError, badRequest, json, readJsonBody } from "@/lib/server/api";
import { syncVerifiedState } from "@/lib/server/admin-sync";
import { defaultTxValidationDeps } from "@/lib/server/tx-validate";
import { AltanaProofSchema, AltanaSessionStateSchema, getStore, ReceiptEventSchema } from "@/lib/store";
import { accountHasKey } from "@altananetwork/sdk";
import type { PublicClient } from "viem";

/**
 * POST /api/admin/sync — owner scripts push verified mainnet state to the live
 * deployment (altana-setup, altana-revoke, altana-overcap, textile-payout).
 *
 * Bearer POCKETLAB_ADMIN_TOKEN. Every tx hash is re-checked on Celo before it
 * is saved (success, credited to AGENT_WALLET_ADDRESS, tagged altana,<tag>,
 * matching ERC-20 Transfer logs; session keys checked with the account's
 * `getKey`). Relay-simulation proofs carry no tx and are stored as
 * `source: "local-script"`. Key material is rejected by the schemas (none of
 * them has a field for it) and by a raw-body scan.
 */
const SyncBody = z
  .object({
    receipts: z.array(ReceiptEventSchema).max(20).default([]),
    altanaSession: AltanaSessionStateSchema.optional(),
    altanaProofs: z.array(AltanaProofSchema).max(10).default([]),
  })
  .strict();

/** Anything that looks like a 32-byte private key outside a known hash field is refused outright. */
function containsKeyMaterial(raw: string): boolean {
  return /"[^"]*(private|secret|mnemonic|seed)[^"]*"\s*:/i.test(raw);
}

export async function POST(req: Request) {
  await connection();
  const auth = checkAdminBearer(req);
  if (!auth.ok) return auth.response;
  const wallet = process.env.AGENT_WALLET_ADDRESS?.trim();
  if (!wallet || !isAddress(wallet)) {
    return apiError(503, { code: "CONFIG_REQUIRED", message: "AGENT_WALLET_ADDRESS is not set on this deployment.", missing: ["AGENT_WALLET_ADDRESS"] });
  }
  const text = await req.clone().text();
  if (containsKeyMaterial(text)) return badRequest("Sync payloads never carry keys or secrets");
  const body = await readJsonBody(req, 64 * 1024);
  if (!body.ok) return body.response;
  const parsed = SyncBody.safeParse(body.value);
  if (!parsed.success) return badRequest("Invalid sync payload", parsed.error);

  const client = getCeloPublicClient();
  const tx = defaultTxValidationDeps(client);
  const store = getStore();
  try {
    let session = null;
    if (parsed.data.altanaSession) {
      session = await recordVerifiedGrant(parsed.data.altanaSession, {
        store,
        verifyTag: tx.verifyTag,
        hasKey: (w, keyHash) => accountHasKey(client as unknown as PublicClient, w, keyHash),
        waitForReceipt: async (hash) => {
          const r = await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
          return { status: r.status, logs: r.logs };
        },
        wallet: wallet as Address,
        nowMs: () => Date.now(),
      });
    }
    const result = await syncVerifiedState({ receipts: parsed.data.receipts, altanaProofs: parsed.data.altanaProofs }, { store, tx, wallet });
    if (!result.ok) return apiError(result.status, { code: result.code, message: result.message });
    return json({ ok: true, session: session ? { id: session.id, status: session.status } : null, ...result.counts });
  } catch (err) {
    if (err instanceof TxCheckError) return apiError(err.status, { code: err.code, message: err.message });
    console.error("[admin/sync]", err);
    return apiError(500, { code: "INTERNAL", message: "Unexpected error. Nothing more was recorded." });
  }
}
