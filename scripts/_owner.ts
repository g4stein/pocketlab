/**
 * Shared helpers for the local OWNER scripts (altana-*, textile-payout).
 * Import after ./_env so .env.local is loaded.
 *
 * State written by these scripts goes to the local store (getStore(): .data/ by
 * default, or the private Blob store when POCKETLAB_STATE_BLOB_TOKEN is set
 * locally). `--sync` also pushes it to the live deployment through
 * POST /api/admin/sync, which re-checks every hash on Celo before saving.
 */
import { envOrNull } from "./_env";

import { defaultAltanaDeps, type AltanaRuntimeDeps } from "@/lib/altana";
import { celoscanTxUrl } from "@/lib/celo-config";
import { getStore, type AltanaProof, type AltanaSessionState, type ReceiptEvent } from "@/lib/store";
import type { Hex } from "viem";

export function localDeps(overrides: Partial<AltanaRuntimeDeps> = {}): AltanaRuntimeDeps {
  return defaultAltanaDeps(process.env, { source: "local-script", ...overrides });
}

/**
 * Owner scripts that record mainnet state must not write to the in-memory store:
 * it vanishes when the script exits. A leftover POCKETLAB_STORE_DRIVER=memory in
 * the shell (from running the tests) is the usual cause.
 */
export function requireDurableStore() {
  const where = getStore().description;
  if (where === "memory") {
    throw new Error(
      "The store is in-memory (POCKETLAB_STORE_DRIVER=memory is set in this shell), so nothing would be saved. " +
        "PowerShell: Remove-Item Env:POCKETLAB_STORE_DRIVER   (or open a new window), then retry.",
    );
  }
  return where;
}

export function liveBase(): string {
  const base = envOrNull("POCKETLAB_URL") ?? envOrNull("POCKETLAB_PUBLIC_URL");
  if (!base) throw new Error("--sync needs POCKETLAB_URL (the live deployment) in .env.local");
  return base.replace(/\/+$/, "");
}

async function adminPost(path: string, body: unknown): Promise<unknown> {
  const token = envOrNull("POCKETLAB_ADMIN_TOKEN");
  if (!token) throw new Error("--sync needs POCKETLAB_ADMIN_TOKEN in .env.local");
  const res = await fetch(`${liveBase()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

export async function syncToLive(payload: { altanaSession?: AltanaSessionState; receipts?: ReceiptEvent[]; altanaProofs?: AltanaProof[] }) {
  const out = await adminPost("/api/admin/sync", { receipts: payload.receipts ?? [], altanaProofs: payload.altanaProofs ?? [], ...(payload.altanaSession ? { altanaSession: payload.altanaSession } : {}) });
  console.log(`Synced     ${liveBase()} → ${JSON.stringify(out)}`);
}

export async function syncRevokeToLive(revokeTxHash: Hex) {
  const out = await adminPost("/api/altana/revoke", { revokeTxHash });
  console.log(`Synced     ${liveBase()}/api/altana/revoke → ${JSON.stringify(out)}`);
}

export const txLine = (label: string, hash: string) => `${label.padEnd(10)} ${hash}\n           ${celoscanTxUrl(hash as Hex)}`;

export function printProof(p: AltanaProof) {
  console.log(`Proof      ${p.code} · ${p.label}`);
  console.log(`           altana=${p.altanaCode} selector=${p.selector ?? "—"} revert=${p.revertName ?? "—"}`);
  console.log(`           attempted ${p.attemptedAmount} ${p.token} (atomic) · headroom ${p.headroom ?? "—"} · ${p.createdAt}`);
  if (p.relayMessage) console.log(`           relay: ${p.relayMessage.slice(0, 300)}`);
}
