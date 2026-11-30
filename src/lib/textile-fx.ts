/**
 * Textile FX RFQ v2 (plain REST, no SDK) for USD₮ → local stablecoin payouts
 * on Celo mainnet, executed through the Altana session key.
 *
 * Schemas follow https://api.textilecredit.com/v2/openapi.json and
 * fx-docs.textilecredit.com/api/v2/rfq (checked 2026-11-30):
 *   POST /rfq/preview  CreateRfqRequest            → RfqPreviewOutcome   (keyless, nothing reserved)
 *   POST /rfq/request  CreateRfqRequest + taker    → RfqOutcome          (API key OR takerProof)
 *   POST /rfq/{id}/submit { txHash }               (courtesy; fills reconcile on-chain anyway)
 *   POST /rfq/{id}/cancel
 * Amounts are base-10 atomic strings; rates are RAY (1e27) strings.
 *
 * Attribution: we always send `includeAttribution: false` and never
 * `builderCodes`, so Textile adds nothing and Altana's `altana,celo_66e4368ef8c6`
 * is the only ERC-8021 tag on the swap (indexers read only the last tag).
 * We never send `settlementCapabilities`, so only immediate settlement is
 * offered (no `gmx-recall-v1` route without swap calldata).
 *
 * Execution (docs "Executing it"): approve `takerPays` of USD₮ to the quote's
 * `spender` (LimitOrderReactor or VaultOrderExecutor; NOT Permit2), then send
 * `transactions.swap` exactly as returned, before `expiresAt`.
 */
import "server-only";

import { randomBytes } from "node:crypto";
import { getAddress, isAddress, toHex, type Address, type Hex } from "viem";
import { z } from "zod";

import { CELO_CHAIN_ID, CONTRACTS, PAYOUT_LOCAL_TOKENS, SERVICES, TOKENS } from "@/lib/celo-config";
import type { TextileQuoteResponse } from "@/lib/bench-model";
import { isRipioToken, ripioRampUrl } from "@/lib/ripio";
import { buildApproveCall, TEXTILE_SPENDERS, type LocalPayoutToken, type SessionCall } from "@/lib/altana-policy";

export const TEXTILE_CORRIDORS = PAYOUT_LOCAL_TOKENS;
export type TextileCorridorToken = LocalPayoutToken;
export const isTextileCorridorToken = (t: string): t is TextileCorridorToken => (TEXTILE_CORRIDORS as readonly string[]).includes(t);

/** Textile's mainnet floor is $1 of notional (USD₮ has 6 decimals). */
export const MIN_SELL_USDT_ATOMIC = BigInt(1_000_000);
/** Our own ceiling per request (well under any session cap). */
export const MAX_SELL_USDT_ATOMIC = BigInt(1_000) * BigInt(1_000_000);
/** Docs: set the firm-request client timeout to 75 s. */
export const FIRM_TIMEOUT_MS = 75_000;
export const PREVIEW_TIMEOUT_MS = 15_000;
/** Refresh a preview after this long (previews carry no expiry; firm quotes live 60 s). */
export const PREVIEW_TTL_MS = 30_000;
/** Leave at least this much of a firm quote's accept window before broadcasting. */
export const MIN_ACCEPT_MARGIN_MS = 8_000;

export function textileApiUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.TEXTILE_API_URL?.trim() || SERVICES.textileApiV2Url).replace(/\/+$/, "");
}

/* -------------------------------------------------------------------------- */
/* Request payloads (pure)                                                     */
/* -------------------------------------------------------------------------- */

export class TextileError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: "BAD_REQUEST" | "UPSTREAM_ERROR" | "RATE_LIMITED" | "CONFIG_REQUIRED" | "UNAUTHORIZED" | "CONFLICT",
    readonly upstream?: { httpStatus?: number; code?: string; reason?: string; requestId?: string },
  ) {
    super(message);
    this.name = "TextileError";
  }
}

export interface TakerProof {
  nonce: Hex;
  issuedAt: number;
  signature: Hex;
  scheme?: "eip191";
}

export interface RfqBody {
  chainId: typeof CELO_CHAIN_ID;
  sellToken: Address;
  buyToken: Address;
  sellAmount: string;
  includeAttribution: false;
  taker?: Address;
  takerProof?: TakerProof;
}

/** USD₮ → local corridor body. Exact-input, atomic USD₮ (6 decimals). */
export function buildRfqBody(input: { to: string; amountUsdtAtomic: string | bigint; taker?: string; takerProof?: TakerProof }): RfqBody {
  if (!isTextileCorridorToken(input.to)) throw new TextileError(`Unsupported corridor USD₮ → ${input.to}`, 400, "BAD_REQUEST");
  const amount = BigInt(input.amountUsdtAtomic);
  if (amount < MIN_SELL_USDT_ATOMIC) throw new TextileError("Textile FX needs at least 1 USD₮ of notional", 400, "BAD_REQUEST");
  if (amount > MAX_SELL_USDT_ATOMIC) throw new TextileError("Amount is above PocketLab's 1,000 USD₮ per-quote ceiling", 400, "BAD_REQUEST");
  if (input.taker !== undefined && !isAddress(input.taker)) throw new TextileError("taker is not an address", 400, "BAD_REQUEST");
  return {
    chainId: CELO_CHAIN_ID,
    sellToken: TOKENS.USDT.address,
    buyToken: TOKENS[input.to].address,
    sellAmount: amount.toString(),
    includeAttribution: false,
    ...(input.taker ? { taker: getAddress(input.taker) } : {}),
    ...(input.takerProof ? { takerProof: input.takerProof } : {}),
  };
}

/** Exact decimal string for atomic units (no float), trimmed to `maxFraction` digits (truncating). */
export function atomicToDecimal(atomic: string | bigint, decimals: number, maxFraction = decimals): string {
  const v = BigInt(atomic);
  const neg = v < BigInt(0);
  const abs = neg ? -v : v;
  const base = BigInt(10) ** BigInt(decimals);
  const whole = abs / base;
  let frac = decimals > 0 ? (abs % base).toString().padStart(decimals, "0").slice(0, Math.max(0, maxFraction)) : "";
  frac = frac.replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

/** Local units per 1 USD₮ from the quoted amounts, 6 significant fraction digits max. */
export function rateFromAmounts(sellUsdtAtomic: string, buyAtomic: string, buyDecimals: number): string | null {
  const sell = BigInt(sellUsdtAtomic);
  if (sell <= BigInt(0)) return null;
  // rate = (buy / 10^buyDec) / (sell / 10^6), scaled by 1e6 for six fraction digits.
  const scaled = (BigInt(buyAtomic) * BigInt(10) ** BigInt(6) * BigInt(1_000_000)) / (sell * BigInt(10) ** BigInt(buyDecimals));
  return atomicToDecimal(scaled, 6, 6);
}

/* -------------------------------------------------------------------------- */
/* Response schemas (openapi-v2)                                               */
/* -------------------------------------------------------------------------- */

const Uint = z.string().regex(/^\d+$/);
const HexStr = z.string().regex(/^0x[0-9a-fA-F]*$/);

export const PreviewOutcomeSchema = z.object({
  data: z.object({
    status: z.enum(["preview", "no_quote"]),
    reason: z.string().optional(),
    sellAmount: Uint.optional(),
    buyAmount: Uint.optional(),
    feeAmount: Uint.optional(),
    takerPays: Uint.optional(),
    rateRay: Uint.optional(),
    availableSellAmount: Uint.optional(),
    retryAfterMs: z.number().int().optional(),
  }),
});

const UnsignedTx = z.object({ to: z.string(), data: HexStr, value: z.string(), chainId: z.number().int() });

export const FirmOutcomeSchema = z.object({
  data: z.object({
    rfqId: z.string(),
    claimToken: z.string().optional(),
    status: z.enum(["quoted", "no_quote"]),
    route: z.string().optional(),
    reason: z.string().optional(),
    retryAfterMs: z.number().int().optional(),
    quote: z
      .object({
        sellAmount: Uint,
        buyAmount: Uint,
        feeAmount: Uint,
        takerPays: Uint,
        rateRay: Uint,
        expiresAt: z.iso.datetime({ offset: true }),
        orderDeadline: z.iso.datetime({ offset: true }),
        reactor: z.string(),
        spender: z.string().optional(),
        taker: z.string(),
      })
      .optional(),
    transactions: z.object({ approval: UnsignedTx, swap: UnsignedTx.optional() }).optional(),
    attributionSuffix: z.string().nullable().optional(),
  }),
});
export type FirmOutcome = z.infer<typeof FirmOutcomeSchema>["data"];

const ErrorEnvelope = z.object({
  error: z.object({ code: z.string(), message: z.string().optional(), request_id: z.string().optional(), details: z.record(z.string(), z.unknown()).optional() }),
});

/* -------------------------------------------------------------------------- */
/* HTTP                                                                        */
/* -------------------------------------------------------------------------- */

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface TextileDeps {
  fetch: FetchLike;
  apiUrl: string;
  /** Partner key (`tx_live_…`). Never logged or returned. */
  apiKey?: string | null;
  nowMs(): number;
}

export function defaultTextileDeps(env: NodeJS.ProcessEnv = process.env): TextileDeps {
  return { fetch: (u, i) => fetch(u, i), apiUrl: textileApiUrl(env), apiKey: env.TEXTILE_API_KEY?.trim() || null, nowMs: () => Date.now() };
}

async function textileCall(path: string, init: { method: "POST" | "GET"; body?: unknown; timeoutMs: number; claimToken?: string; auth?: boolean }, deps: TextileDeps): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (init.auth && deps.apiKey) headers.authorization = `Bearer ${deps.apiKey}`;
  if (init.claimToken) headers["x-rfq-claim"] = init.claimToken;
  let res: Response;
  try {
    res = await deps.fetch(`${deps.apiUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new TextileError("Textile FX did not answer. Try again in a few seconds.", 502, "UPSTREAM_ERROR");
  }
  const json = await res.json().catch(() => null);
  if (res.ok) return { status: res.status, json };
  const env = ErrorEnvelope.safeParse(json);
  const upstream = {
    httpStatus: res.status,
    code: env.success ? env.data.error.code : undefined,
    reason: env.success ? String((env.data.error.details as { reason?: unknown } | undefined)?.reason ?? "") || undefined : undefined,
    requestId: (env.success ? env.data.error.request_id : undefined) ?? res.headers.get("x-request-id") ?? undefined,
  };
  const msg = env.success ? (env.data.error.message ?? env.data.error.code) : `HTTP ${res.status}`;
  if (res.status === 400) throw new TextileError(`Textile FX refused the request: ${msg}`, 400, "BAD_REQUEST", upstream);
  if (res.status === 401 || res.status === 403) throw new TextileError(`Textile FX refused our credential: ${msg}`, 401, "UNAUTHORIZED", upstream);
  if (res.status === 409) throw new TextileError(`Textile FX: ${msg}`, 409, "CONFLICT", upstream);
  if (res.status === 429) throw new TextileError("Textile FX rate limit reached. Try again shortly.", 503, "RATE_LIMITED", upstream);
  throw new TextileError(`Textile FX error: ${msg}`, 502, "UPSTREAM_ERROR", upstream);
}

/* -------------------------------------------------------------------------- */
/* Preview (keyless, public quote endpoint)                                    */
/* -------------------------------------------------------------------------- */

export async function previewQuote(input: { to: string; amountUsdtAtomic: string; recipient?: string | null }, deps: TextileDeps = defaultTextileDeps()): Promise<TextileQuoteResponse> {
  const body = buildRfqBody({ to: input.to, amountUsdtAtomic: input.amountUsdtAtomic });
  const to = input.to as TextileCorridorToken;
  // Preview needs no credential: never send the partner key on the public path.
  const { json } = await textileCall("/rfq/preview", { method: "POST", body, timeoutMs: PREVIEW_TIMEOUT_MS }, deps);
  const parsed = PreviewOutcomeSchema.safeParse(json);
  if (!parsed.success) throw new TextileError("Textile FX answered off-schema. No quote was shown.", 502, "UPSTREAM_ERROR");
  const d = parsed.data.data;
  const priced = d.status === "preview" && d.buyAmount !== undefined;
  const now = deps.nowMs();
  return {
    ok: true,
    kind: "preview",
    status: priced ? "preview" : "no_quote",
    noQuoteReason: priced ? null : (d.reason ?? "no_valid_quote"),
    retryAfterMs: d.retryAfterMs ?? null,
    corridor: {
      from: "USDT",
      to,
      fromDisplay: TOKENS.USDT.displaySymbol,
      toDisplay: TOKENS[to].displaySymbol,
      fromDecimals: TOKENS.USDT.decimals,
      toDecimals: TOKENS[to].decimals,
      fiat: TOKENS[to].fiat,
      chainId: CELO_CHAIN_ID,
      reactor: CONTRACTS.textileLimitOrderReactor,
    },
    sellAmount: body.sellAmount,
    buyAmount: priced ? d.buyAmount! : null,
    feeAmount: d.feeAmount ?? null,
    takerPays: d.takerPays ?? null,
    rateRay: d.rateRay ?? null,
    rate: priced ? rateFromAmounts(body.sellAmount, d.buyAmount!, TOKENS[to].decimals) : null,
    expiresAt: new Date(now + PREVIEW_TTL_MS).toISOString(),
    ripioUrl: priced && isRipioToken(to) ? ripioRampUrl({ token: to, amount: d.buyAmount, address: input.recipient ?? undefined }) : null,
    source: "textile-rfq-v2-preview",
    fetchedAt: new Date(now).toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* Firm quote + settlement calls                                               */
/* -------------------------------------------------------------------------- */

/** EIP-712 TakerControl v1 (docs "Proof of control"). */
export const TAKER_CONTROL_TYPES = {
  TakerControl: [
    { name: "taker", type: "address" },
    { name: "chainId", type: "uint256" },
    { name: "nonce", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
  ],
} as const;

export function takerControlTypedData(taker: Address, nonce: Hex, issuedAt: number) {
  return {
    domain: { name: "Textile Taker Control", version: "1", chainId: CELO_CHAIN_ID },
    types: TAKER_CONTROL_TYPES,
    primaryType: "TakerControl" as const,
    message: { taker, chainId: BigInt(CELO_CHAIN_ID), nonce, issuedAt: BigInt(issuedAt) },
  };
}

/** The `eip191` text, byte for byte as documented (address and nonce lowercased). */
export function takerControlText(taker: string, nonce: string, issuedAt: number): string {
  return [
    "Textile Taker Control",
    "Version: 1",
    "",
    "Sign to prove you control this wallet so Textile can request a firm",
    "quote for it. This does not approve any transfer, trade or allowance.",
    "",
    `Wallet: ${taker.toLowerCase()}`,
    `Chain: ${CELO_CHAIN_ID}`,
    `Nonce: ${nonce.toLowerCase()}`,
    `Issued at: ${issuedAt}`,
  ].join("\n");
}

export interface TakerSigner {
  address: Address;
  signTypedData(td: ReturnType<typeof takerControlTypedData>): Promise<Hex>;
  signMessage(message: string): Promise<Hex>;
}

export async function signTakerProof(signer: TakerSigner, scheme: "eip712" | "eip191", nowMs: number = Date.now()): Promise<TakerProof> {
  const nonce = toHex(randomBytes(32));
  const issuedAt = nowMs;
  if (scheme === "eip191") {
    return { nonce, issuedAt, signature: await signer.signMessage(takerControlText(signer.address, nonce, issuedAt)), scheme: "eip191" };
  }
  return { nonce, issuedAt, signature: await signer.signTypedData(takerControlTypedData(signer.address, nonce, issuedAt)) };
}

export interface FirmQuote {
  rfqId: string;
  claimToken: string | null;
  sellAmount: bigint;
  buyAmount: bigint;
  feeAmount: bigint;
  takerPays: bigint;
  rateRay: string;
  expiresAtMs: number;
  orderDeadlineMs: number;
  spender: Address;
  taker: Address;
  buyToken: TextileCorridorToken;
  swap: { to: Address; data: Hex };
}

/**
 * Firm quote for `taker`. With an API key no proof is signed; without one the
 * request goes unsigned first and is signed only on `proof_of_control_required`
 * (docs: one proof covers ~12 h for this wallet + chain).
 */
export async function requestFirmQuote(
  input: { to: string; amountUsdtAtomic: string | bigint; taker: Address; signProof?: () => Promise<TakerProof> },
  deps: TextileDeps,
): Promise<FirmQuote> {
  const base = buildRfqBody({ to: input.to, amountUsdtAtomic: input.amountUsdtAtomic, taker: input.taker });
  const keyed = Boolean(deps.apiKey);
  if (!keyed && !input.signProof) throw new TextileError("Firm Textile quotes need TEXTILE_API_KEY or a taker proof", 503, "CONFIG_REQUIRED");
  let json: unknown;
  try {
    ({ json } = await textileCall("/rfq/request", { method: "POST", body: base, timeoutMs: FIRM_TIMEOUT_MS, auth: keyed }, deps));
  } catch (err) {
    if (!(err instanceof TextileError) || keyed || err.status !== 401 || err.upstream?.reason !== "proof_of_control_required") throw err;
    const takerProof = await input.signProof!();
    ({ json } = await textileCall("/rfq/request", { method: "POST", body: { ...base, takerProof }, timeoutMs: FIRM_TIMEOUT_MS }, deps));
  }
  return validateFirmQuote(json, { to: input.to as TextileCorridorToken, taker: input.taker, sellAmount: BigInt(base.sellAmount), nowMs: deps.nowMs() });
}

/** Strict checks before any call is built from Textile's answer. */
export function validateFirmQuote(json: unknown, expect: { to: TextileCorridorToken; taker: Address; sellAmount: bigint; nowMs: number }): FirmQuote {
  const parsed = FirmOutcomeSchema.safeParse(json);
  if (!parsed.success) throw new TextileError("Textile FX firm quote is off-schema; nothing was sent.", 502, "UPSTREAM_ERROR");
  const d = parsed.data.data;
  if (d.status === "no_quote") throw new TextileError(`Textile FX had no firm quote (${d.reason ?? "no_valid_quote"}).`, 503, "UPSTREAM_ERROR", { reason: d.reason });
  if (d.route) throw new TextileError(`Unsupported Textile settlement route ${d.route}`, 502, "UPSTREAM_ERROR");
  const q = d.quote;
  const swap = d.transactions?.swap;
  if (!q || !swap || !d.transactions) throw new TextileError("Textile FX quote has no swap calldata", 502, "UPSTREAM_ERROR");
  const spender = getAddress(q.spender ?? q.reactor);
  if (!TEXTILE_SPENDERS.some((s) => s.toLowerCase() === spender.toLowerCase())) throw new TextileError(`Quote spender ${spender} is not an allowlisted Textile contract`, 502, "UPSTREAM_ERROR");
  if (!isAddress(swap.to) || swap.to.toLowerCase() !== spender.toLowerCase()) throw new TextileError("Swap target differs from the quote's spender", 502, "UPSTREAM_ERROR");
  if (swap.value !== "0" || d.transactions.approval.value !== "0") throw new TextileError("Textile swap must carry zero native value", 502, "UPSTREAM_ERROR");
  if (swap.chainId !== CELO_CHAIN_ID || d.transactions.approval.chainId !== CELO_CHAIN_ID) throw new TextileError("Quote is for another chain", 502, "UPSTREAM_ERROR");
  if (d.transactions.approval.to.toLowerCase() !== TOKENS.USDT.address.toLowerCase()) throw new TextileError("Quote approval is not for USD₮", 502, "UPSTREAM_ERROR");
  if (q.taker.toLowerCase() !== expect.taker.toLowerCase()) throw new TextileError("Quote is bound to another taker", 502, "UPSTREAM_ERROR");
  const takerPays = BigInt(q.takerPays);
  if (takerPays > expect.sellAmount) throw new TextileError("takerPays exceeds the requested sell amount", 502, "UPSTREAM_ERROR");
  const expiresAtMs = Date.parse(q.expiresAt);
  if (expiresAtMs - expect.nowMs < MIN_ACCEPT_MARGIN_MS) throw new TextileError("Firm quote expires too soon to settle safely", 503, "UPSTREAM_ERROR");
  if (d.attributionSuffix) throw new TextileError("Textile tagged the swap although includeAttribution was false", 502, "UPSTREAM_ERROR");
  return {
    rfqId: d.rfqId,
    claimToken: d.claimToken ?? null,
    sellAmount: BigInt(q.sellAmount),
    buyAmount: BigInt(q.buyAmount),
    feeAmount: BigInt(q.feeAmount),
    takerPays,
    rateRay: q.rateRay,
    expiresAtMs,
    orderDeadlineMs: Date.parse(q.orderDeadline),
    spender,
    taker: getAddress(q.taker),
    buyToken: expect.to,
    swap: { to: getAddress(swap.to), data: swap.data as Hex },
  };
}

/**
 * The first Altana execute: [approve(spender, 0)?, approve(spender, takerPays), swap].
 * One atomic batch keeps the approval ahead of the swap; the swap is the last
 * call with data, so Altana's tag lands on it. USD₮ refuses nonzero→nonzero
 * approvals, hence the reset when an allowance exists but is too small.
 */
export function buildSwapCalls(q: FirmQuote, currentAllowance: bigint): SessionCall[] {
  const calls: SessionCall[] = [];
  if (currentAllowance < q.takerPays) {
    if (currentAllowance > BigInt(0)) calls.push(buildApproveCall("USDT", q.spender, BigInt(0)));
    calls.push(buildApproveCall("USDT", q.spender, q.takerPays));
  }
  calls.push({ to: q.swap.to, value: BigInt(0), data: q.swap.data });
  return calls;
}

/** Best-effort report; a failure is not a failed swap (fills reconcile on-chain). */
export async function reportRfqTx(q: Pick<FirmQuote, "rfqId" | "claimToken">, txHash: Hex, deps: TextileDeps): Promise<boolean> {
  try {
    await textileCall(`/rfq/${encodeURIComponent(q.rfqId)}/submit`, { method: "POST", body: { txHash }, timeoutMs: 15_000, claimToken: q.claimToken ?? undefined, auth: !q.claimToken }, deps);
    return true;
  } catch {
    return false;
  }
}

export async function cancelRfq(q: Pick<FirmQuote, "rfqId" | "claimToken">, deps: TextileDeps): Promise<void> {
  await textileCall(`/rfq/${encodeURIComponent(q.rfqId)}/cancel`, { method: "POST", timeoutMs: 15_000, claimToken: q.claimToken ?? undefined, auth: !q.claimToken }, deps).catch(() => {});
}
