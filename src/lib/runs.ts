import "server-only";

import { celoscanTxUrl } from "@/lib/celo-config";
import type { Database, Tester } from "@/lib/store";

/** The tester's own run on a case, with its submission and payout, safe for the browser. */
export function myRunView(db: Database, tester: Tester, caseId: string) {
  const run = db.runs
    .filter((r) => r.caseId === caseId && r.testerAgentAddress.toLowerCase() === tester.agentAddress.toLowerCase())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!run) return null;
  const submission = db.submissions.find((s) => s.runId === run.id);
  const payout = run.payoutReceiptId ? db.receipts.find((r) => r.id === run.payoutReceiptId) : undefined;
  return {
    id: run.id,
    status: run.status,
    payoutToken: run.payoutToken,
    payoutAddress: run.payoutAddress,
    payoutError: run.payoutError,
    submission: submission
      ? { verdict: submission.verdict, notes: submission.notes, clipUrl: submission.clipUrl, createdAt: submission.createdAt }
      : null,
    payout: payout?.txHash
      ? {
          txHash: payout.txHash,
          url: celoscanTxUrl(payout.txHash as `0x${string}`),
          amount: payout.amount,
          tagged: payout.attributionVerified,
        }
      : null,
  };
}
export type MyRunView = NonNullable<ReturnType<typeof myRunView>>;
