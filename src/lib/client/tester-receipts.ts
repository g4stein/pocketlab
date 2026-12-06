"use client";

/**
 * The tester's own submission receipts, kept in this browser. A submitted job
 * leaves the open list, so without this a reload would show no trace of the
 * submission. Holds nothing secret: ids, verdict line, payout line.
 */
export interface TesterReceipt {
  jobId: string;
  title: string;
  submissionId: string;
  verdictLine: string;
  payoutLine: string;
  agentId: string | null;
  at: string;
}

const KEY = "pocketlab.tester-receipts";
const MAX = 20;

export function loadReceipts(): TesterReceipt[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? (v as TesterReceipt[]).slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function saveReceipt(r: TesterReceipt): void {
  try {
    const rest = loadReceipts().filter((x) => x.submissionId !== r.submissionId);
    localStorage.setItem(KEY, JSON.stringify([r, ...rest].slice(0, MAX)));
    window.dispatchEvent(new Event("pocketlab:receipts"));
  } catch {
    // storage full or blocked: the on-screen receipt still shows
  }
}

export const receiptForJob = (jobId: string) => loadReceipts().find((r) => r.jobId === jobId) ?? null;
