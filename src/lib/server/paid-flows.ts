/**
 * Store logic for the two x402-paid flows, split into a pre-settlement
 * `reserve*` step and a post-settlement `apply*` step. Both are pure functions
 * of the database draft, run inside `store.update`, so they are atomic and the
 * same code serves the live routes and `POST /api/admin/reconcile`.
 *
 *   order:  reserveOrder  → settle → applyPaidOrder   (case created with the tx hash)
 *   unlock: reserveUnlock → settle → applyPaidUnlock  (receipt bound to the paying buyer)
 */
import "server-only";

import type { z } from "zod";

import { timecode } from "@/lib/format";
import { isCaseUnlockedFor } from "@/lib/server/bench";
import { clipPlaybackPath, clipUrlSecret, isPrivateClip } from "@/lib/server/clip-links";
import { checkRetest, newCaseRecord, type PaidNewCaseBody, RETEST_ERROR_TEXT, retestCaseRecord } from "@/lib/server/orders";
import { findBlockingIntent, patchIntent, pushIntent, sameAddress, type PayerContext } from "@/lib/server/payment-intents";
import { settlementReceipt } from "@/lib/server/x402-receipts";
import type { Database, PaymentIntent, QACase, ReceiptEvent, Submission } from "@/lib/store";
import type { Settlement } from "@/lib/x402-celo";

export type PaidOrder = { type: "new"; input: z.infer<typeof PaidNewCaseBody> } | { type: "retest"; originalId: string };

export interface FlowError {
  status: 400 | 403 | 404 | 409;
  code: "BAD_REQUEST" | "UNAUTHORIZED" | "NOT_FOUND" | "CONFLICT";
  message: string;
}

const NOTHING_CHARGED = "Nothing was charged.";

/* -------------------------------------------------------------------------- */
/* Orders                                                                      */
/* -------------------------------------------------------------------------- */

function retestError(error: Exclude<ReturnType<typeof checkRetest>, { ok: true }>["error"]): FlowError {
  const status = error === "NOT_FOUND" ? 404 : error === "ALREADY_ORDERED" ? 409 : 400;
  return { status, code: status === 404 ? "NOT_FOUND" : status === 409 ? "CONFLICT" : "BAD_REQUEST", message: `${RETEST_ERROR_TEXT[error]}. ${NOTHING_CHARGED}` };
}

/** Free check before any payment is requested (also re-run in `reserveOrder`). */
export function precheckOrder(db: Database, order: PaidOrder, nowMs: number): FlowError | null {
  if (order.type === "new") return null;
  const check = checkRetest(db, order.originalId);
  if (!check.ok) return retestError(check.error);
  const blocking = findBlockingIntent(db, "retest", order.originalId, nowMs);
  if (blocking) return blockingError("retest", blocking.uncertain);
  return null;
}

/** 409 for a competing payment: one still in flight, or an earlier one whose outcome is unknown. */
function blockingError(what: "retest" | "unlock", uncertain: boolean): FlowError {
  const subject = what === "retest" ? "A retest payment for this case" : "An unlock payment for this order";
  if (!uncertain) return { status: 409, code: "CONFLICT", message: `${subject} is already in progress. ${NOTHING_CHARGED}` };
  return {
    status: 409,
    code: "CONFLICT",
    message: `${subject.replace(/^An? /, "An earlier ")} was not confirmed and may have settled on Celo. Check your wallet on Celoscan before paying again: PocketLab reconciles it first. ${NOTHING_CHARGED}`,
  };
}

/** Only the buyer who ordered the original test may order (and so own) its retest. */
function retestOwnerError(db: Database, order: PaidOrder, payer: string | null | undefined): FlowError | null {
  if (order.type !== "retest") return null;
  const original = db.cases.find((c) => c.id === order.originalId);
  if (!original || sameAddress(original.requesterAgentAddress, payer)) return null;
  return { status: 403, code: "UNAUTHORIZED", message: `Only the buyer who ordered the original test (${original.requesterAgentAddress}) can order its retest. ${NOTHING_CHARGED}` };
}

/** After the payment is verified, before it settles: re-check and reserve the slot atomically. */
export function reserveOrder(db: Database, order: PaidOrder, ctx: PayerContext): { ok: true; intent: PaymentIntent } | { ok: false; error: FlowError } {
  const err = precheckOrder(db, order, ctx.nowMs) ?? retestOwnerError(db, order, ctx.payer);
  if (err) return { ok: false, error: err };
  const intent = order.type === "new" ? pushIntent(db, "order", null, ctx, order) : pushIntent(db, "retest", order.originalId, ctx, order);
  return { ok: true, intent };
}

export interface AppliedOrder {
  created: QACase | null;
  conflict: string | null;
  receipt: ReceiptEvent | null;
}

/** After settlement: store the case and its funding receipt. Idempotent per intent. */
export function applyPaidOrder(db: Database, intentId: string, order: PaidOrder, s: Settlement, nowMs = Date.now()): AppliedOrder {
  if (!s.payer) throw new Error("Settlement has no payer address");
  const intent = db.paymentIntents.find((i) => i.id === intentId);
  if (intent && (intent.status === "settled" || intent.status === "refund_owed")) {
    return {
      created: intent.caseId ? (db.cases.find((c) => c.id === intent.caseId) ?? null) : null,
      conflict: intent.status === "refund_owed" ? (intent.note ?? "Order was not applied") : null,
      receipt: intent.receiptId ? (db.receipts.find((r) => r.id === intent.receiptId) ?? null) : null,
    };
  }

  const receipt = settlementReceipt("x402_payment_received", s, undefined, order.type === "new" ? "Test commissioned" : "Post-fix retest commissioned");
  let created: QACase | null = null;
  let conflict: string | null = null;
  if (order.type === "new") {
    created = newCaseRecord({ ...order.input, requesterAgentAddress: s.payer, rewardUsdt: s.amountAtomic, fundingReceiptId: receipt.id });
  } else {
    // The reservation makes a lost race very unlikely; check again inside the write anyway.
    const check = checkRetest(db, order.originalId);
    const owner = retestOwnerError(db, order, s.payer);
    if (owner) conflict = "Only the buyer who ordered the original test can order its retest";
    else if (check.ok) created = retestCaseRecord(check.original, check.firstRunNullifier, s.amountAtomic, { fundingReceiptId: receipt.id, requesterAgentAddress: s.payer });
    else conflict = RETEST_ERROR_TEXT[check.error];
  }

  receipt.caseId = created?.id;
  if (conflict) receipt.meta = { ...receipt.meta, detail: `${receipt.meta?.detail ?? ""} · NOT APPLIED: ${conflict} (refund owed)` };
  db.receipts.push(receipt);
  if (created) db.cases.push(created);
  patchIntent(
    db,
    intentId,
    {
      status: conflict ? "refund_owed" : "settled",
      txHash: s.txHash ?? undefined,
      facilitatorTransaction: s.transaction.slice(0, 200),
      caseId: created?.id,
      receiptId: receipt.id,
      ...(conflict ? { note: conflict } : {}),
    },
    nowMs,
  );
  return { created, conflict, receipt };
}

/* -------------------------------------------------------------------------- */
/* Unlocks                                                                     */
/* -------------------------------------------------------------------------- */

/** The completed recording for an order (its latest run's latest submission). */
export function completedRecording(db: Database, orderId: string) {
  const c = db.cases.find((x) => x.id === orderId);
  if (!c) return null;
  const run = db.runs
    .filter((r) => r.caseId === c.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
  const sub = run
    ? db.submissions
        .filter((s) => s.runId === run.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .at(-1)
    : undefined;
  return { c, run, sub };
}

export type UnlockReport = NonNullable<ReturnType<typeof buildReport>>;

/** What buildReport needs to mint a playback link for a private clip. */
export interface ClipLinkContext {
  /** CLIP_URL_SECRET (32+ chars), or null when unset. */
  secret: string | null;
  nowMs: number;
}

export const defaultClipLinkContext = (env: NodeJS.ProcessEnv = process.env): ClipLinkContext => ({ secret: clipUrlSecret(env), nowMs: Date.now() });

/** True when the order's recording is private but no link can be minted (CLIP_URL_SECRET unset): refuse before any payment. */
export function privateClipNeedsSecret(db: Database, orderId: string, ctx: ClipLinkContext): boolean {
  const sub = completedRecording(db, orderId)?.sub;
  return Boolean(sub && isPrivateClip(sub) && !ctx.secret);
}

/**
 * Where the buyer plays the clip.
 *   private clip → fresh signed same-origin /api/clips/<submissionId> link (10 min); the
 *                  private blob reference itself is never returned.
 *   legacy       → the stored unlisted Blob URL, or the local /api/uploads path made absolute.
 */
function playback(sub: Submission, origin: string, ctx: ClipLinkContext) {
  if (isPrivateClip(sub)) {
    if (!ctx.secret) return { clipUrl: null, clipAccess: "signed" as const, clipUrlExpiresAt: null };
    const link = clipPlaybackPath(sub.id, ctx.secret, ctx.nowMs);
    return { clipUrl: `${origin}${link.path}`, clipAccess: "signed" as const, clipUrlExpiresAt: new Date(link.expiresAtMs).toISOString() };
  }
  return { clipUrl: sub.clipUrl.startsWith("/") ? `${origin}${sub.clipUrl}` : sub.clipUrl, clipAccess: "unlisted" as const, clipUrlExpiresAt: null };
}

/** Clip playback link + timestamped failure report. Only ever returned to the paying buyer. */
export function buildReport(db: Database, orderId: string, origin: string, clips: ClipLinkContext = defaultClipLinkContext()) {
  const rec = completedRecording(db, orderId);
  if (!rec?.run || !rec.sub) return null;
  const { c, run, sub } = rec;
  const { clipUrl, clipAccess, clipUrlExpiresAt } = playback(sub, origin, clips);
  const payout = db.payouts.find((p) => p.runId === run.id);
  return {
    orderId: c.id,
    retestOfCaseId: c.retestOfCaseId ?? null,
    task: c.task,
    releaseUrl: c.releaseUrl,
    status: c.status,
    run: { id: run.id, kind: run.kind, selfAgentId: run.selfAgentId },
    submissionId: sub.id,
    recording: {
      clipUrl,
      /** "signed": private clip, `clipUrl` expires at `clipUrlExpiresAt` (re-read for a new one). "unlisted": legacy public URL. */
      clipAccess,
      clipUrlExpiresAt,
      clipSha256: sub.clipSha256,
      durationSec: sub.clipDurationSec,
      device: sub.device,
      submittedAt: sub.createdAt,
    },
    verdict: sub.verdict,
    failure: sub.failure ? { atSec: sub.failure.atSec, timecode: timecode(sub.failure.atSec), label: sub.failure.label } : null,
    notes: sub.notes ?? null,
    payout: payout ? { status: payout.status, token: payout.token, payoutTxHash: payout.payoutTxHash ?? null } : null,
    next: { accept: `/api/orders/${c.id}/accept` },
  };
}

/** Free checks before any payment is requested. */
export function precheckUnlock(db: Database, orderId: string): FlowError | null {
  const rec = completedRecording(db, orderId);
  if (!rec) return { status: 404, code: "NOT_FOUND", message: `Order ${orderId} not found` };
  if (!rec.run || !rec.sub) return { status: 409, code: "CONFLICT", message: `This order has no completed recording yet. ${NOTHING_CHARGED}` };
  return null;
}

export type UnlockReservation =
  | { ok: true; intent: PaymentIntent }
  /** The verified payer already unlocked: answer with the report and cancel the payment. */
  | { ok: false; alreadyUnlocked: true }
  | { ok: false; alreadyUnlocked?: false; error: FlowError };

/**
 * After the payment is verified (the payer proved control of their key by
 * signing it), before it settles:
 *   - only the buyer who ordered the test may unlock it;
 *   - a buyer who already unlocked gets the report again for free;
 *   - a second concurrent unlock payment is refused while the first is in flight.
 */
export function reserveUnlock(db: Database, orderId: string, ctx: PayerContext): UnlockReservation {
  const err = precheckUnlock(db, orderId);
  if (err) return { ok: false, error: err };
  const c = db.cases.find((x) => x.id === orderId)!;
  if (!sameAddress(c.requesterAgentAddress, ctx.payer)) {
    return { ok: false, error: { status: 403, code: "UNAUTHORIZED", message: `Only the buyer who ordered this test (${c.requesterAgentAddress}) can unlock it. ${NOTHING_CHARGED}` } };
  }
  if (isCaseUnlockedFor(db, c, ctx.payer)) return { ok: false, alreadyUnlocked: true };
  const blocking = findBlockingIntent(db, "unlock", orderId, ctx.nowMs);
  if (blocking) return { ok: false, error: blockingError("unlock", blocking.uncertain) };
  return { ok: true, intent: pushIntent(db, "unlock", orderId, ctx, { orderId }) };
}

/** After settlement: bind the unlock receipt to the payer. Idempotent per intent. */
export function applyPaidUnlock(db: Database, intentId: string, orderId: string, s: Settlement, nowMs = Date.now()): { receipt: ReceiptEvent; duplicate: boolean } {
  const intent = db.paymentIntents.find((i) => i.id === intentId);
  if (intent && (intent.status === "settled" || intent.status === "refund_owed") && intent.receiptId) {
    const existing = db.receipts.find((r) => r.id === intent.receiptId);
    if (existing) return { receipt: existing, duplicate: intent.status === "refund_owed" };
  }
  const c = db.cases.find((x) => x.id === orderId);
  const duplicate = Boolean(c && isCaseUnlockedFor(db, c, s.payer));
  const receipt = settlementReceipt("x402_unlock_received", s, orderId, duplicate ? "Duplicate unlock (refund owed)" : "Recording unlocked");
  db.receipts.push(receipt);
  patchIntent(
    db,
    intentId,
    {
      status: duplicate ? "refund_owed" : "settled",
      txHash: s.txHash ?? undefined,
      facilitatorTransaction: s.transaction.slice(0, 200),
      caseId: orderId,
      receiptId: receipt.id,
      ...(duplicate ? { note: "This buyer had already unlocked the order" } : {}),
    },
    nowMs,
  );
  return { receipt, duplicate };
}
