import type { NextRequest } from "next/server";

import { timecode } from "@/lib/format";
import { apiError, json } from "@/lib/server/api";
import { isCaseUnlocked } from "@/lib/server/bench";
import { publicReceipt, settlementReceipt } from "@/lib/server/x402-receipts";
import { getStore, type Database } from "@/lib/store";
import { handlePaidRequest } from "@/lib/x402-celo";

const ORDER_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The completed recording for an order (its latest run's latest submission). */
function completedRecording(db: Database, orderId: string) {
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

function report(origin: string, rec: NonNullable<ReturnType<typeof completedRecording>>) {
  const { c, run, sub } = rec;
  if (!run || !sub) return null;
  const clipUrl = sub.clipUrl.startsWith("/") ? `${origin}${sub.clipUrl}` : sub.clipUrl;
  return {
    orderId: c.id,
    retestOfCaseId: c.retestOfCaseId ?? null,
    task: c.task,
    releaseUrl: c.releaseUrl,
    run: { id: run.id, kind: run.kind, selfAgentId: run.selfAgentId },
    recording: {
      clipUrl,
      clipSha256: sub.clipSha256,
      durationSec: sub.clipDurationSec,
      device: sub.device,
      submittedAt: sub.createdAt,
    },
    verdict: sub.verdict,
    failure: sub.failure ? { atSec: sub.failure.atSec, timecode: timecode(sub.failure.atSec), label: sub.failure.label } : null,
    notes: sub.notes ?? null,
  };
}

/**
 * x402-protected unlock of one completed recording: full clip URL plus the
 * timestamped failure report. After the first paid unlock the recording is
 * public on the bench, so later calls return it without charging again.
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/x402/results/[orderId]/unlock">) {
  const { orderId } = await ctx.params;
  const origin = req.nextUrl.origin;

  return handlePaidRequest<{ orderId: string }>(req, {
    kind: "unlock",
    prepare: async () => {
      if (!ORDER_ID.test(orderId)) return { ok: false, response: apiError(400, { code: "BAD_REQUEST", message: "Invalid order id" }) };
      const db = await getStore().read();
      const rec = completedRecording(db, orderId);
      if (!rec) return { ok: false, response: apiError(404, { code: "NOT_FOUND", message: `Order ${orderId} not found` }) };
      const r = report(origin, rec);
      if (!r) return { ok: false, response: apiError(409, { code: "CONFLICT", message: "This order has no completed recording yet. Nothing was charged." }) };
      if (isCaseUnlocked(db, rec.c)) return { ok: false, response: json({ ok: true, alreadyUnlocked: true, report: r }) };
      return { ok: true, value: { orderId } };
    },
    fulfil: async ({ orderId: id }, s) => {
      const r = await getStore().update((db) => {
        db.receipts.push(settlementReceipt("x402_unlock_received", s, id, "Recording unlocked"));
        const rec = completedRecording(db, id);
        return rec ? report(origin, rec) : null;
      });
      return { status: 200, body: { ok: true, alreadyUnlocked: false, report: r, receipt: publicReceipt(s) } };
    },
  });
}
