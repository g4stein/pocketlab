/**
 * RPC validation for mainnet tx hashes before anything is persisted.
 *
 * A hash is accepted only when, on Celo mainnet (42220):
 *   - the receipt status is `success`;
 *   - the credited account is the agent wallet: `verifyTx`'s `sender` for an
 *     Altana/Orchestrator intent, else the outer `from`;
 *   - when required, the ERC-8021 tag is ours (`altana,celo_66e4368ef8c6` for Altana sends);
 *   - for token moves, the receipt holds the matching ERC-20 `Transfer` log.
 *
 * The attribution fields we store come from this check, never from the caller.
 */
import "server-only";

import { parseEventLogs, erc20Abi, type Hex, type Log } from "viem";

import { getCeloPublicClients, getReceiptWithFallback, verifyAttributionTx, type TxReader, type VerifyTagResult } from "@/lib/attribution";
import { TOKENS, type TokenSymbol } from "@/lib/celo-config";
import type { ReceiptEvent } from "@/lib/store";

export interface TxValidationDeps {
  verifyTag(hash: Hex): Promise<VerifyTagResult>;
  getLogs(hash: Hex): Promise<readonly Pick<Log, "address" | "topics" | "data">[]>;
}

/** Reads go to CELO_RPC_URL first, then the fallback RPCs (see getCeloPublicClients). */
export function defaultTxValidationDeps(clients: TxReader | readonly TxReader[] = getCeloPublicClients()): TxValidationDeps {
  return {
    verifyTag: (hash) => verifyAttributionTx(hash, clients),
    getLogs: async (hash) => (await getReceiptWithFallback(hash, clients)).logs,
  };
}

export type TxValidation =
  | { ok: true; tag: Extract<VerifyTagResult, { ok: true }>; credited: string }
  | { ok: false; status: 404 | 409 | 422 | 502; code: "TX_NOT_FOUND" | "RPC_ERROR" | "TX_INVALID"; message: string };

export interface TxExpectation {
  /** The account that must be credited (agent wallet). */
  wallet: string;
  /** Require our tag (and Altana's combined form when `altana` is true). */
  requireTag?: boolean;
  altana?: boolean;
}

const eq = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export async function validateMainnetTx(hash: Hex, expect: TxExpectation, deps: TxValidationDeps): Promise<TxValidation> {
  const tag = await deps.verifyTag(hash);
  if (!tag.ok) return { ok: false, status: tag.status, code: tag.code, message: tag.message };
  if (tag.receiptStatus !== "success") {
    return { ok: false, status: 409, code: "TX_INVALID", message: `Tx ${hash} is ${tag.receiptStatus}, not a successful mainnet tx.` };
  }
  const credited = tag.sender ?? tag.from;
  if (!eq(credited, expect.wallet)) {
    return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${hash} is credited to ${credited}, not the agent wallet ${expect.wallet}.` };
  }
  if (expect.requireTag && (tag.verdict !== "match" || !tag.credited)) {
    return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${hash} does not carry a credited ${tag.expectedTag} ERC-8021 tag (verdict ${tag.verdict}).` };
  }
  if (expect.altana && !tag.combinedAltana) {
    return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${hash} is not tagged altana,${tag.expectedTag}.` };
  }
  return { ok: true, tag, credited };
}

/** Sum of ERC-20 Transfer values of `token` matching `from`/`to` (either may be omitted). */
export function transferredAmount(
  logs: readonly Pick<Log, "address" | "topics" | "data">[],
  token: TokenSymbol,
  filter: { from?: string; to?: string },
): bigint {
  const tokenAddr = TOKENS[token].address;
  const parsed = parseEventLogs({
    abi: erc20Abi,
    eventName: "Transfer",
    logs: logs.filter((l) => eq(l.address, tokenAddr)).map((l) => ({ ...l, blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false })) as Log[],
    strict: true,
  });
  let total = BigInt(0);
  for (const e of parsed) {
    if (filter.from && !eq(e.args.from, filter.from)) continue;
    if (filter.to && !eq(e.args.to, filter.to)) continue;
    total += e.args.value;
  }
  return total;
}

/** Receipt kinds an owner script may push through /api/admin/sync (all are Altana sends from the agent wallet). */
export const SYNCABLE_RECEIPT_KINDS = new Set<ReceiptEvent["kind"]>([
  "payout_transfer",
  "textile_swap",
  "altana_wallet_created",
  "altana_session_granted",
  "altana_session_revoked",
  "altana_execute",
  "erc8004_register",
]);

/**
 * Validates a receipt an owner script wants to persist. On success returns the
 * receipt with attribution fields replaced by what the chain says.
 */
export async function validateReceiptForSync(
  r: ReceiptEvent,
  wallet: string,
  deps: TxValidationDeps,
): Promise<{ ok: true; receipt: ReceiptEvent } | Extract<TxValidation, { ok: false }>> {
  if (!SYNCABLE_RECEIPT_KINDS.has(r.kind)) return { ok: false, status: 422, code: "TX_INVALID", message: `Receipt kind ${r.kind} cannot be synced` };
  if (!r.txHash) return { ok: false, status: 422, code: "TX_INVALID", message: "A synced receipt needs a real txHash" };
  const v = await validateMainnetTx(r.txHash as Hex, { wallet, requireTag: true, altana: true }, deps);
  if (!v.ok) return v;

  if (r.kind === "payout_transfer" || r.kind === "textile_swap") {
    if (!r.token || !r.amount) return { ok: false, status: 422, code: "TX_INVALID", message: `${r.kind} needs token and amount` };
    const logs = await deps.getLogs(r.txHash as Hex);
    const moved = transferredAmount(logs, r.token, r.kind === "payout_transfer" ? { from: wallet, to: r.to } : { from: wallet });
    if (r.kind === "payout_transfer" && moved !== BigInt(r.amount)) {
      return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${r.txHash} moved ${moved} ${r.token} to ${r.to}, not ${r.amount}` };
    }
    if (r.kind === "textile_swap" && moved < BigInt(r.amount)) {
      return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${r.txHash} moved ${moved} ${r.token} out of the wallet, below the recorded ${r.amount}` };
    }
  }
  return {
    ok: true,
    receipt: {
      ...r,
      chainId: 42220,
      from: wallet,
      attributionCodes: v.tag.codes,
      attributionVerified: v.tag.verdict === "match" && v.tag.credited,
    },
  };
}
