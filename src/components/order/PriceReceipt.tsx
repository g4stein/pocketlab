"use client";

import type { ReactNode } from "react";

import { formatUnits } from "@/lib/format";

/**
 * The three prices as a receipt, from GET /api/system/status only
 * (x402.orderPriceAtomic, x402.unlockPriceAtomic; a retest is a new order and
 * costs the order price, see src/lib/x402-celo.ts). Until the status loads there
 * is no amount: never a guess.
 */
export function PriceReceipt({
  orderAtomic,
  unlockAtomic,
  symbol,
  payNow = false,
  status,
}: {
  orderAtomic: string | null;
  unlockAtomic: string | null;
  symbol: string;
  /** Adds the "You pay now" total (the order page). */
  payNow?: boolean;
  /** Per-line status slot (e.g. the receipt-settles chips on the order page). */
  status?: Partial<Record<"order" | "unlock" | "retest", ReactNode>>;
}) {
  const amt = (a: string | null) => (a ? `${formatUnits(a, 6)} ${symbol}` : "Loading…");
  return (
    <div className="receipt" aria-live="polite">
      <div>
        <span>Test run{payNow ? " (paid now)" : ""}</span>
        <span className="amount">{amt(orderAtomic)}</span>
        {status?.order && <span className="note">{status.order}</span>}
      </div>
      <div>
        <span>Unlock the recording</span>
        <span className="amount">{amt(unlockAtomic)}</span>
        <span className="note">Paid separately, after the run.{status?.unlock ? <> {status.unlock}</> : null}</span>
      </div>
      <div>
        <span>Retest after a fix</span>
        <span className="amount">{amt(orderAtomic)}</span>
        <span className="note">Optional, later. Only the person who ran Run #01 can take it: the Self gate checks.{status?.retest ? <> {status.retest}</> : null}</span>
      </div>
      {payNow && (
        <div className="total">
          <span>You pay now</span>
          <span className="amount">{amt(orderAtomic)}</span>
        </div>
      )}
    </div>
  );
}
