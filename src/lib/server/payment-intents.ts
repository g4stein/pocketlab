/**
 * Pre-settlement reservations for x402 payments (see PaymentIntentSchema).
 *
 * The reservation is written inside the same atomic store update that checks
 * whether the payment is still wanted, AFTER the facilitator verified the signed
 * payment and BEFORE it settles. A competing payment for the same unlock or
 * retest therefore sees the reservation and is refused with nothing charged.
 */
import "server-only";

import { newId, PAYMENT_INTENT_TTL_MS, type Database, type PaymentIntent, type Store } from "@/lib/store";

export interface PayerContext {
  payer: string;
  payTo: string;
  asset: string;
  amountAtomic: string;
  nowMs: number;
}

export const sameAddress = (a?: string | null, b?: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/**
 * A payment whose outcome is unknown: the settle timed out (`indeterminate`),
 * it settled but was not stored (`settled_unrecorded`), or the function died
 * mid-settlement (`reserved` past its TTL, which is longer than the routes'
 * maxDuration). It may have moved funds, so it keeps blocking competing
 * payments until `POST /api/admin/reconcile` applies or releases it.
 */
export function isUncertainIntent(i: PaymentIntent, nowMs: number): boolean {
  return i.status === "indeterminate" || i.status === "settled_unrecorded" || (i.status === "reserved" && Date.parse(i.expiresAt) <= nowMs);
}

/** A reservation in flight, or an uncertain payment, blocks competing payments for the same unlock or retest. */
export function isBlockingIntent(i: PaymentIntent, nowMs: number): boolean {
  return i.status === "reserved" || isUncertainIntent(i, nowMs);
}

export function findBlockingIntent(db: Database, kind: PaymentIntent["kind"], key: string, nowMs: number): { intent: PaymentIntent; uncertain: boolean } | null {
  const intent = db.paymentIntents.find((i) => i.kind === kind && i.key === key && isBlockingIntent(i, nowMs));
  return intent ? { intent, uncertain: isUncertainIntent(intent, nowMs) } : null;
}

export function hasBlockingIntent(db: Database, kind: PaymentIntent["kind"], key: string, nowMs: number): boolean {
  return findBlockingIntent(db, kind, key, nowMs) !== null;
}

/** Builds and stores a reservation. Call inside `store.update`. */
export function pushIntent(db: Database, kind: PaymentIntent["kind"], key: string | null, ctx: PayerContext, input: unknown): PaymentIntent {
  const at = new Date(ctx.nowMs).toISOString();
  const id = newId("pi");
  const intent: PaymentIntent = {
    id,
    createdAt: at,
    updatedAt: at,
    kind,
    key: key ?? id,
    payer: ctx.payer,
    payTo: ctx.payTo,
    asset: ctx.asset,
    amountAtomic: ctx.amountAtomic,
    input: JSON.stringify(input ?? null),
    status: "reserved",
    expiresAt: new Date(ctx.nowMs + PAYMENT_INTENT_TTL_MS).toISOString(),
  };
  db.paymentIntents.push(intent);
  return intent;
}

export type IntentPatch = Partial<Pick<PaymentIntent, "status" | "txHash" | "facilitatorTransaction" | "note" | "caseId" | "receiptId">>;

export function patchIntent(db: Database, id: string, patch: IntentPatch, nowMs = Date.now()): PaymentIntent | null {
  const intent = db.paymentIntents.find((i) => i.id === id);
  if (!intent) return null;
  Object.assign(intent, patch, { updatedAt: new Date(nowMs).toISOString() });
  return intent;
}

/** Best effort: a failing store must never hide the original outcome from the caller. */
export async function markIntent(store: Store, id: string, patch: IntentPatch): Promise<boolean> {
  try {
    await store.update((db) => {
      patchIntent(db, id, patch);
    });
    return true;
  } catch (err) {
    console.error("[x402] could not update payment intent", { id, patch, err });
    return false;
  }
}
