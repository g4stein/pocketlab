/**
 * Replays a settled x402 payment whose result could not be stored
 * (`settled_unrecorded`) or whose settlement timed out (`indeterminate`).
 *
 * The tx hash is checked on Celo first: the receipt must be successful and hold
 * an ERC-20 Transfer of the intent's asset, from the intent's payer to its
 * PayTo, of at least the intent's amount. Then the same `apply*` function the
 * live route uses runs against the stored order input.
 */
import "server-only";

import type { Hex, Log } from "viem";
import { z } from "zod";

import { getCeloPublicClient } from "@/lib/attribution";
import { CELO_CAIP2, x402AssetByAddress } from "@/lib/celo-config";
import { PaidNewCaseBody } from "@/lib/server/orders";
import { applyPaidOrder, applyPaidUnlock, type PaidOrder } from "@/lib/server/paid-flows";
import { isUncertainIntent } from "@/lib/server/payment-intents";
import { transferredAmount } from "@/lib/server/tx-validate";
import type { PaymentIntent, Store } from "@/lib/store";
import type { Settlement } from "@/lib/x402-celo";

export interface ReconcileDeps {
  store: Store;
  getReceipt(hash: Hex): Promise<{ status: "success" | "reverted"; logs: readonly Pick<Log, "address" | "topics" | "data">[] } | null>;
  nowMs(): number;
}

export function defaultReconcileDeps(store: Store): ReconcileDeps {
  const client = getCeloPublicClient();
  return {
    store,
    getReceipt: async (hash) => {
      try {
        const r = await client.getTransactionReceipt({ hash });
        return { status: r.status, logs: r.logs };
      } catch {
        return null;
      }
    },
    nowMs: () => Date.now(),
  };
}

export type ReconcileResult =
  | { ok: true; intent: PaymentIntent; alreadyDone: boolean }
  | { ok: false; status: 404 | 409 | 422; code: "NOT_FOUND" | "CONFLICT" | "TX_INVALID" | "TX_NOT_FOUND"; message: string };

const OrderInput = z.union([
  z.object({ type: z.literal("new"), input: PaidNewCaseBody }),
  z.object({ type: z.literal("retest"), originalId: z.string().min(1).max(100) }),
]);
const UnlockInput = z.object({ orderId: z.string().min(1).max(100) });

const RECONCILABLE = new Set<PaymentIntent["status"]>(["settled_unrecorded", "indeterminate", "reserved"]);

/** Intents the owner must look at: uncertain payments (they block competing payments) and refunds owed. */
export function intentsNeedingAttention(intents: readonly PaymentIntent[], nowMs: number): PaymentIntent[] {
  return intents.filter((i) => i.status === "refund_owed" || isUncertainIntent(i, nowMs));
}

/**
 * Releases an uncertain intent that never settled, so the buyer can pay again.
 * Only for a timed-out (`indeterminate`) or abandoned (`reserved` past its TTL)
 * intent with no tx hash, after the owner checked on Celoscan that the payer's
 * wallet sent nothing to PayTo. A `settled_unrecorded` intent has a hash: reconcile it.
 */
export async function releaseIntent(args: { intentId: string }, deps: Pick<ReconcileDeps, "store" | "nowMs">): Promise<ReconcileResult> {
  return deps.store.update((db): ReconcileResult => {
    const intent = db.paymentIntents.find((i) => i.id === args.intentId);
    if (!intent) return { ok: false, status: 404, code: "NOT_FOUND", message: `Payment intent ${args.intentId} not found` };
    if (intent.status === "released") return { ok: true, intent, alreadyDone: true };
    const nowMs = deps.nowMs();
    if (intent.txHash || !isUncertainIntent(intent, nowMs) || intent.status === "settled_unrecorded") {
      return { ok: false, status: 409, code: "CONFLICT", message: `Intent is ${intent.status}${intent.txHash ? ` with tx ${intent.txHash}` : ""}; only an unsettled timed-out or abandoned intent can be released.` };
    }
    Object.assign(intent, { status: "released", note: `Released by owner after checking Celo (was ${intent.status})`, updatedAt: new Date(nowMs).toISOString() });
    return { ok: true, intent, alreadyDone: false };
  });
}

export async function reconcileIntent(args: { intentId: string; txHash?: Hex }, deps: ReconcileDeps): Promise<ReconcileResult> {
  const db = await deps.store.read();
  const intent = db.paymentIntents.find((i) => i.id === args.intentId);
  if (!intent) return { ok: false, status: 404, code: "NOT_FOUND", message: `Payment intent ${args.intentId} not found` };
  if (intent.status === "settled" || intent.status === "refund_owed") return { ok: true, intent, alreadyDone: true };
  if (!RECONCILABLE.has(intent.status)) return { ok: false, status: 409, code: "CONFLICT", message: `Intent is ${intent.status}; nothing to reconcile.` };

  const hash = (intent.txHash ?? args.txHash) as Hex | undefined;
  if (!hash) return { ok: false, status: 422, code: "TX_INVALID", message: "No settlement tx hash is stored for this intent; pass txHash." };
  if (intent.txHash && args.txHash && intent.txHash.toLowerCase() !== args.txHash.toLowerCase()) {
    return { ok: false, status: 409, code: "CONFLICT", message: `The intent already records tx ${intent.txHash}.` };
  }
  const reused = db.receipts.some((r) => (r.kind === "x402_payment_received" || r.kind === "x402_unlock_received") && r.txHash?.toLowerCase() === hash.toLowerCase());
  if (reused) return { ok: false, status: 409, code: "CONFLICT", message: `Tx ${hash} already funds another receipt.` };

  const asset = x402AssetByAddress(intent.asset);
  if (!asset) return { ok: false, status: 422, code: "TX_INVALID", message: `Intent asset ${intent.asset} is not an x402 asset.` };
  const receipt = await deps.getReceipt(hash);
  if (!receipt) return { ok: false, status: 404, code: "TX_NOT_FOUND", message: `No transaction ${hash} on Celo mainnet.` };
  if (receipt.status !== "success") return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${hash} reverted.` };
  const moved = transferredAmount(receipt.logs, asset.symbol, { from: intent.payer, to: intent.payTo });
  if (moved < BigInt(intent.amountAtomic)) {
    return { ok: false, status: 422, code: "TX_INVALID", message: `Tx ${hash} moved ${moved} ${asset.symbol} from ${intent.payer} to ${intent.payTo}, below ${intent.amountAtomic}.` };
  }

  const s: Settlement = {
    txHash: hash,
    transaction: hash,
    payer: intent.payer as `0x${string}`,
    network: CELO_CAIP2,
    asset,
    amountAtomic: intent.amountAtomic,
    payTo: intent.payTo as `0x${string}`,
  };
  let input: unknown;
  try {
    input = JSON.parse(intent.input);
  } catch {
    return { ok: false, status: 422, code: "TX_INVALID", message: "Stored order input is not JSON." };
  }

  if (intent.kind === "unlock") {
    const parsed = UnlockInput.safeParse(input);
    if (!parsed.success) return { ok: false, status: 422, code: "TX_INVALID", message: "Stored unlock input is invalid." };
    await deps.store.update((draft) => applyPaidUnlock(draft, intent.id, parsed.data.orderId, s, deps.nowMs()));
  } else {
    const parsed = OrderInput.safeParse(input);
    if (!parsed.success) return { ok: false, status: 422, code: "TX_INVALID", message: "Stored order input is invalid." };
    await deps.store.update((draft) => applyPaidOrder(draft, intent.id, parsed.data as PaidOrder, s, deps.nowMs()));
  }
  const after = (await deps.store.read()).paymentIntents.find((i) => i.id === intent.id)!;
  return { ok: true, intent: after, alreadyDone: false };
}
