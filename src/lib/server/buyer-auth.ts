/**
 * Buyer authentication for the non-paid buyer actions (re-reading an unlocked
 * report, accepting a submission). The buyer signs a short EIP-191 message
 * with the wallet that paid for the order:
 *
 *   PocketLab <action>
 *   order: <orderId>
 *   [submission: <submissionId>]
 *   timestamp: <unix ms>
 *
 * Headers: x-pocketlab-buyer, x-pocketlab-timestamp, x-pocketlab-signature.
 * EOA signatures are checked locally; smart-account signatures (ERC-1271 /
 * ERC-6492) fall back to an on-chain check through the Celo public client.
 */
import "server-only";

import { isAddress, verifyMessage, type Address, type Hex } from "viem";

import { getCeloPublicClient } from "@/lib/attribution";

export const BUYER_HEADERS = {
  address: "x-pocketlab-buyer",
  timestamp: "x-pocketlab-timestamp",
  signature: "x-pocketlab-signature",
} as const;

/** How far the signed timestamp may be from the server clock. */
export const BUYER_AUTH_WINDOW_MS = 5 * 60_000;

export type BuyerAction = "unlock" | "accept";

export function buyerAuthMessage(args: { action: BuyerAction; orderId: string; timestampMs: number; submissionId?: string }): string {
  return [`PocketLab ${args.action}`, `order: ${args.orderId}`, ...(args.submissionId ? [`submission: ${args.submissionId}`] : []), `timestamp: ${args.timestampMs}`].join("\n");
}

export interface BuyerAuthDeps {
  nowMs(): number;
  /** ERC-1271 / ERC-6492 check for contract wallets. */
  verifyContractSignature(address: Address, message: string, signature: Hex): Promise<boolean>;
}

export function defaultBuyerAuthDeps(): BuyerAuthDeps {
  return {
    nowMs: () => Date.now(),
    verifyContractSignature: async (address, message, signature) => {
      try {
        return await getCeloPublicClient().verifyMessage({ address, message, signature });
      } catch {
        return false;
      }
    },
  };
}

export type BuyerAuthResult = { ok: true; address: Address } | { ok: false; absent: boolean; message: string };

/** Reads and verifies the buyer signature headers. `absent` is true when no headers were sent at all. */
export async function verifyBuyerRequest(
  headers: Headers,
  args: { action: BuyerAction; orderId: string; submissionId?: string },
  deps: BuyerAuthDeps = defaultBuyerAuthDeps(),
): Promise<BuyerAuthResult> {
  const address = headers.get(BUYER_HEADERS.address)?.trim();
  const ts = headers.get(BUYER_HEADERS.timestamp)?.trim();
  const signature = headers.get(BUYER_HEADERS.signature)?.trim();
  if (!address && !ts && !signature) return { ok: false, absent: true, message: "No buyer signature was sent." };
  if (!address || !isAddress(address)) return { ok: false, absent: false, message: `${BUYER_HEADERS.address} must be the buyer wallet address.` };
  if (!ts || !/^\d{13}$/.test(ts)) return { ok: false, absent: false, message: `${BUYER_HEADERS.timestamp} must be unix milliseconds.` };
  if (!signature || !/^0x[0-9a-fA-F]+$/.test(signature)) return { ok: false, absent: false, message: `${BUYER_HEADERS.signature} must be a 0x-prefixed signature.` };
  const timestampMs = Number(ts);
  if (Math.abs(deps.nowMs() - timestampMs) > BUYER_AUTH_WINDOW_MS) return { ok: false, absent: false, message: "The buyer signature timestamp is outside the 5-minute window." };

  const message = buyerAuthMessage({ ...args, timestampMs });
  let valid = false;
  try {
    valid = await verifyMessage({ address, message, signature: signature as Hex });
  } catch {
    valid = false;
  }
  if (!valid) valid = await deps.verifyContractSignature(address, message, signature as Hex);
  return valid ? { ok: true, address } : { ok: false, absent: false, message: "The buyer signature does not match the address." };
}
