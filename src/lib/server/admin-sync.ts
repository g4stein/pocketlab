/**
 * Validation + merge behind POST /api/admin/sync (testable with injected RPC).
 * All receipts are validated first; nothing is written unless every one passes.
 */
import "server-only";

import { validateReceiptForSync, type TxValidationDeps } from "@/lib/server/tx-validate";
import { RELAY_SIMULATION_LABEL, type AltanaProof, type ReceiptEvent, type Store } from "@/lib/store";

export interface SyncInput {
  receipts: ReceiptEvent[];
  altanaProofs: AltanaProof[];
}

export type SyncResult =
  | { ok: true; counts: { receiptsAdded: number; receiptsSkipped: number; proofsAdded: number } }
  | { ok: false; status: number; code: "TX_NOT_FOUND" | "RPC_ERROR" | "TX_INVALID" | "BAD_REQUEST"; message: string };

export async function syncVerifiedState(input: SyncInput, deps: { store: Store; tx: TxValidationDeps; wallet: string }): Promise<SyncResult> {
  const verified: ReceiptEvent[] = [];
  for (const r of input.receipts) {
    const v = await validateReceiptForSync(r, deps.wallet, deps.tx);
    if (!v.ok) return { ok: false, status: v.status, code: v.code, message: v.message };
    verified.push(v.receipt);
  }
  for (const p of input.altanaProofs) {
    if (p.walletAddress.toLowerCase() !== deps.wallet.toLowerCase()) {
      return { ok: false, status: 422, code: "BAD_REQUEST", message: `Proof ${p.id} is for another wallet` };
    }
  }
  const counts = await deps.store.update((db) => {
    let receiptsAdded = 0;
    let receiptsSkipped = 0;
    for (const r of verified) {
      const dup = db.receipts.some((x) => x.id === r.id || (x.kind === r.kind && x.txHash?.toLowerCase() === r.txHash?.toLowerCase()));
      if (dup) receiptsSkipped++;
      else {
        db.receipts.push(r);
        receiptsAdded++;
      }
    }
    let proofsAdded = 0;
    for (const p of input.altanaProofs) {
      if (db.altanaProofs.some((x) => x.id === p.id)) continue;
      db.altanaProofs.push({ ...p, label: RELAY_SIMULATION_LABEL, source: "local-script" });
      proofsAdded++;
    }
    return { receiptsAdded, receiptsSkipped, proofsAdded };
  });
  return { ok: true, counts };
}
