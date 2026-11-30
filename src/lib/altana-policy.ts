/**
 * Altana session-key policy for PocketLab: the contract allowlist, per-token
 * spend caps, expiry bounds, the local call guard and the refusal classifier.
 *
 * Pure (no network). The chain enforces the same policy through the Altana
 * account; these checks only stop bad calls before they reach the relay and
 * turn relay refusals into stable codes.
 *
 * Rule from docs/SDK_NOTES.md §4.2: a session key sends plain native-CELO
 * transfers UNTAGGED, so every session call must carry calldata and zero value.
 */
import "server-only";

import { altanaErrorOf, type CallPermission, type SessionPermissions, type SpendPermission } from "@altananetwork/sdk";
import { encodeFunctionData, erc20Abi, getAddress, isAddress, toFunctionSelector, type Address, type Hex } from "viem";

import { CONTRACTS, PAYOUT_LOCAL_TOKENS, TOKENS } from "@/lib/celo-config";
import type { AltanaRefusalCode } from "@/lib/bench-model";

/* -------------------------------------------------------------------------- */
/* Tokens and targets                                                          */
/* -------------------------------------------------------------------------- */

/** Tokens the session may pay out (ERC-20 `transfer` only). */
export const SESSION_PAYOUT_TOKENS = ["USDT", ...PAYOUT_LOCAL_TOKENS] as const;
export type SessionPayoutToken = (typeof SESSION_PAYOUT_TOKENS)[number];
export type LocalPayoutToken = (typeof PAYOUT_LOCAL_TOKENS)[number];

export const isSessionPayoutToken = (t: string): t is SessionPayoutToken => (SESSION_PAYOUT_TOKENS as readonly string[]).includes(t);

export const SIG = {
  transfer: "transfer(address,uint256)",
  approve: "approve(address,uint256)",
  /** Permit2's own allowance setter (token, spender, amount, expiration). */
  permit2Approve: "approve(address,address,uint160,uint48)",
} as const;

/** Textile settlement contracts the session may call (the quote's `spender` is one of these). */
export const TEXTILE_SPENDERS: readonly Address[] = [CONTRACTS.textileLimitOrderReactor, CONTRACTS.textileVaultOrderExecutor];

/**
 * The contract allowlist. Least privilege:
 *   - every payout token: `transfer` only;
 *   - USD₮ additionally `approve` (the Textile sell-side approval to the quote's spender);
 *   - Permit2: `approve` only;
 *   - LimitOrderReactor and VaultOrderExecutor: by target (the swap selector comes from Textile's calldata).
 */
export function buildSessionCallAllowlist(): CallPermission[] {
  return [
    ...SESSION_PAYOUT_TOKENS.map((s): CallPermission => ({ to: TOKENS[s].address, signature: SIG.transfer })),
    { to: TOKENS.USDT.address, signature: SIG.approve },
    { to: CONTRACTS.permit2, signature: SIG.permit2Approve },
    ...TEXTILE_SPENDERS.map((to): CallPermission => ({ to })),
  ];
}

/* -------------------------------------------------------------------------- */
/* Spend caps and expiry                                                       */
/* -------------------------------------------------------------------------- */

export type SpendPeriod = SpendPermission["period"];
export const SPEND_PERIODS: readonly SpendPeriod[] = ["minute", "hour", "day", "week", "month", "year"];

/** Hard ceilings so a typo in env cannot grant a huge session. */
export const MAX_USDT_CAP_ATOMIC = BigInt(1_000) * BigInt(1_000_000); // 1,000 USD₮
export const MIN_TTL_SEC = 10 * 60;
export const MAX_TTL_SEC = 30 * 24 * 3600;

export class PolicyError extends Error {
  constructor(
    readonly code: "NATIVE_CELO_FORBIDDEN" | "ALLOWLIST_REVERT" | "INVALID_POLICY" | "INVALID_CALL",
    message: string,
  ) {
    super(message);
    this.name = "PolicyError";
  }
}

export interface SessionPolicyInput {
  /** USD₮ cap per period, atomic (6 decimals). Relay fees paid in USD₮ count against it. */
  usdtCapAtomic: bigint;
  period: SpendPeriod;
  /** Unix seconds. */
  expiry: number;
  /** One cap per local payout token, atomic units in that token's decimals. All six are required. */
  localCapsAtomic: Record<LocalPayoutToken, bigint>;
  nowSec: number;
}

export interface SessionPolicy {
  permissions: { calls: CallPermission[]; spend: SpendPermission[] };
  expiry: number;
}

export function buildSessionPolicy(input: SessionPolicyInput): SessionPolicy {
  const { usdtCapAtomic, period, expiry, localCapsAtomic, nowSec } = input;
  if (!SPEND_PERIODS.includes(period)) throw new PolicyError("INVALID_POLICY", `Unknown spend period "${period}"`);
  if (usdtCapAtomic <= BigInt(0)) throw new PolicyError("INVALID_POLICY", "USD₮ spend cap must be positive");
  if (usdtCapAtomic > MAX_USDT_CAP_ATOMIC) throw new PolicyError("INVALID_POLICY", "USD₮ spend cap is above the 1,000 USD₮ safety ceiling");
  if (!Number.isInteger(expiry)) throw new PolicyError("INVALID_POLICY", "Expiry must be an integer Unix timestamp (seconds)");
  if (expiry < nowSec + MIN_TTL_SEC) throw new PolicyError("INVALID_POLICY", "Expiry must be at least 10 minutes in the future");
  if (expiry > nowSec + MAX_TTL_SEC) throw new PolicyError("INVALID_POLICY", "Expiry must be within 30 days");

  const spend: SpendPermission[] = [{ token: TOKENS.USDT.address, limit: usdtCapAtomic, period }];
  for (const sym of PAYOUT_LOCAL_TOKENS) {
    const cap = localCapsAtomic[sym];
    // Without a cap the account refuses the token outright (NoSpendPermissions).
    if (cap === undefined || cap <= BigInt(0)) throw new PolicyError("INVALID_POLICY", `Missing spend cap for ${sym}: payouts in it would revert`);
    spend.push({ token: TOKENS[sym].address, limit: cap, period });
  }
  return { permissions: { calls: buildSessionCallAllowlist(), spend }, expiry };
}

/** Local caps are sized from a live Textile preview of the USD₮ cap, times 1.25. */
export const LOCAL_CAP_HEADROOM_BPS = BigInt(12_500);

/**
 * Fallback when a corridor previews `no_quote` at setup: deliberately high
 * local-units-per-USD bounds (above recent market), so a payout is never
 * blocked by a stale fallback, while the USD₮ cap still bounds the real spend
 * (every local token the session pays out was bought with capped USD₮).
 */
export const FALLBACK_LOCAL_UNITS_PER_USD: Record<LocalPayoutToken, number> = {
  cNGN: 2_500,
  wARS: 2_500,
  wBRL: 10,
  wMXN: 35,
  wCOP: 7_000,
  IDRX: 25_000,
};

/** cap = buyAmount(preview of usdtCap) × 1.25, rounded up. */
export function localCapFromPreview(previewBuyAtomic: bigint): bigint {
  return (previewBuyAtomic * LOCAL_CAP_HEADROOM_BPS + BigInt(9_999)) / BigInt(10_000);
}

/** cap = usdtCap (6-dec) × fallback units per USD, in the token's decimals. */
export function fallbackLocalCap(token: LocalPayoutToken, usdtCapAtomic: bigint): bigint {
  const dec = TOKENS[token].decimals;
  const units = BigInt(FALLBACK_LOCAL_UNITS_PER_USD[token]);
  // usdtCap / 1e6 × units × 10^dec, ordered to stay exact for 2-decimal IDRX.
  return (usdtCapAtomic * units * BigInt(10) ** BigInt(dec)) / BigInt(1_000_000);
}

/* -------------------------------------------------------------------------- */
/* Call guard                                                                  */
/* -------------------------------------------------------------------------- */

export interface SessionCall {
  to: Address;
  value?: bigint;
  data?: Hex;
}

const selectorOf = (signature: string): Hex => (/^0x[0-9a-fA-F]{8}$/.test(signature) ? (signature.toLowerCase() as Hex) : toFunctionSelector(signature));

/**
 * Refuses, before the relay sees them:
 *   - any native value or empty-calldata call (plain CELO goes out untagged);
 *   - any target/selector outside the allowlist.
 */
export function assertSessionCalls(calls: readonly SessionCall[], allowlist: readonly { to?: string; signature?: string }[] = buildSessionCallAllowlist()): void {
  if (calls.length === 0) throw new PolicyError("INVALID_CALL", "No calls");
  for (const c of calls) {
    if (!isAddress(c.to)) throw new PolicyError("INVALID_CALL", `Bad call target ${String(c.to)}`);
    if ((c.value ?? BigInt(0)) !== BigInt(0)) {
      throw new PolicyError("NATIVE_CELO_FORBIDDEN", "Session calls never carry native CELO: a plain CELO transfer from a session key is sent untagged");
    }
    if (!c.data || c.data.length < 10 || !/^0x[0-9a-fA-F]*$/.test(c.data)) {
      throw new PolicyError("NATIVE_CELO_FORBIDDEN", "Session calls must carry calldata (ERC-20 transfer or an allowlisted contract call)");
    }
    const sel = c.data.slice(0, 10).toLowerCase();
    const ok = allowlist.some((p) => (!p.to || p.to.toLowerCase() === c.to.toLowerCase()) && (!p.signature || selectorOf(p.signature) === sel));
    if (!ok) throw new PolicyError("ALLOWLIST_REVERT", `Call ${sel} to ${c.to} is not on the session allowlist`);
  }
}

export function buildTokenTransferCall(token: SessionPayoutToken, to: string, amountAtomic: bigint): SessionCall {
  if (!isAddress(to)) throw new PolicyError("INVALID_CALL", "Recipient is not an address");
  if (/^0x0{40}$/i.test(to)) throw new PolicyError("INVALID_CALL", "Recipient is the zero address");
  if (amountAtomic <= BigInt(0)) throw new PolicyError("INVALID_CALL", "Amount must be positive");
  return {
    to: TOKENS[token].address,
    value: BigInt(0),
    data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [getAddress(to), amountAtomic] }),
  };
}

export function buildApproveCall(token: SessionPayoutToken, spender: Address, amountAtomic: bigint): SessionCall {
  return {
    to: TOKENS[token].address,
    value: BigInt(0),
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amountAtomic] }),
  };
}

/* -------------------------------------------------------------------------- */
/* Serialization helpers (store <-> SDK)                                       */
/* -------------------------------------------------------------------------- */

export function permissionsToStore(p: SessionPermissions) {
  return {
    calls: (p.calls ?? []).map((c) => ({ ...("to" in c ? { to: c.to } : {}), ...("signature" in c ? { signature: c.signature } : {}) })),
    spend: (p.spend ?? []).map((s) => ({ ...(s.token ? { token: s.token } : {}), limit: s.limit.toString(), period: s.period })),
  };
}

/** Cap and spent for one token, in atomic units. */
export function headroomFor(spend: readonly { token?: string; limit: string }[], tokenAddress: string, spentAtomic: bigint): { cap: bigint; headroom: bigint } | null {
  const cap = spend.find((s) => s.token?.toLowerCase() === tokenAddress.toLowerCase());
  if (!cap) return null;
  const limit = BigInt(cap.limit);
  return { cap: limit, headroom: limit > spentAtomic ? limit - spentAtomic : BigInt(0) };
}

/* -------------------------------------------------------------------------- */
/* Refusal classifier                                                          */
/* -------------------------------------------------------------------------- */

/** Revert selectors the Altana SDK maps (errors.js) plus KeyDoesNotExist(). */
export const KNOWN_REVERTS: Record<string, string> = {
  "0x9054c912": "ExceededSpendLimit",
  "0x5ee7e5b1": "NoSpendPermissions",
  [toFunctionSelector("KeyDoesNotExist()")]: "KeyDoesNotExist",
};

const REVERT_NAMES = ["ExceededSpendLimit", "NoSpendPermissions", "KeyDoesNotExist", "KeyExpired", "UnauthorizedCall", "Unauthorized"];

export interface AltanaRefusal {
  code: AltanaRefusalCode;
  altanaCode: string;
  selector: string | null;
  revertName: string | null;
  relayMessage: string | null;
  message: string;
}

function collectText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 5 && cur; i++) {
    if (cur instanceof Error) {
      parts.push(cur.message);
      const rec = cur as Error & { detail?: string; relayMessage?: string; shortMessage?: string; details?: string };
      for (const k of ["detail", "relayMessage", "shortMessage", "details"] as const) if (typeof rec[k] === "string") parts.push(rec[k]!);
      cur = (cur as { cause?: unknown }).cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return parts.join(" | ");
}

/**
 * Maps a relay/SDK failure to one stable code. `sessionStatus` is what we
 * know about the key (store or chain): a call refused after a revoke reads as
 * `call_not_permitted` / `KeyDoesNotExist` from the relay.
 */
export function classifyAltanaFailure(err: unknown, ctx: { sessionStatus?: "active" | "revoked" | "expired" } = {}): AltanaRefusal {
  if (err instanceof PolicyError) {
    const code: AltanaRefusalCode = err.code === "ALLOWLIST_REVERT" || err.code === "NATIVE_CELO_FORBIDDEN" ? "ALLOWLIST_REVERT" : "RELAY_ERROR";
    return { code, altanaCode: `local:${err.code}`, selector: null, revertName: null, relayMessage: null, message: err.message };
  }
  const ae = altanaErrorOf(err);
  const text = collectText(err);
  const selector = Object.keys(KNOWN_REVERTS).find((s) => text.toLowerCase().includes(s)) ?? null;
  const revertName = (selector ? KNOWN_REVERTS[selector] : REVERT_NAMES.find((n) => text.includes(n))) ?? null;
  const altanaCode = ae?.code ?? "unknown";
  const relayMessage = (ae?.relayMessage ?? ae?.detail ?? null)?.slice(0, 1000) ?? null;

  let code: AltanaRefusalCode = "RELAY_ERROR";
  if (altanaCode === "session_expired" || revertName === "KeyExpired" || ctx.sessionStatus === "expired") code = "SESSION_EXPIRED";
  else if (altanaCode === "spend_limit_exceeded" || revertName === "ExceededSpendLimit" || revertName === "NoSpendPermissions") code = "OVER_CAP_REVERT";
  else if (revertName === "KeyDoesNotExist" || (ctx.sessionStatus === "revoked" && (altanaCode === "call_not_permitted" || altanaCode === "unknown"))) code = "SESSION_REVOKED";
  else if (altanaCode === "call_not_permitted" || revertName === "UnauthorizedCall" || revertName === "Unauthorized") code = "ALLOWLIST_REVERT";

  const message = (ae?.statement ?? (err instanceof Error ? err.message : String(err))).slice(0, 500);
  return { code, altanaCode, selector, revertName, relayMessage, message };
}
