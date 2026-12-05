/**
 * Celo native x402 seller (facilitator https://api.x402.celo.org, eip155:42220).
 *
 * Server-only: holds X402_API_KEY (sent only to the facilitator as X-API-Key)
 * and decides when a paid order is recorded.
 *
 * Flow per paid request (we drive @x402/core directly instead of `withX402`
 * so the store records the REAL settled tx hash before we answer):
 *   1. 503 CONFIG_REQUIRED unless X402_API_KEY and PAYTO_ADDRESS are set.
 *   2. `prepare`: validate the business input first, so a bad order is a free 4xx.
 *   3. processHTTPRequest: no/invalid payment → 402 with PAYMENT-REQUIRED; valid → verified.
 *   4. `reserve`: with the verified payer, re-check the order and write a
 *      PaymentIntent in one atomic store update. A refusal cancels the payment,
 *      so a known conflict (retest race, second unlock, wrong buyer) never settles.
 *   5. processSettlement: facilitator settles on Celo → tx hash. Failure releases
 *      the intent; a timeout marks it indeterminate.
 *   6. `fulfil`: persist with that hash, payer, asset and amount (retried); answer
 *      2xx with the PAYMENT-RESPONSE header. If it still cannot be stored, the
 *      intent is marked settled_unrecorded for `POST /api/admin/reconcile`.
 *
 * Offers: explicit asset + atomic amount + EIP-712 domain for USD₮, USDC and
 * USA₮ (X402_ASSETS). Never "$0.01" shorthand (that defaults to USDC); IDRX is
 * not an x402 asset on this facilitator and is never offered.
 */
import "server-only";

import {
  FacilitatorTimeoutError,
  getFacilitatorResponseError,
  HTTPFacilitatorClient,
  x402HTTPResourceServer,
  x402ResourceServer,
  type HTTPRequestContext,
  type RouteConfig,
} from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { BUILDER_CODE, builderCodeResourceServerExtension, declareBuilderCodeExtension } from "@x402/extensions/builder-code";
import { NextAdapter } from "@x402/next";
import type { NextRequest } from "next/server";

import type { ApiErrorCode } from "@/lib/bench-model";
import { CELO_ATTRIBUTION_TAG, CELO_CAIP2, x402AssetByAddress, X402_ASSETS, type X402AssetConfig } from "@/lib/celo-config";
import { formatUnits } from "@/lib/format";
import { markIntent, type PayerContext } from "@/lib/server/payment-intents";
import { readX402Prices, readX402SellerConfig } from "@/lib/server/x402-env";
import { getStore } from "@/lib/store";

export type PaidRouteKind = "order" | "unlock";

/** `PaymentOption` is not re-exported by @x402/core/server; derive it from RouteConfig. */
type PaymentOption = Exclude<RouteConfig["accepts"], unknown[]>;

/** Max seconds a signed authorization stays valid. */
const MAX_TIMEOUT_SECONDS = 300;

/* -------------------------------------------------------------------------- */
/* Pure config builders (unit-tested)                                          */
/* -------------------------------------------------------------------------- */

/** One `exact` offer per accepted asset, all at the same atomic price (every asset has 6 decimals). */
export function buildAcceptedOffers(amountAtomic: string, payTo: string): PaymentOption[] {
  if (!/^\d+$/.test(amountAtomic) || BigInt(amountAtomic) === BigInt(0)) throw new Error("x402 price must be a positive atomic integer string");
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error("x402 payTo must be an address");
  return X402_ASSETS.map((asset) => ({
    scheme: "exact",
    network: CELO_CAIP2,
    payTo,
    price: {
      asset: asset.address,
      amount: amountAtomic,
      extra: { name: asset.eip712.name, version: asset.eip712.version },
    },
    maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
  }));
}

const DESCRIPTIONS: Record<PaidRouteKind, string> = {
  order: "PocketLab: commission one real-device mobile QA run (or a post-fix retest) on Celo.",
  unlock: "PocketLab: unlock the full screen recording and timestamped failure report of one completed run.",
};

/** Route config for one paid endpoint, with our ERC-8021 builder code declared (Schema 2 `a`). */
export function buildRouteConfig(kind: PaidRouteKind, amountAtomic: string, payTo: string): RouteConfig {
  return {
    accepts: buildAcceptedOffers(amountAtomic, payTo),
    description: DESCRIPTIONS[kind],
    mimeType: "application/json",
    serviceName: "PocketLab",
    extensions: { [BUILDER_CODE]: declareBuilderCodeExtension(CELO_ATTRIBUTION_TAG) },
    unpaidResponseBody: async () => ({
      contentType: "application/json",
      body: {
        ok: false,
        code: "PAYMENT_REQUIRED",
        message: `Pay ${formatPrice(amountAtomic)} on Celo (${CELO_CAIP2}) to ${payTo}. Requirements are in the PAYMENT-REQUIRED header (x402 v2).`,
        payment: publicPaymentTerms(amountAtomic, payTo),
      },
    }),
  };
}

export function publicPaymentTerms(amountAtomic: string, payTo: string) {
  return {
    x402Version: 2,
    network: CELO_CAIP2,
    payTo,
    accepts: X402_ASSETS.map((a) => ({ symbol: a.displaySymbol, asset: a.address, decimals: a.decimals, amount: amountAtomic, extra: { name: a.eip712.name, version: a.eip712.version } })),
  };
}

const formatPrice = (atomic: string) => `${formatUnits(atomic, 6)} USD₮/USDC/USA₮`;

/* -------------------------------------------------------------------------- */
/* Resource servers (lazy, one per route kind + price + payTo)                  */
/* -------------------------------------------------------------------------- */

type Prepared = { http: x402HTTPResourceServer; ready: Promise<void> };
const servers = new Map<string, Prepared>();

function getHttpServer(kind: PaidRouteKind, amountAtomic: string, cfg: { facilitatorUrl: string; apiKey: string; payTo: string }): Prepared {
  const key = `${kind}|${amountAtomic}|${cfg.payTo}|${cfg.facilitatorUrl}`;
  const existing = servers.get(key);
  if (existing) return existing;

  const auth = { "X-API-Key": cfg.apiKey };
  const facilitator = new HTTPFacilitatorClient({
    url: cfg.facilitatorUrl,
    createAuthHeaders: async () => ({ verify: auth, settle: auth, supported: auth }),
  });
  const resourceServer = new x402ResourceServer(facilitator).register(CELO_CAIP2, new ExactEvmScheme());
  resourceServer.registerExtension(builderCodeResourceServerExtension);
  const http = new x402HTTPResourceServer(resourceServer, buildRouteConfig(kind, amountAtomic, cfg.payTo));

  const prepared: Prepared = { http, ready: http.initialize() };
  // A failed init (facilitator down) must not stick: drop it so the next request retries.
  prepared.ready.catch(() => servers.delete(key));
  servers.set(key, prepared);
  return prepared;
}

/** Answers with JSON regardless of the caller's Accept header (no HTML paywall; buyers are agents). */
class JsonAdapter extends NextAdapter {
  getAcceptHeader() {
    return "application/json";
  }
  getUserAgent() {
    return "x402-agent";
  }
}

/* -------------------------------------------------------------------------- */
/* Paid request handler                                                         */
/* -------------------------------------------------------------------------- */

export interface Settlement {
  txHash: `0x${string}` | null;
  /** Raw facilitator value, kept for reconciliation if it is not a 32-byte hash. */
  transaction: string;
  payer: `0x${string}` | null;
  network: string;
  asset: X402AssetConfig;
  amountAtomic: string;
  payTo: `0x${string}`;
}

const NO_STORE = { "Cache-Control": "no-store" };

function errorResponse(status: number, code: ApiErrorCode, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return Response.json({ ok: false, code, message, ...extra }, { status, headers: { ...NO_STORE, ...headers } });
}

/** Attempts at recording a settled payment before it is marked `settled_unrecorded`. */
export const FULFIL_ATTEMPTS = 3;

export interface PaidRequestOptions<T> {
  kind: PaidRouteKind;
  /** Validate input before any payment is requested. A Response short-circuits (4xx). */
  prepare: () => Promise<{ ok: true; value: T } | { ok: false; response: Response }>;
  /**
   * Runs after the facilitator VERIFIED the payment and BEFORE it settles, with the
   * payer known. Must atomically re-check the order and write a PaymentIntent.
   * A Response cancels the payment (nothing is charged) and is returned as is.
   */
  reserve: (value: T, ctx: PayerContext) => Promise<{ ok: true; intentId: string } | { ok: false; response: Response }>;
  /** Runs only after a successful settlement. Must persist the settlement and be idempotent per intent. */
  fulfil: (value: T, settlement: Settlement, intentId: string) => Promise<{ status: number; body: Record<string, unknown> }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** EIP-3009 payloads carry the signer as authorization.from. */
function payloadPayer(payload: unknown): `0x${string}` | null {
  const from = (payload as { authorization?: { from?: unknown } } | undefined)?.authorization?.from;
  return typeof from === "string" && /^0x[0-9a-fA-F]{40}$/.test(from) ? (from as `0x${string}`) : null;
}

export async function handlePaidRequest<T>(req: NextRequest, opts: PaidRequestOptions<T>): Promise<Response> {
  const cfg = readX402SellerConfig();
  if (!cfg.ok) {
    return errorResponse(503, "CONFIG_REQUIRED", `x402 seller is not configured on this deployment (missing: ${cfg.missing.join(", ")}). Nothing was charged.`, { missing: cfg.missing });
  }
  let prices;
  try {
    prices = readX402Prices();
  } catch (err) {
    return errorResponse(503, "CONFIG_REQUIRED", err instanceof Error ? err.message : "Invalid x402 price configuration");
  }
  const amountAtomic = opts.kind === "order" ? prices.orderAtomic : prices.unlockAtomic;

  const prepared = await opts.prepare();
  if (!prepared.ok) return prepared.response;

  const server = getHttpServer(opts.kind, amountAtomic, cfg);
  try {
    await server.ready;
  } catch (err) {
    const fe = getFacilitatorResponseError(err);
    return errorResponse(502, "PAYMENT_FAILED", `Celo x402 facilitator unavailable${fe ? `: ${fe.message}` : ""}. Nothing was charged.`);
  }

  const context: HTTPRequestContext = {
    adapter: new JsonAdapter(req),
    path: req.nextUrl.pathname,
    method: req.method,
    paymentHeader: req.headers.get("payment-signature") ?? req.headers.get("x-payment") ?? undefined,
  };

  let result;
  try {
    result = await server.http.processHTTPRequest(context);
  } catch (err) {
    const fe = getFacilitatorResponseError(err);
    return errorResponse(502, "PAYMENT_FAILED", `Payment verification failed at the facilitator${fe ? `: ${fe.message}` : ""}. Nothing was charged.`);
  }

  if (result.type === "no-payment-required") {
    return errorResponse(500, "INTERNAL", "Paid route did not match its payment config.");
  }
  if (result.type === "payment-error") {
    const { status, headers, body } = result.response;
    return Response.json(body ?? {}, { status, headers: { ...headers, ...NO_STORE } });
  }

  // Defence in depth: the matched requirement must be one of OUR offers.
  const req0 = result.paymentRequirements;
  const asset = x402AssetByAddress(req0.asset);
  if (!asset || req0.network !== CELO_CAIP2 || req0.amount !== amountAtomic || req0.payTo.toLowerCase() !== cfg.payTo.toLowerCase()) {
    await result.cancellationDispatcher.cancel({ reason: "settlement_preflight_failed" }).catch(() => {});
    return errorResponse(402, "PAYMENT_FAILED", "Payment does not match PocketLab's Celo offers.");
  }

  const cancel = () => result.cancellationDispatcher.cancel({ reason: "settlement_preflight_failed" }).catch(() => {});

  // The verified payload names the payer before anything settles.
  const verifiedPayer = payloadPayer(result.paymentPayload.payload);
  if (!verifiedPayer) {
    await cancel();
    return errorResponse(402, "PAYMENT_FAILED", "The payment does not name its payer (expected an EIP-3009 authorization). Nothing was charged.");
  }

  // Re-check and reserve atomically before settling, so a request we would refuse never takes money.
  let reservation: Awaited<ReturnType<PaidRequestOptions<T>["reserve"]>>;
  try {
    reservation = await opts.reserve(prepared.value, { payer: verifiedPayer, payTo: cfg.payTo, asset: asset.address, amountAtomic: req0.amount, nowMs: Date.now() });
  } catch (err) {
    console.error("[x402] reservation failed; payment not settled", { kind: opts.kind, err });
    await cancel();
    return errorResponse(503, "INTERNAL", "PocketLab could not reserve this order. Nothing was charged; retry shortly.");
  }
  if (!reservation.ok) {
    await cancel();
    return reservation.response;
  }
  const intentId = reservation.intentId;
  const store = getStore();

  let settled;
  try {
    settled = await server.http.processSettlement(result.paymentPayload, req0, result.declaredExtensions, { request: context }, undefined, result.beforeHandlerSettlement);
  } catch (err) {
    if (err instanceof FacilitatorTimeoutError) {
      console.error("[x402] settle timed out; outcome indeterminate", { kind: opts.kind, payTo: cfg.payTo, intentId });
      await markIntent(store, intentId, { status: "indeterminate", note: "Facilitator settle timed out" });
      return errorResponse(504, "PAYMENT_FAILED", "Settlement timed out. It may still land on Celo: check your wallet on Celoscan before paying again.", { intentId });
    }
    const fe = getFacilitatorResponseError(err);
    await markIntent(store, intentId, { status: "released", note: `Settle failed${fe ? `: ${fe.message}` : ""}`.slice(0, 500) });
    return errorResponse(502, "PAYMENT_FAILED", `Settlement failed${fe ? `: ${fe.message}` : ""}.`);
  }

  if (!settled.success) {
    await markIntent(store, intentId, { status: "released", note: `Settle refused: ${settled.errorReason ?? "unknown"}`.slice(0, 500) });
    const { status, headers, body } = settled.response;
    return Response.json(body ?? { ok: false, code: "PAYMENT_FAILED", message: settled.errorReason }, { status, headers: { ...headers, ...NO_STORE } });
  }

  // Use the verified EIP-3009 signer if the facilitator omits `payer`.
  const payer = [settled.payer, verifiedPayer].find((p): p is string => typeof p === "string" && /^0x[0-9a-fA-F]{40}$/.test(p));
  const settlement: Settlement = {
    txHash: /^0x[0-9a-fA-F]{64}$/.test(settled.transaction) ? (settled.transaction as `0x${string}`) : null,
    transaction: settled.transaction,
    payer: payer ? (payer as `0x${string}`) : null,
    network: settled.network,
    asset,
    amountAtomic: settled.amount && /^\d+$/.test(settled.amount) ? settled.amount : req0.amount,
    payTo: cfg.payTo,
  };

  let lastErr: unknown;
  for (let attempt = 1; attempt <= FULFIL_ATTEMPTS; attempt++) {
    try {
      const out = await opts.fulfil(prepared.value, settlement, intentId);
      return Response.json(out.body, { status: out.status, headers: { ...settled.headers, ...NO_STORE } });
    } catch (err) {
      lastErr = err;
      if (attempt < FULFIL_ATTEMPTS) await sleep(250 * attempt);
    }
  }

  // Funds moved but we could not record the result. The intent written before
  // settlement still holds the payer, amount and order input; mark it with the
  // hash so `POST /api/admin/reconcile` can replay it, and log everything.
  const marked = await markIntent(store, intentId, {
    status: "settled_unrecorded",
    txHash: settlement.txHash ?? undefined,
    facilitatorTransaction: settlement.transaction.slice(0, 200),
    note: `Recording failed after ${FULFIL_ATTEMPTS} attempts: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`.slice(0, 500),
  });
  console.error("[x402-recovery] settled but not recorded", JSON.stringify({ kind: opts.kind, intentId, intentMarked: marked, transaction: settled.transaction, payer: settlement.payer, amount: settlement.amountAtomic, asset: asset.address }), lastErr);
  return errorResponse(
    500,
    "INTERNAL",
    "Payment settled on Celo but PocketLab could not record it. It is kept as a recovery record and will be reconciled; keep this tx hash and do not pay again.",
    { txHash: settlement.txHash ?? settled.transaction, intentId, recovery: marked ? "settled_unrecorded" : "logged" },
    settled.headers,
  );
}
