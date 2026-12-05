/**
 * Accept → automatic tester payout through the Altana session key, in USD₮ and
 * through a Textile FX corridor, against injected fakes (no relay, no RPC, no
 * Textile). Covers the buyer checks, idempotency, refusals and partial resume.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AltanaError } from "@altananetwork/sdk";
import type { Hex } from "viem";

import { AltanaConfigError, type AltanaRuntimeDeps, type SessionExecutor } from "@/lib/altana";
import { buildSessionPolicy, type LocalPayoutToken } from "@/lib/altana-policy";
import { CONTRACTS, TOKENS } from "@/lib/celo-config";
import { acceptSubmission, executePayout, type PayoutDeps } from "@/lib/server/auto-payout";
import { MemoryAdapter, Store, type AltanaSessionState, type Database } from "@/lib/store";
import type { TextileDeps } from "@/lib/textile-fx";

import { hash, tagOk, TESTER, transferLog, WALLET } from "./helpers/chain-fakes";
import { BUYER, NOW, REWARD, seedSubmittedCase, STRANGER, unlockReceipt } from "./helpers/flow-fixtures";

const NOW_SEC = Math.floor(NOW / 1000);
const CAP = BigInt(5_000_000);
const LOCAL: Record<LocalPayoutToken, bigint> = {
  cNGN: BigInt(9_000) * BigInt(1e6),
  wARS: BigInt(9_000) * BigInt(10) ** BigInt(18),
  wBRL: BigInt(35) * BigInt(10) ** BigInt(18),
  wMXN: BigInt(120) * BigInt(10) ** BigInt(18),
  wCOP: BigInt(25_000) * BigInt(10) ** BigInt(18),
  IDRX: BigInt(115_000) * BigInt(100),
};
const WBRL_OUT = BigInt("13971265804477733059");

function sessionState(): AltanaSessionState {
  const p = buildSessionPolicy({ usdtCapAtomic: CAP, period: "day", expiry: NOW_SEC + 72 * 3600, localCapsAtomic: LOCAL, nowSec: NOW_SEC });
  return {
    id: "altana_session_1",
    walletAddress: WALLET,
    sessionPublicKey: `0x04${"ab".repeat(64)}`,
    keyId: hash(0xa1),
    keyHash: hash(0xa2),
    expiry: p.expiry,
    permissions: {
      calls: p.permissions.calls.map((c) => ({ ...("to" in c ? { to: c.to } : {}), ...("signature" in c ? { signature: c.signature } : {}) })),
      spend: p.permissions.spend.map((s) => ({ token: s.token, limit: s.limit.toString(), period: s.period })),
    },
    status: "active",
    grantTxHash: hash(0x01),
    createdAt: new Date(NOW - 3600_000).toISOString(),
    updatedAt: new Date(NOW - 3600_000).toISOString(),
  };
}

type Logs = ReturnType<typeof transferLog>[];

/**
 * Altana executor fake: each execute returns the next tx hash and records the
 * Transfer logs that tx would emit (from the calls it was given). `quoteFailAt`
 * refuses the n-th relay simulation with a spend-limit error.
 */
function fakeExec(opts: { quoteFailAt?: number } = {}) {
  const ex = { quotes: 0, executes: 0, hashes: [] as Hex[], logs: new Map<Hex, Logs>() };
  const logsFor = (calls: readonly { to: string }[]): Logs => {
    const lower = (a: string) => a.toLowerCase();
    if (calls.some((c) => lower(c.to) === lower(CONTRACTS.textileLimitOrderReactor))) {
      return [transferLog("USDT", WALLET, CONTRACTS.textileLimitOrderReactor, BigInt(REWARD)), transferLog("wBRL", CONTRACTS.textileLimitOrderReactor, WALLET, WBRL_OUT)];
    }
    const token = calls.at(-1)!.to;
    return lower(token) === lower(TOKENS.wBRL.address) ? [transferLog("wBRL", WALLET, TESTER, WBRL_OUT)] : [transferLog("USDT", WALLET, TESTER, BigInt(REWARD))];
  };
  const executor: SessionExecutor = {
    walletAddress: WALLET,
    keyId: hash(0xa1),
    async quote() {
      ex.quotes++;
      if (opts.quoteFailAt === ex.quotes) throw new AltanaError({ code: "spend_limit_exceeded", statement: "cap", action: "lower", relayMessage: "ExceededSpendLimit 0x9054c912" });
      return { legs: [], fee: BigInt(0), feeToken: TOKENS.USDT.address, value: BigInt(0), feeTokenDeficit: BigInt(0), nativeNeeded: BigInt(0), nativeNeededFromRelay: false, charges: [], needs: [] };
    },
    async execute(calls) {
      ex.executes++;
      const h = hash(0xe000 + ex.executes);
      ex.hashes.push(h);
      ex.logs.set(h, logsFor(calls));
      return { callsId: hash(0xc000 + ex.executes), transactionHash: h, status: "CONFIRMED" };
    },
  };
  return { ex, executor };
}

function firmQuote() {
  return {
    data: {
      rfqId: "rfq_1",
      claimToken: "rfqc_1",
      status: "quoted",
      quote: {
        sellAmount: REWARD,
        buyAmount: WBRL_OUT.toString(),
        feeAmount: "499",
        takerPays: REWARD,
        rateRay: "178902938000000000005419780",
        expiresAt: new Date(NOW + 50_000).toISOString(),
        orderDeadline: new Date(NOW + 55_000).toISOString(),
        reactor: CONTRACTS.textileLimitOrderReactor,
        spender: CONTRACTS.textileLimitOrderReactor,
        taker: WALLET,
      },
      transactions: {
        approval: { to: TOKENS.USDT.address, data: "0x095ea7b3", value: "0", chainId: 42220 },
        swap: { to: CONTRACTS.textileLimitOrderReactor, data: "0x0d335884aabbcc", value: "0", chainId: 42220 },
      },
    },
  };
}

interface Harness {
  store: Store;
  ex: ReturnType<typeof fakeExec>["ex"];
  deps: () => PayoutDeps;
  textileCalls: string[];
  proofReads: bigint[];
}

async function harness(
  opts: { payoutToken?: "USDT" | "wBRL"; quoteFailAt?: number; unlocked?: boolean; seed?: (db: Database) => void; proof?: "fresh" | "stale" | "rpc_down" } = {},
): Promise<Harness> {
  const proofReads: bigint[] = [];
  const store = new Store(new MemoryAdapter());
  await store.update((db) => {
    db.altanaSessions.push(sessionState());
    seedSubmittedCase(db, { payoutToken: opts.payoutToken ?? "USDT" });
    if (opts.unlocked !== false) db.receipts.push(unlockReceipt("case_1"));
    opts.seed?.(db);
  });
  const { ex, executor } = fakeExec({ quoteFailAt: opts.quoteFailAt });
  const textileCalls: string[] = [];

  const altana: AltanaRuntimeDeps = {
    store,
    executorFor: () => executor,
    waitForReceipt: async (h) => ({ status: "success", logs: ex.logs.get(h) ?? [] }),
    verifyTag: async (h) => tagOk(h),
    hasKey: async () => true,
    wallet: WALLET,
    nowMs: () => NOW,
    source: "server",
  };
  const textile: TextileDeps = {
    apiUrl: "https://textile.test/v2",
    apiKey: "tx_live_test",
    nowMs: () => NOW,
    fetch: async (url) => {
      textileCalls.push(url);
      const body = url.endsWith("/rfq/request") ? firmQuote() : { data: { ok: true } };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return {
    store,
    ex,
    textileCalls,
    proofReads,
    deps: () => ({
      altana,
      textile,
      readAllowance: async () => BigInt(0),
      readHumanProof: async (agentId) => {
        proofReads.push(agentId);
        if (opts.proof === "rpc_down") throw new Error("fetch failed");
        return { hasHumanProof: true, isProofFresh: opts.proof !== "stale" };
      },
    }),
  };
}

const accept = (store: Store, buyer: string = BUYER, submissionId = "sub_case_1") => store.update((db) => acceptSubmission(db, { orderId: "case_1", submissionId, buyer, nowMs: NOW }));

describe("accept → payout: buyer checks", () => {
  it("only the ordering buyer can accept", async () => {
    const h = await harness();
    const r = await accept(h.store, STRANGER);
    assert.ok(!r.ok && r.error.status === 403);
  });

  it("the buyer must unlock (review) the recording first", async () => {
    const h = await harness({ unlocked: false });
    const r = await accept(h.store);
    assert.ok(!r.ok && r.error.status === 409 && /Unlock/.test(r.error.message));
  });

  it("an accept must name the latest submission", async () => {
    const h = await harness();
    const r = await accept(h.store, BUYER, "sub_old");
    assert.ok(!r.ok && r.error.status === 409);
  });

  it("unfunded cases never pay out", async () => {
    const h = await harness({ seed: (db) => { db.cases[0].fundingReceiptId = undefined; } });
    const r = await accept(h.store);
    assert.ok(!r.ok && /funded/.test(r.error.message));
  });
});

describe("accept → payout: USD₮", () => {
  it("pays the signed payout address through the session key, then is idempotent", async () => {
    const h = await harness();
    const claim = await accept(h.store);
    assert.ok(claim.ok && claim.execute);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "paid");
    assert.equal(p.recipient, TESTER);
    assert.equal(p.payoutTxHash, h.ex.hashes[0]);
    assert.equal(h.ex.quotes, 1, "relay simulation ran before execute");

    const db = await h.store.read();
    assert.equal(db.cases[0].status, "paid");
    assert.equal(db.runs[0].status, "paid");
    const rec = db.receipts.find((r) => r.kind === "payout_transfer");
    assert.equal(rec?.to, TESTER);
    assert.equal(rec?.amount, REWARD);
    assert.equal(rec?.runId, "run_case_1");
    assert.equal(rec?.attributionVerified, true);

    const again = await accept(h.store);
    assert.ok(again.ok && !again.execute && again.payout.status === "paid");
    assert.equal(h.ex.executes, 1, "no second transfer");
  });

  it("a concurrent second accept while the first runs is refused", async () => {
    const h = await harness();
    const first = await accept(h.store);
    assert.ok(first.ok && first.execute);
    const second = await accept(h.store);
    assert.ok(!second.ok && second.error.status === 409);
  });

  it("an over-cap refusal is stored as failed (nothing broadcast) and can be retried", async () => {
    const h = await harness({ quoteFailAt: 1 });
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "failed");
    assert.equal(p.error?.code, "OVER_CAP_REVERT");
    assert.equal(h.ex.executes, 0);
    assert.equal((await h.store.read()).altanaProofs[0]?.code, "OVER_CAP_REVERT", "the refusal is kept as evidence");

    const retry = await accept(h.store);
    assert.ok(retry.ok && retry.execute && retry.payout.attempts === 2);
    const paid = await executePayout(h.store, retry.payout.id, h.deps, () => NOW);
    assert.equal(paid.status, "paid");
  });

  it("missing server config becomes a failed payout, not a crash", async () => {
    const h = await harness();
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    const p = await executePayout(h.store, claim.payout.id, () => {
      throw new AltanaConfigError("ALTANA_SESSION_PRIVATE_KEY is not set", ["ALTANA_SESSION_PRIVATE_KEY"]);
    }, () => NOW);
    assert.equal(p.status, "failed");
    assert.equal(p.error?.code, "CONFIG_REQUIRED");
  });
});

describe("accept → payout: Textile FX corridor (USD₮ → wBRL)", () => {
  it("swaps on Textile and transfers the exact amount received, both through the session key", async () => {
    const h = await harness({ payoutToken: "wBRL" });
    const claim = await accept(h.store);
    assert.ok(claim.ok && claim.execute);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "paid", JSON.stringify(p.error));
    assert.equal(p.swapTxHash, h.ex.hashes[0]);
    assert.equal(p.payoutTxHash, h.ex.hashes[1]);
    assert.equal(p.receivedAtomic, WBRL_OUT.toString());
    assert.ok(p.ripioUrl?.startsWith("https://ramp.ripio.com/"));
    assert.ok(h.textileCalls.some((u) => u.endsWith("/rfq/request")), "firm RFQ requested");

    const db = await h.store.read();
    const swap = db.receipts.find((r) => r.kind === "textile_swap");
    const transfer = db.receipts.find((r) => r.kind === "payout_transfer");
    assert.equal(swap?.runId, "run_case_1");
    assert.equal(swap?.meta?.recipient, TESTER);
    assert.equal(transfer?.token, "wBRL");
    assert.equal(transfer?.to, TESTER);
    assert.equal(transfer?.amount, WBRL_OUT.toString());
  });

  it("a refused transfer after the swap is partial; the retry sends only the transfer", async () => {
    // quote #1 = swap (ok), quote #2 = transfer (refused, nothing broadcast)
    const h = await harness({ payoutToken: "wBRL", quoteFailAt: 2 });
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "partial");
    assert.equal(p.swapTxHash, h.ex.hashes[0]);
    assert.equal(h.ex.executes, 1);
    const rfqs = h.textileCalls.filter((u) => u.endsWith("/rfq/request")).length;

    const retry = await accept(h.store);
    assert.ok(retry.ok && retry.execute);
    const paid = await executePayout(h.store, retry.payout.id, h.deps, () => NOW);
    assert.equal(paid.status, "paid", JSON.stringify(paid.error));
    assert.equal(h.ex.executes, 2, "one swap, one transfer in total");
    assert.equal(h.textileCalls.filter((u) => u.endsWith("/rfq/request")).length, rfqs, "no second firm quote");
    assert.equal((await h.store.read()).receipts.filter((r) => r.kind === "textile_swap").length, 1);
  });
});

describe("one funded order pays once", () => {
  /** A second recording on the same order (e.g. a race between two testers). */
  const secondSubmission = (db: Database) => {
    db.runs.push({ ...db.runs[0], id: "run_b", createdAt: new Date(NOW - 5_000).toISOString(), selfAgentId: "202", humanNullifier: "999", testerAgentAddress: STRANGER, payoutAddress: STRANGER });
    db.submissions.push({ ...db.submissions[0], id: "sub_b", runId: "run_b", createdAt: new Date(NOW - 4_000).toISOString() });
  };

  it("after a paid payout, a later recording on the same order is refused, nothing is sent", async () => {
    const h = await harness();
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    await h.store.update(secondSubmission);
    const again = await accept(h.store, BUYER, "sub_b");
    assert.ok(!again.ok && again.error.status === 409 && /already accepted submission sub_case_1/.test(again.error.message));
    assert.equal(h.ex.executes, 1);
    assert.equal((await h.store.read()).payouts.length, 1);
  });

  it("a payout that failed before broadcasting stays locked to its submission", async () => {
    const h = await harness({ proof: "stale" });
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    assert.equal((await executePayout(h.store, claim.payout.id, h.deps, () => NOW)).status, "failed");
    await h.store.update(secondSubmission);
    const other = await accept(h.store, BUYER, "sub_b");
    assert.ok(!other.ok && other.error.status === 409, "a failed payout does not free the order for another recording");
  });

  it("retry after a lost response: a timed-out run is never paid twice", async () => {
    const h = await harness();
    const claim = await accept(h.store);
    assert.ok(claim.ok && claim.execute);
    // The function died after claiming (response lost). Retrying inside the lease is refused…
    const during = await h.store.update((db) => acceptSubmission(db, { orderId: "case_1", submissionId: "sub_case_1", buyer: BUYER, nowMs: NOW + 1_000 }));
    assert.ok(!during.ok && during.error.status === 409);
    // …and after it, the payout goes to needs_review: a person checks Celoscan, nothing is resent.
    const after = await h.store.update((db) => acceptSubmission(db, { orderId: "case_1", submissionId: "sub_case_1", buyer: BUYER, nowMs: NOW + 6 * 60_000 }));
    assert.ok(after.ok && !after.execute && after.payout.status === "needs_review");
    assert.equal(h.ex.executes, 0);
  });
});

describe("Self proof is re-checked right before paying", () => {
  it("pays when the tester's proof is still fresh, after reading the registry", async () => {
    const h = await harness();
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "paid");
    assert.deepEqual(h.proofReads, [BigInt(101)]);
  });

  it("a stale proof fails the payout before anything is simulated or sent; it is retryable", async () => {
    const h = await harness({ proof: "stale" });
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "failed");
    assert.equal(p.error?.code, "SELF_PROOF_STALE");
    assert.equal(h.ex.quotes + h.ex.executes, 0);
    const retry = await accept(h.store);
    assert.ok(retry.ok && retry.execute, "the buyer can accept again once the tester refreshes the proof");
  });

  it("a registry read failure sends nothing", async () => {
    const h = await harness({ proof: "rpc_down" });
    const claim = await accept(h.store);
    assert.ok(claim.ok);
    const p = await executePayout(h.store, claim.payout.id, h.deps, () => NOW);
    assert.equal(p.status, "failed");
    assert.equal(p.error?.code, "RPC_ERROR");
    assert.equal(h.ex.executes, 0);
  });
});
