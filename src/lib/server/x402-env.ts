/**
 * x402 seller settings read from server env. Never returns the API key to callers
 * outside src/lib/x402-celo.ts; `publicX402Settings` is safe to serialize.
 */
import "server-only";

import { SERVICES } from "@/lib/celo-config";
import { isAddress } from "@/lib/format";

/** 2.00 USD₮ / USDC / USA₮ (6 decimals). */
export const DEFAULT_ORDER_PRICE_ATOMIC = "2000000";
/** 0.25 USD₮ / USDC / USA₮ (6 decimals). */
export const DEFAULT_UNLOCK_PRICE_ATOMIC = "250000";

/** Hard ceiling so a typo in env can never ask a buyer for more than 100 units. */
const MAX_PRICE_ATOMIC = BigInt(100_000_000);

function atomicFromEnv(raw: string | undefined, fallback: string, key: string): string {
  const v = raw?.trim();
  if (!v) return fallback;
  if (!/^\d+$/.test(v) || BigInt(v) === BigInt(0) || BigInt(v) > MAX_PRICE_ATOMIC) {
    throw new Error(`${key} must be a positive integer of atomic units (6 decimals), at most ${MAX_PRICE_ATOMIC}`);
  }
  return v;
}

export interface X402Prices {
  orderAtomic: string;
  unlockAtomic: string;
}

export function readX402Prices(env: NodeJS.ProcessEnv = process.env): X402Prices {
  return {
    orderAtomic: atomicFromEnv(env.X402_ORDER_PRICE_ATOMIC, DEFAULT_ORDER_PRICE_ATOMIC, "X402_ORDER_PRICE_ATOMIC"),
    unlockAtomic: atomicFromEnv(env.X402_UNLOCK_PRICE_ATOMIC, DEFAULT_UNLOCK_PRICE_ATOMIC, "X402_UNLOCK_PRICE_ATOMIC"),
  };
}

export type X402SellerConfig =
  | { ok: true; facilitatorUrl: string; apiKey: string; payTo: `0x${string}` }
  | { ok: false; missing: string[] };

/** The seller is configured only when both the facilitator key and a valid PayTo exist. */
export function readX402SellerConfig(env: NodeJS.ProcessEnv = process.env): X402SellerConfig {
  const apiKey = env.X402_API_KEY?.trim() ?? "";
  const payTo = env.PAYTO_ADDRESS?.trim() ?? "";
  const missing: string[] = [];
  if (!apiKey) missing.push("X402_API_KEY");
  if (!isAddress(payTo)) missing.push("PAYTO_ADDRESS");
  if (missing.length) return { ok: false, missing };
  const facilitatorUrl = (env.X402_FACILITATOR_URL?.trim() || SERVICES.x402FacilitatorUrl).replace(/\/+$/, "");
  if (!/^https:\/\//.test(facilitatorUrl)) return { ok: false, missing: ["X402_FACILITATOR_URL (https)"] };
  return { ok: true, facilitatorUrl, apiKey, payTo: payTo as `0x${string}` };
}

/** Public view: whether the seller is live, and the PayTo. No key material. */
export function publicX402Settings(env: NodeJS.ProcessEnv = process.env) {
  const cfg = readX402SellerConfig(env);
  return {
    configured: cfg.ok,
    payTo: isAddress(env.PAYTO_ADDRESS?.trim()) ? (env.PAYTO_ADDRESS!.trim() as `0x${string}`) : null,
    facilitatorUrl: (env.X402_FACILITATOR_URL?.trim() || SERVICES.x402FacilitatorUrl).replace(/\/+$/, ""),
    prices: readX402Prices(env),
  };
}
