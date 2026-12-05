/** Public system status. Never returns keys, secrets or server paths. */
import "server-only";

import type { AltanaProofPublic, AltanaSessionPublic, SystemStatus } from "@/lib/bench-model";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN_ID, CONTRACTS, TOKENS, X402_ASSETS } from "@/lib/celo-config";
import { isAddress } from "@/lib/format";
import { toReceiptLine } from "@/lib/server/bench";
import { clipStorageMode } from "@/lib/server/clip-storage";
import { readSybilLimit } from "@/lib/server/self-config";
import { publicX402Settings } from "@/lib/server/x402-env";
import { spentInPeriod } from "@/lib/server/spend";
import type { AltanaProof, AltanaSessionState, Database } from "@/lib/store";

const CONTRACT_LABELS: Record<string, string> = {
  [CONTRACTS.textileLimitOrderReactor.toLowerCase()]: "LimitOrderReactor",
  [CONTRACTS.textileVaultOrderExecutor.toLowerCase()]: "VaultOrderExecutor",
  [CONTRACTS.permit2.toLowerCase()]: "Permit2",
  [CONTRACTS.erc8004IdentityRegistry.toLowerCase()]: "ERC-8004 Registry",
  [CONTRACTS.erc8004ReputationRegistry.toLowerCase()]: "ERC-8004 Reputation",
  [CONTRACTS.selfAgentRegistry.toLowerCase()]: "Self Registry",
  [CONTRACTS.altanaKeyStore.toLowerCase()]: "Altana KeyStore",
  ...Object.fromEntries(Object.values(TOKENS).map((t) => [t.address.toLowerCase(), t.displaySymbol])),
};

export function labelFor(address: string | undefined): string {
  if (!address) return "ANY";
  return CONTRACT_LABELS[address.toLowerCase()] ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
}

const env = (key: string) => {
  const v = process.env[key]?.trim();
  return v ? v : null;
};
const envAddress = (key: string) => {
  const v = env(key);
  return v && isAddress(v) ? v : null;
};
const envUint = (key: string) => {
  const v = env(key);
  return v && /^\d+$/.test(v) ? v : null;
};

export function toProofPublic(p: AltanaProof): AltanaProofPublic {
  return {
    id: p.id,
    createdAt: p.createdAt,
    kind: p.kind,
    code: p.code,
    label: p.label,
    altanaCode: p.altanaCode,
    selector: p.selector,
    revertName: p.revertName,
    relayMessage: p.relayMessage,
    token: p.token,
    to: p.to,
    attemptedAmount: p.attemptedAmount,
    headroom: p.headroom,
    source: p.source,
  };
}

function latestProof(db: Database, s: AltanaSessionState, kinds: AltanaProof["kind"][]): AltanaProofPublic | null {
  const p = db.altanaProofs
    .filter((x) => x.sessionKeyId === s.keyId && kinds.includes(x.kind))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
  return p ? toProofPublic(p) : null;
}

function toAltanaPublic(s: AltanaSessionState, db: Database, nowMs: number): AltanaSessionPublic {
  const expired = s.status === "active" && s.expiry * 1000 <= nowMs;
  return {
    status: expired ? "expired" : s.status,
    walletAddress: s.walletAddress,
    keyId: s.keyId,
    expiry: s.expiry,
    allowlist: s.permissions.calls.map((c) => ({
      address: c.to ?? "",
      label: c.to ? labelFor(c.to) : `SIG ${c.signature ?? "*"}`,
    })),
    spendCaps: s.permissions.spend.map((p) => ({
      token: p.token ?? "",
      tokenLabel: labelFor(p.token),
      limit: p.limit,
      period: p.period,
    })),
    spentTodayUsdt: spentInPeriod(db, s.walletAddress, "USDT", s.permissions.spend[0]?.period ?? "day", nowMs).toString(),
    grantTxHash: s.grantTxHash ?? null,
    revokeTxHash: s.revokeTxHash ?? null,
    overCapProof: latestProof(db, s, ["over_cap", "allowlist"]),
    postRevokeProof: latestProof(db, s, ["post_revoke", "expired"]),
  };
}

function publicClipStorage(): SystemStatus["clipStorage"] {
  try {
    const m = clipStorageMode();
    return m === "blob-private" ? "private" : m === "blob" ? "unlisted" : "local";
  } catch {
    return "misconfigured";
  }
}

function x402Status(): SystemStatus["x402"] {
  const assets = X402_ASSETS.map((a) => a.displaySymbol);
  try {
    const p = publicX402Settings();
    return { configured: p.configured, orderPriceAtomic: p.prices.orderAtomic, unlockPriceAtomic: p.prices.unlockAtomic, assets };
  } catch {
    // Invalid price env: report as not configured (the paid routes answer 503 CONFIG_REQUIRED).
    return { configured: false, orderPriceAtomic: "0", unlockPriceAtomic: "0", assets };
  }
}

/** Unfunded cases (POST /api/cases) are accepted only in dev or with an explicit flag; paid orders use /api/x402/orders. */
export function unpaidCasesAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.POCKETLAB_ALLOW_UNPAID_CASES === "1";
}

export function buildSystemStatus(db: Database, nowMs: number): SystemStatus {
  const agentWallet = envAddress("AGENT_WALLET_ADDRESS");
  const session = [...db.altanaSessions].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1);
  const sybil = readSybilLimit();
  const settled = [...db.receipts].filter((r) => r.txHash).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const swap = settled.filter((r) => r.kind === "textile_swap").at(-1);
  const payout = settled
    .filter((r) => r.kind === "payout_transfer" && r.to && r.to.toLowerCase() !== agentWallet?.toLowerCase())
    .at(-1);

  return {
    chainId: CELO_CHAIN_ID,
    attributionTag: CELO_ATTRIBUTION_TAG,
    agentWallet,
    payTo: envAddress("PAYTO_ADDRESS") ?? agentWallet,
    erc8004AgentId: envUint("ERC8004_AGENT_ID"),
    selfAgentId: envUint("SELF_AGENT_ID"),
    // An invalid env value is reported as 0 so the UI shows the gate as misconfigured (the gate itself refuses to run).
    sybilLimit: sybil.ok ? sybil.value : 0,
    // The gate always verifies against the mainnet registry.
    selfNetwork: "mainnet",
    orderMode: unpaidCasesAllowed() ? "unpaid-dev" : "x402-required",
    clipStorage: publicClipStorage(),
    x402: x402Status(),
    altana: session ? toAltanaPublic(session, db, nowMs) : null,
    counts: {
      cases: db.cases.length,
      runs: db.runs.length,
      receipts: db.receipts.length,
      sybilChecks: db.sybilLog.length,
    },
    latestTextileSwap: swap ? toReceiptLine(swap) : null,
    latestExternalPayout: payout ? toReceiptLine(payout) : null,
    generatedAt: new Date(nowMs).toISOString(),
  };
}
