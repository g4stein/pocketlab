/** Turns a real x402 settlement into a stored ReceiptEvent. */
import "server-only";

import { celoscanTxUrl } from "@/lib/celo-config";
import { formatUnits } from "@/lib/format";
import { newId, nowIso, type ReceiptEvent } from "@/lib/store";
import type { Settlement } from "@/lib/x402-celo";

export function settlementReceipt(kind: "x402_payment_received" | "x402_unlock_received", s: Settlement, caseId: string | undefined, detail: string): ReceiptEvent {
  return {
    id: newId("rcpt"),
    createdAt: nowIso(),
    kind,
    chainId: 42220,
    // Only a well-formed 32-byte hash from the facilitator is stored as txHash; anything else stays in meta.
    txHash: s.txHash ?? undefined,
    from: s.payer ?? undefined,
    to: s.payTo,
    token: s.asset.symbol,
    amount: s.amountAtomic,
    // The Celo facilitator does not write ERC-8021 Schema 2 yet (docs/SDK_NOTES.md §6.5).
    attributionCodes: [],
    attributionVerified: null,
    caseId,
    meta: {
      detail: `${detail} · ${formatUnits(s.amountAtomic, s.asset.decimals)} ${s.asset.displaySymbol}`,
      asset: s.asset.address,
      network: s.network,
      facilitatorTransaction: s.transaction,
    },
  };
}

export function publicReceipt(s: Settlement) {
  return {
    txHash: s.txHash,
    celoscanUrl: s.txHash ? celoscanTxUrl(s.txHash) : null,
    payer: s.payer,
    payTo: s.payTo,
    asset: s.asset.address,
    symbol: s.asset.displaySymbol,
    amount: s.amountAtomic,
    network: s.network,
  };
}
