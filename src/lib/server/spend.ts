/**
 * What the agent wallet spent in the session's current spend period, from
 * stored receipts that have a real tx hash. Altana periods are fixed UTC
 * windows (SDK `startOfSpendPeriod`). Relay fees are not in receipts, so the
 * on-chain headroom is a little lower than this suggests.
 */
import "server-only";

import { startOfSpendPeriod } from "@altananetwork/sdk";

import type { TokenSymbol } from "@/lib/celo-config";
import type { Database } from "@/lib/store";
import type { SpendPeriod } from "@/lib/altana-policy";

/** Receipt kinds that move tokens out of the agent wallet. */
export const OUTGOING_KINDS = new Set(["payout_transfer", "textile_swap", "x402_payment_sent", "altana_execute", "buy_call"]);

export function spentInPeriod(db: Database, wallet: string, token: TokenSymbol, period: SpendPeriod, nowMs: number): bigint {
  const start = new Date(startOfSpendPeriod(Math.floor(nowMs / 1000), period) * 1000).toISOString();
  let total = BigInt(0);
  for (const r of db.receipts) {
    if (!r.txHash || r.token !== token || !r.amount || !OUTGOING_KINDS.has(r.kind)) continue;
    if (r.from?.toLowerCase() !== wallet.toLowerCase() || r.createdAt < start) continue;
    total += BigInt(r.amount);
  }
  return total;
}
