/**
 * Tester payouts from the PocketLab agent wallet, through the Altana session key.
 *
 * - Every payout is one ERC-20 transfer sent with `execute()`, so it carries
 *   `altana,celo_66e4368ef8c6` and stays inside the session's on-chain caps.
 * - The run moves accepted -> paying -> paid inside store transactions, so a
 *   run is never paid twice. A failed attempt returns it to accepted with the error.
 *
 * Session material comes from env (ALTANA_SESSION_PRIVATE_KEY + ALTANA_SESSION_JSON)
 * or, locally, from ALTANA_SECRETS_DIR/{session.key,session.json}.
 */
import "server-only";

import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CELO,
  NATIVE_TOKEN,
  createClient,
  deserializeSession,
  signerFromPrivateKey,
  type Session,
} from "@altananetwork/sdk";
import { verifyIntents } from "@celo/attribution-tags";
import { createPublicClient, encodeFunctionData, erc20Abi, getAddress, http, type Hex } from "viem";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN, CELO_DEFAULT_RPC_URL, TOKENS, assertAttributionTag } from "@/lib/celo-config";
import { getStore, newId, nowIso } from "@/lib/store";

function loadSession(): Session {
  const dir = process.env.ALTANA_SECRETS_DIR ?? "/projects/sandbox/.secrets/altana";
  const key = (process.env.ALTANA_SESSION_PRIVATE_KEY?.trim() ||
    readFileSync(path.join(dir, "session.key"), "utf8").trim()) as Hex;
  const stored = JSON.parse(process.env.ALTANA_SESSION_JSON?.trim() || readFileSync(path.join(dir, "session.json"), "utf8"));
  const session = deserializeSession(stored, signerFromPrivateKey(key));
  if (session.expiry * 1000 <= Date.now()) throw new Error("Altana session has expired");
  return session;
}

const g = globalThis as unknown as { __altanaClient?: ReturnType<typeof createClient> };
const altana = () =>
  (g.__altanaClient ??= createClient({
    chains: [CELO],
    appCode: assertAttributionTag(CELO_ATTRIBUTION_TAG),
    agentIdentity: false,
  }));

export type PayoutResult =
  | { ok: true; txHash: Hex; receiptId: string; tagged: boolean }
  | { ok: false; error: string };

/** Pay one accepted run its case reward in USD₮. Idempotent per run. */
export async function payRun(runId: string): Promise<PayoutResult> {
  const store = getStore();

  // 1. Reserve the run: accepted -> paying (only one caller wins).
  const reserved = await store.update((db) => {
    const run = db.runs.find((r) => r.id === runId);
    if (!run) return { error: "Run not found" } as const;
    if (run.status === "paid") return { error: "Already paid" } as const;
    if (run.status !== "accepted") return { error: `Run is ${run.status}` } as const;
    const qaCase = db.cases.find((c) => c.id === run.caseId);
    if (!qaCase) return { error: "Case not found" } as const;
    if (run.payoutToken !== "USDT") return { error: "Only USD₮ payouts are live" } as const;
    run.status = "paying";
    run.payoutError = undefined;
    run.updatedAt = nowIso();
    return { to: getAddress(run.payoutAddress), amount: BigInt(qaCase.rewardUsdt), caseId: qaCase.id } as const;
  });
  if ("error" in reserved) return { ok: false, error: reserved.error ?? "Cannot pay" };

  const release = (error: string) =>
    store.update((db) => {
      const run = db.runs.find((r) => r.id === runId);
      if (run && run.status === "paying") {
        run.status = "accepted";
        run.payoutError = error;
        run.updatedAt = nowIso();
      }
    });

  // 2. Send the transfer through the session (tagged, capped on-chain).
  let txHash: Hex;
  let session: Session;
  try {
    session = loadSession();
    const res = await altana().execute({
      session,
      calls: [
        {
          to: TOKENS.USDT.address,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [reserved.to, reserved.amount] }),
        },
      ],
      feeToken: NATIVE_TOKEN,
    });
    if (res.status !== "CONFIRMED" || !res.transactionHash) {
      // PENDING could still land: keep "paying" so it is not re-sent blindly.
      if (res.status === "PENDING") return { ok: false, error: `Payout pending (callsId ${res.callsId}); check before retrying` };
      await release(`Payout ${res.status}`);
      return { ok: false, error: `Payout ${res.status}` };
    }
    txHash = res.transactionHash;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await release(msg.slice(0, 300));
    return { ok: false, error: msg };
  }

  // 3. Check the tag, then record the receipt and mark the run paid.
  let codes: string[] = [];
  try {
    const pub = createPublicClient({ chain: CELO_CHAIN, transport: http(process.env.CELO_RPC_URL || CELO_DEFAULT_RPC_URL) });
    await pub.waitForTransactionReceipt({ hash: txHash, timeout: 30_000 });
    const intents = await verifyIntents({ client: pub, hash: txHash });
    codes = intents?.find((i) => i.sender.toLowerCase() === session.walletAddress.toLowerCase())?.attribution?.codes ?? [];
  } catch {
    // The transfer is confirmed by the relay; a failed read only leaves the tag unchecked.
  }
  const tagged = codes.includes(CELO_ATTRIBUTION_TAG);

  const receiptId = newId("rcpt");
  await store.update((db) => {
    db.receipts.push({
      id: receiptId,
      createdAt: nowIso(),
      kind: "payout_transfer",
      chainId: 42220,
      txHash,
      from: session.walletAddress,
      to: reserved.to,
      token: "USDT",
      amount: reserved.amount.toString(),
      attributionCodes: codes,
      attributionVerified: codes.length ? tagged : null,
      caseId: reserved.caseId,
      runId,
    });
    const run = db.runs.find((r) => r.id === runId);
    if (run) {
      run.status = "paid";
      run.payoutReceiptId = receiptId;
      run.updatedAt = nowIso();
    }
    const qaCase = db.cases.find((c) => c.id === reserved.caseId);
    if (qaCase) {
      qaCase.status = "paid";
      qaCase.updatedAt = nowIso();
    }
  });
  return { ok: true, txHash, receiptId, tagged };
}
