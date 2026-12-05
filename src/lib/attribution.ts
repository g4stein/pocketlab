/**
 * ERC-8021 attribution on Celo mainnet: tagging for EOA scripts and the live
 * verifier behind POST /api/verify-tag.
 *
 * Server-only: wallet clients built here hold private keys, and the verifier
 * talks to the RPC with server-side configuration.
 *
 * Tagging rule (docs/SDK_NOTES.md §4): every PocketLab-initiated tx goes
 * through Altana `execute(...)`, which appends `altana,celo_66e4368ef8c6`. The
 * only other allowed send path is a viem wallet client extended with
 * `withAttribution(CELO_ATTRIBUTION_TAG)`, which `createAttributedWalletClient`
 * builds. Never send from a bare client.
 */
import "server-only";

import {
  fromDataSuffix,
  ORCHESTRATOR_ADDRESSES,
  ENTRY_POINT_ADDRESSES,
  toDataSuffix,
  verifyTx,
  withAttribution,
  type DecodedSuffix,
  type TxClient,
} from "@celo/attribution-tags";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  assertAttributionTag,
  CELO_ATTRIBUTION_TAG,
  CELO_CHAIN,
  CELO_CHAIN_ID,
  CELO_DEFAULT_RPC_URL,
  celoscanTxUrl,
} from "@/lib/celo-config";

/** Altana always writes its own code first (`ALTANA_CODE` in @altananetwork/sdk). */
export const ALTANA_CODE = "altana";

export function celoRpcUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.CELO_RPC_URL?.trim() || CELO_DEFAULT_RPC_URL;
}

function createCeloPublicClient(rpcUrl: string = celoRpcUrl()) {
  return createPublicClient({ chain: CELO_CHAIN, transport: http(rpcUrl, { timeout: 15_000, retryCount: 1 }) });
}

/** Celo mainnet public client type (carries Celo's tx formatters). */
export type CeloPublicClient = ReturnType<typeof createCeloPublicClient>;

let publicClient: CeloPublicClient | undefined;

/** Read-only Celo mainnet client (lazy; no network access at import time). */
export function getCeloPublicClient(): CeloPublicClient {
  publicClient ??= createCeloPublicClient();
  return publicClient;
}

/**
 * Public RPCs tried after CELO_RPC_URL when it has no record of a tx or its
 * receipt. On 2026-12-04 forno and dRPC answered `null` for the receipts of
 * our Altana payouts while Ankr returned them, so a single RPC made tagged
 * txs look untagged.
 */
export const CELO_FALLBACK_RPC_URLS: readonly string[] = ["https://rpc.ankr.com/celo"];

/** CELO_RPC_URL first, then CELO_RPC_FALLBACK_URLS (comma-separated; set it to "none" to disable), de-duplicated. */
export function celoRpcUrls(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.CELO_RPC_FALLBACK_URLS?.trim();
  const fallbacks = raw === undefined || raw === "" ? CELO_FALLBACK_RPC_URLS : raw.toLowerCase() === "none" ? [] : raw.split(",").map((u) => u.trim()).filter(Boolean);
  return [...new Set([celoRpcUrl(env), ...fallbacks])];
}

let publicClients: readonly CeloPublicClient[] | undefined;

/** Primary client followed by the fallbacks, for reads where one RPC's `null` is not an answer. */
export function getCeloPublicClients(): readonly CeloPublicClient[] {
  publicClients ??= [getCeloPublicClient(), ...celoRpcUrls().slice(1).map((u) => createCeloPublicClient(u))];
  return publicClients;
}

/** Narrow read surface used by verifyAttributionTx, so tests can pass plain fakes. */
export type TxReader = Pick<CeloPublicClient, "getTransaction" | "getTransactionReceipt">;

const asList = (c: TxReader | readonly TxReader[]): readonly TxReader[] => (Array.isArray(c) ? (c as readonly TxReader[]) : [c as TxReader]);

/** First receipt any client returns. Throws the last error when none has it. */
export async function getReceiptWithFallback(hash: Hex, clients: TxReader | readonly TxReader[] = getCeloPublicClients()) {
  let last: unknown = new Error(`No receipt for ${hash}`);
  for (const c of asList(clients)) {
    try {
      return await c.getTransactionReceipt({ hash });
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/**
 * viem wallet client for local EOA scripts that appends our ERC-8021 tag to
 * every `sendTransaction` / `writeContract` (including plain value transfers).
 * Refuses to build if the tag is blank or malformed.
 */
export function createAttributedWalletClient(privateKey: Hex, rpcUrl: string = celoRpcUrl()) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) throw new Error("createAttributedWalletClient: expected a 0x-prefixed 32-byte private key");
  const tag = assertAttributionTag(CELO_ATTRIBUTION_TAG);
  const account = privateKeyToAccount(privateKey);
  return createWalletClient({ account, chain: CELO_CHAIN, transport: http(rpcUrl) }).extend(withAttribution(tag));
}

/* -------------------------------------------------------------------------- */
/* Pure helpers (unit-tested)                                                  */
/* -------------------------------------------------------------------------- */

/** ERC-8021 Schema 0 suffix for one code or a merged list (e.g. ["altana", "celo_66e4368ef8c6"]). */
export function encodeAttributionSuffix(codes: string | readonly string[]): Hex {
  const list = typeof codes === "string" ? [codes] : codes;
  list.forEach((c) => assertAttributionTag(c));
  return toDataSuffix(codes) as Hex;
}

/** Decodes the ERC-8021 suffix at the end of any calldata. Null when untagged. */
export function decodeAttributionSuffix(calldata: string | null | undefined): DecodedSuffix | null {
  if (!calldata || !/^0x[0-9a-fA-F]*$/.test(calldata) || calldata.length < 4) return null;
  try {
    return fromDataSuffix(calldata as Hex);
  } catch {
    return null;
  }
}

export interface TagMatch {
  /** Our tag is one of the decoded codes. */
  tagPresent: boolean;
  /** The suffix is Altana's merged `altana,<our tag>` form. */
  combinedAltana: boolean;
  /** Indexers that read a single code take the last one; it should be ours. */
  lastCodeIsOurs: boolean;
}

export function matchAttribution(codes: readonly string[], tag: string = CELO_ATTRIBUTION_TAG): TagMatch {
  const tagPresent = codes.includes(tag);
  return {
    tagPresent,
    combinedAltana: tagPresent && codes.includes(ALTANA_CODE),
    lastCodeIsOurs: codes.at(-1) === tag,
  };
}

/* -------------------------------------------------------------------------- */
/* Live verifier                                                               */
/* -------------------------------------------------------------------------- */

export type VerifyTagResult =
  | {
      ok: true;
      hash: Hex;
      chainId: typeof CELO_CHAIN_ID;
      celoscanUrl: string;
      /** match: our tag present · other_tags: tagged, but not with ours · untagged: no ERC-8021 suffix. */
      verdict: "match" | "other_tags" | "untagged";
      expectedTag: string;
      codes: string[];
      schemaId: number | null;
      /** Credited account for relayed intents / user ops (Altana, ERC-4337). Null for plain txs. */
      sender: string | null;
      /** How the codes were read. */
      method: "verifyTx" | "raw_suffix" | "none";
      /** Raw outer-calldata decode of a wrapper call is unverified (the intent may not have executed). */
      credited: boolean;
      from: string;
      to: string | null;
      receiptStatus: "success" | "reverted" | "pending";
      blockNumber: string | null;
    } & TagMatch
  | { ok: false; status: 404 | 502; code: "TX_NOT_FOUND" | "RPC_ERROR"; message: string };

type MinimalTx = { input: Hex; to: string | null; from: string; blockNumber: bigint | null };

const lower = (xs: readonly string[]) => xs.map((x) => x.toLowerCase());
const WRAPPER_TARGETS = new Set(lower([...Object.values(ORCHESTRATOR_ADDRESSES), ...Object.values(ENTRY_POINT_ADDRESSES)]));

/**
 * Reads the tx from Celo mainnet and decodes its ERC-8021 attribution.
 *
 * 1. `getTransaction` ourselves, so "not found" and RPC failures are distinct
 *    errors (verifyTx swallows both into null).
 * 2. `verifyTx` with that tx: handles plain calldata, Altana/Porto
 *    Orchestrator intents (credits `sender` only if the intent executed) and
 *    ERC-4337 bundles.
 * 3. Fallback: decode the raw outer calldata suffix. For a wrapper call this
 *    is reported with `credited: false`.
 *
 * Each read tries the clients in order until one has the tx / receipt
 * (see CELO_FALLBACK_RPC_URLS). 404 only when every client says not found.
 */
export async function verifyAttributionTx(hash: Hex, clients: TxReader | readonly TxReader[] = getCeloPublicClients()): Promise<VerifyTagResult> {
  const list = asList(clients);
  let fetched: MinimalTx | null = null;
  let notFound = 0;
  for (const c of list) {
    try {
      const t = await c.getTransaction({ hash });
      fetched = { input: t.input, to: t.to ?? null, from: t.from, blockNumber: t.blockNumber ?? null };
      break;
    } catch (err) {
      if (err instanceof Error && err.name === "TransactionNotFoundError") notFound += 1;
    }
  }
  if (!fetched) {
    if (notFound === list.length) {
      return { ok: false, status: 404, code: "TX_NOT_FOUND", message: `No transaction ${hash} on Celo mainnet (chain ${CELO_CHAIN_ID}).` };
    }
    return { ok: false, status: 502, code: "RPC_ERROR", message: "The Celo RPC did not answer. Try again in a few seconds." };
  }
  const tx = fetched;

  let receipt: Awaited<ReturnType<TxReader["getTransactionReceipt"]>> | null = null;
  try {
    receipt = await getReceiptWithFallback(hash, list);
  } catch {
    receipt = null;
  }
  const receiptStatus: "success" | "reverted" | "pending" = receipt?.status ?? "pending";

  // Hand verifyTx the tx and receipt we already have (it needs the receipt for wrapper calls).
  const txClient: TxClient = {
    getTransaction: async () => ({ input: tx.input, to: tx.to }),
    getTransactionReceipt: async (args) => {
      const r = receipt && args.hash.toLowerCase() === hash.toLowerCase() ? receipt : await getReceiptWithFallback(args.hash, list);
      return { status: r.status, logs: r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data })) };
    },
  };

  let decoded: DecodedSuffix | null = await verifyTx({ client: txClient, hash });
  let method: "verifyTx" | "raw_suffix" | "none" = decoded ? "verifyTx" : "none";
  const isWrapper = Boolean(tx.to && WRAPPER_TARGETS.has(tx.to.toLowerCase()));
  let credited = Boolean(decoded) && receiptStatus === "success";
  if (!decoded) {
    decoded = decodeAttributionSuffix(tx.input);
    if (decoded) {
      method = "raw_suffix";
      credited = !isWrapper && receiptStatus === "success";
    }
  }

  const codes = decoded?.codes ?? [];
  const m = matchAttribution(codes);
  return {
    ok: true,
    hash,
    chainId: CELO_CHAIN_ID,
    celoscanUrl: celoscanTxUrl(hash),
    verdict: codes.length === 0 ? "untagged" : m.tagPresent ? "match" : "other_tags",
    expectedTag: CELO_ATTRIBUTION_TAG,
    codes,
    schemaId: decoded?.schemaId ?? null,
    sender: decoded?.sender ?? null,
    method,
    credited,
    from: tx.from,
    to: tx.to,
    receiptStatus,
    blockNumber: tx.blockNumber?.toString() ?? null,
    ...m,
  };
}
