/**
 * Tester payout rules shared by the tester page and the submission route.
 * Client-safe and pure.
 */

/** Textile FX converts at least 1 USD₮ per swap (USD₮ has 6 decimals). Below that, only USD₮ can be paid. */
export const LOCAL_PAYOUT_MIN_USDT_ATOMIC = BigInt(1_000_000);

/** True when a job's reward is large enough to be paid out in a local currency through Textile FX. */
export function localPayoutAllowed(rewardUsdtAtomic: string): boolean {
  try {
    return BigInt(rewardUsdtAtomic) >= LOCAL_PAYOUT_MIN_USDT_ATOMIC;
  } catch {
    return false;
  }
}

export const LOCAL_PAYOUT_TOO_SMALL =
  "Local-currency payouts start at 1 USD₮ (the Textile FX minimum per conversion). This job pays less, so it is paid in USD₮. Pick US dollar (USD₮) and submit again.";

/** A plain sentence for a job that no longer takes recordings (status from the store). */
export function closedJobMessage(status: string): string {
  if (status === "submitted") return "This job already has a recording and is waiting for the buyer to review it, so it takes no more recordings. Pick another open job.";
  if (status === "accepted" || status === "paid") return "This job is finished: the buyer accepted a recording. Pick another open job.";
  if (status === "cancelled") return "This job was cancelled. Pick another open job.";
  return "This job is not open for recordings. Pick another open job.";
}
