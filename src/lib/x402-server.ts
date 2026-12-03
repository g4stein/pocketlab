/**
 * x402 seller setup: PocketLab charges developer agents in USD₮ through Celo's
 * native facilitator (https://api.x402.celo.org).
 *
 * - The API key goes only to the facilitator, as X-API-Key.
 * - The price is an explicit { amount, asset, extra } object. A bare "$0.01"
 *   silently resolves to USDC on Celo (x402.celo.org/skill.md).
 * - Settlements carry no ERC-8021 tag yet; credit comes from the PayTo address
 *   registered on Loops. The builder-code extension is declared so attribution
 *   starts automatically once the facilitator writes Schema 2 tags.
 */
import "server-only";

import { createHash } from "node:crypto";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type { RouteConfig } from "@x402/core/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import {
  BUILDER_CODE,
  builderCodeResourceServerExtension,
  declareBuilderCodeExtension,
} from "@x402/extensions/builder-code";
import { getAddress, type Address } from "viem";
import {
  CELO_ATTRIBUTION_TAG,
  CELO_CAIP2,
  POCKETLAB_AGENT_WALLET,
  SERVICES,
  TOKENS,
} from "@/lib/celo-config";
import { getStore, newId, nowIso } from "@/lib/store";

/* -------------------------------------------------------------------------- */
/* Config                                                                       */
/* -------------------------------------------------------------------------- */

export const PAY_TO: Address = getAddress(
  process.env.PAYTO_ADDRESS?.trim() || process.env.AGENT_WALLET_ADDRESS?.trim() || POCKETLAB_AGENT_WALLET,
);

/** Price of ordering one QA case, in USD₮ atomic units (6 decimals). Default 0.01 USD₮. */
export const CASE_PRICE_USDT: string = (() => {
  const v = (process.env.CASE_PRICE_USDT ?? "10000").trim();
  if (!/^\d+$/.test(v) || BigInt(v) <= BigInt(0)) throw new Error("CASE_PRICE_USDT must be a positive integer");
  return v;
})();

/* -------------------------------------------------------------------------- */
/* Payment correlation                                                          */
/* -------------------------------------------------------------------------- */

/** Stable id for one payment: sha256 of its signed payload. */
export function paymentRefOf(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export interface PaymentInfo {
  ref: string;
  payer?: Address;
}

/** Read the payment the buyer attached (v2 `PAYMENT-SIGNATURE`, v1 `X-PAYMENT`). */
export function readPayment(request: Request): PaymentInfo | null {
  const header = request.headers.get("payment-signature") ?? request.headers.get("x-payment");
  if (!header) return null;
  try {
    const decoded = decodePaymentSignatureHeader(header);
    const auth = (decoded.payload as { authorization?: { from?: string } }).authorization;
    const from = auth?.from;
    return { ref: paymentRefOf(decoded.payload), payer: from ? getAddress(from) : undefined };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Resource server                                                              */
/* -------------------------------------------------------------------------- */

function buildServer(): x402ResourceServer {
  const apiKey = process.env.X402_API_KEY?.trim();
  if (!apiKey) {
    console.warn("[x402] X402_API_KEY is not set: /settle will be refused by the facilitator");
  }
  const authHeaders: Record<string, string> = apiKey ? { "X-API-Key": apiKey } : {};

  const facilitator = new HTTPFacilitatorClient({
    url: process.env.X402_FACILITATOR_URL?.trim() || SERVICES.x402FacilitatorUrl,
    createAuthHeaders: async () => ({ verify: authHeaders, settle: authHeaders }),
  });

  return new x402ResourceServer(facilitator)
    .register(CELO_CAIP2, new ExactEvmScheme())
    .registerExtension(builderCodeResourceServerExtension)
    .onAfterSettle(async (ctx) => {
      if (!ctx.result.success) return;
      const ref = paymentRefOf(ctx.paymentPayload.payload);
      try {
        await getStore().update((db) => {
          const receiptId = newId("rcpt");
          db.receipts.push({
            id: receiptId,
            createdAt: nowIso(),
            kind: "x402_payment_received",
            chainId: 42220,
            txHash: ctx.result.transaction as `0x${string}`,
            from: ctx.result.payer,
            to: ctx.requirements.payTo,
            token: "USDT",
            amount: ctx.requirements.amount,
            attributionCodes: [],
            // Celo facilitator does not write ERC-8021 tags yet (docs/SDK_NOTES.md §6.5).
            attributionVerified: false,
            meta: { paymentRef: ref, network: String(ctx.result.network) },
          });
          const qaCase = db.cases.find((c) => c.paymentRef === ref);
          if (qaCase) {
            qaCase.fundingReceiptId = receiptId;
            qaCase.updatedAt = nowIso();
          }
        });
      } catch (err) {
        // The payment already settled on-chain; never fail the response over bookkeeping.
        console.error("[x402] settled but could not record receipt", ctx.result.transaction, err);
      }
    })
    .onSettleFailure(async (ctx) => {
      const ref = paymentRefOf(ctx.paymentPayload.payload);
      console.error("[x402] settlement failed", ref, ctx.error.message);
      await getStore()
        .update((db) => {
          const qaCase = db.cases.find((c) => c.paymentRef === ref);
          if (qaCase && !qaCase.fundingReceiptId) {
            qaCase.status = "cancelled";
            qaCase.updatedAt = nowIso();
          }
        })
        .catch(() => {});
    });
}

const globalForX402 = globalThis as unknown as { __x402Server?: x402ResourceServer };

export function getX402Server(): x402ResourceServer {
  globalForX402.__x402Server ??= buildServer();
  return globalForX402.__x402Server;
}

/** Route config for ordering a QA case: CASE_PRICE_USDT in USD₮ on Celo mainnet. */
export function orderCaseRoute(): RouteConfig {
  return {
    accepts: {
      scheme: "exact",
      network: CELO_CAIP2,
      payTo: PAY_TO,
      price: {
        amount: CASE_PRICE_USDT,
        asset: TOKENS.USDT.address,
        extra: { name: TOKENS.USDT.x402!.name, version: TOKENS.USDT.x402!.version },
      },
      maxTimeoutSeconds: 120,
    },
    description: "PocketLab: order one real-device mobile QA test (release URL + one user task)",
    mimeType: "application/json",
    serviceName: "PocketLab",
    extensions: { [BUILDER_CODE]: declareBuilderCodeExtension(CELO_ATTRIBUTION_TAG) },
  };
}
