/** Shared by the server check, the CLI and the browser: the exact text a buyer signs (EIP-191). */
export const BUYER_HEADERS = {
  address: "x-pocketlab-buyer",
  timestamp: "x-pocketlab-timestamp",
  signature: "x-pocketlab-signature",
} as const;

export type BuyerAction = "unlock" | "accept";

export function buyerAuthMessage(args: { action: BuyerAction; orderId: string; timestampMs: number; submissionId?: string }): string {
  return [`PocketLab ${args.action}`, `order: ${args.orderId}`, ...(args.submissionId ? [`submission: ${args.submissionId}`] : []), `timestamp: ${args.timestampMs}`].join("\n");
}
