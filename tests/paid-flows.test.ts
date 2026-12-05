/**
 * Private unlocks, the double-unlock guard, pre-settlement retest reservations
 * and the recovery record for settled-but-unrecorded payments. Pure store
 * logic plus real secp256k1 buyer signatures; no network.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

import { isCaseUnlockedFor, listBenchCases } from "@/lib/server/bench";
import { BUYER_HEADERS, buyerAuthMessage, verifyBuyerRequest, type BuyerAuthDeps } from "@/lib/server/buyer-auth";
import { applyPaidOrder, applyPaidUnlock, buildReport, precheckOrder, reserveOrder, reserveUnlock } from "@/lib/server/paid-flows";
import { intentsNeedingAttention, reconcileIntent, releaseIntent } from "@/lib/server/reconcile";
import { emptyDatabase, MemoryAdapter, PAYMENT_INTENT_TTL_MS, Store, StoreConflictError, type Database, type VersionedStoreAdapter } from "@/lib/store";

import { hash, transferLog, WALLET } from "./helpers/chain-fakes";
import { BUYER, NOW, payerCtx, REWARD, seedSubmittedCase, settlement, STRANGER, unlockReceipt } from "./helpers/flow-fixtures";

const ORIGIN = "https://pocketlab.test";

async function seeded(fn?: (db: Database) => void) {
  const store = new Store(new MemoryAdapter());
  await store.update((db) => {
    seedSubmittedCase(db);
    fn?.(db);
  });
  return store;
}

/** Shared versioned document, like the private Blob store seen by two serverless instances. */
class SharedVersionedDoc implements VersionedStoreAdapter {
  readonly description = "shared-versioned";
  private doc = emptyDatabase();
  private version = 0;
  async loadVersioned() {
    await new Promise((r) => setTimeout(r, 5)); // both instances read before either writes
    return { db: structuredClone(this.doc), version: String(this.version) };
  }
  async saveIfVersion(db: Database, version: string | null) {
    if (version !== String(this.version)) throw new StoreConflictError();
    this.doc = structuredClone(db);
    this.version++;
  }
  async load() {
    return (await this.loadVersioned()).db;
  }
  async save(db: Database) {
    this.doc = structuredClone(db);
    this.version++;
  }
}

describe("private unlocks", () => {
  it("the public bench never shows a funded clip or failure label, even after the buyer unlocked", async () => {
    const store = await seeded((db) => db.receipts.push(unlockReceipt("case_1")));
    const db = await store.read();
    const [bench] = listBenchCases(db);
    assert.equal(bench.before?.locked, true);
    assert.equal(bench.before?.clipUrl, null);
    assert.notEqual(bench.before?.failure?.label, "CTA hidden by keyboard");
    assert.ok(!JSON.stringify(bench).includes("clip-secret"), "no clip URL anywhere in the public view");
  });

  it("an unlock belongs to the paying buyer only", async () => {
    const store = await seeded((db) => db.receipts.push(unlockReceipt("case_1")));
    const db = await store.read();
    const c = db.cases[0];
    assert.equal(isCaseUnlockedFor(db, c, BUYER), true);
    assert.equal(isCaseUnlockedFor(db, c, STRANGER), false);
    assert.equal(isCaseUnlockedFor(db, c, null), false);
  });

  it("a payer who did not order the test is refused before settlement", async () => {
    const store = await seeded();
    const r = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(STRANGER)));
    assert.equal(r.ok, false);
    assert.ok(!r.ok && !r.alreadyUnlocked && r.error.status === 403);
    assert.equal((await store.read()).paymentIntents.length, 0, "nothing reserved");
  });

  it("the buyer who already unlocked gets the report free (no reservation, no charge)", async () => {
    const store = await seeded((db) => db.receipts.push(unlockReceipt("case_1")));
    const r = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER)));
    assert.deepEqual(r, { ok: false, alreadyUnlocked: true });
    const report = buildReport(await store.read(), "case_1", ORIGIN);
    assert.equal(report?.recording.clipUrl?.includes("clip-secret"), true);
    assert.equal(report?.submissionId, "sub_case_1");
  });

  it("applyPaidUnlock binds the receipt to the payer and is idempotent per intent", async () => {
    const store = await seeded();
    const res = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER)));
    assert.ok(res.ok);
    const intentId = res.intent.id;
    const s = settlement({ amountAtomic: "250000" });
    await store.update((db) => applyPaidUnlock(db, intentId, "case_1", s));
    await store.update((db) => applyPaidUnlock(db, intentId, "case_1", s)); // a retried fulfil
    const db = await store.read();
    const unlocks = db.receipts.filter((x) => x.kind === "x402_unlock_received");
    assert.equal(unlocks.length, 1);
    assert.equal(unlocks[0].from, BUYER);
    assert.equal(db.paymentIntents[0].status, "settled");
    assert.equal(db.paymentIntents[0].txHash, s.txHash);
  });
});

describe("double-unlock guard", () => {
  it("two concurrent unlock payments in one instance: exactly one reserves, the other is refused unpaid", async () => {
    const store = await seeded();
    const [a, b] = await Promise.all([
      store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER))),
      store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER))),
    ]);
    const oks = [a, b].filter((x) => x.ok);
    const refused = [a, b].filter((x) => !x.ok);
    assert.equal(oks.length, 1);
    assert.equal(refused.length, 1);
    assert.ok(!refused[0].ok && !refused[0].alreadyUnlocked && refused[0].error.status === 409);
    assert.equal((await store.read()).paymentIntents.length, 1);
  });

  it("two serverless instances racing on the shared document: the ETag retry sees the first reservation", async () => {
    const shared = new SharedVersionedDoc();
    await new Store(shared).update((db) => {
      seedSubmittedCase(db);
    });
    const one = new Store(shared);
    const two = new Store(shared);
    const [a, b] = await Promise.all([
      one.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER))),
      two.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER))),
    ]);
    assert.equal([a, b].filter((x) => x.ok).length, 1);
    assert.equal((await one.read()).paymentIntents.length, 1);
  });

  it("an abandoned reservation (the function died mid-settlement) keeps blocking until the owner releases it", async () => {
    const store = await seeded();
    const first = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, NOW)));
    assert.ok(first.ok);
    const inFlight = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, NOW + 1_000)));
    assert.ok(!inFlight.ok && !inFlight.alreadyUnlocked && /already in progress/.test(inFlight.error.message));

    const later = NOW + PAYMENT_INTENT_TTL_MS + 1;
    const stale = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, later)));
    assert.ok(!stale.ok && !stale.alreadyUnlocked && stale.error.status === 409);
    assert.match(!stale.ok && !stale.alreadyUnlocked ? stale.error.message : "", /not confirmed and may have settled/);
    assert.deepEqual(intentsNeedingAttention((await store.read()).paymentIntents, later).map((i) => i.id), [first.intent.id]);

    const released = await releaseIntent({ intentId: first.intent.id }, { store, nowMs: () => later });
    assert.ok(released.ok && released.intent.status === "released");
    const retry = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, later)));
    assert.equal(retry.ok, true);
  });

  it("a timed-out settlement blocks a second payment; the owner can release it only while it has no tx hash", async () => {
    const store = await seeded();
    const first = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, NOW)));
    assert.ok(first.ok);
    await store.update((db) => {
      Object.assign(db.paymentIntents[0], { status: "indeterminate" });
    });
    const blocked = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, NOW + 1_000)));
    assert.ok(!blocked.ok && !blocked.alreadyUnlocked && blocked.error.status === 409);

    // A fresh reservation is still in flight: not releasable.
    const fresh = await store.update((db) => {
      const r = reserveOrder(db, { type: "retest", originalId: "case_1" }, payerCtx(BUYER, NOW));
      assert.ok(r.ok);
      return r.intent.id;
    });
    const notYet = await releaseIntent({ intentId: fresh }, { store, nowMs: () => NOW + 1_000 });
    assert.ok(!notYet.ok && notYet.status === 409);

    // Settled but unrecorded (has a hash): reconcile it, never release it.
    await store.update((db) => {
      Object.assign(db.paymentIntents[0], { status: "settled_unrecorded", txHash: hash(0x5e7) });
    });
    const refused = await releaseIntent({ intentId: first.intent.id }, { store, nowMs: () => NOW + 1_000 });
    assert.ok(!refused.ok && refused.status === 409);
    const stillBlocked = await store.update((db) => reserveUnlock(db, "case_1", payerCtx(BUYER, NOW + 10 * PAYMENT_INTENT_TTL_MS)));
    assert.equal(stillBlocked.ok, false);
  });

  it("a duplicate settlement that slipped through is recorded as a refund owed, not a second unlock", async () => {
    const store = await seeded((db) => db.receipts.push(unlockReceipt("case_1")));
    const ctx = payerCtx(BUYER);
    const intentId = await store.update((db) => {
      db.paymentIntents.push({ id: "pi_dup", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), kind: "unlock", key: "case_1", payer: ctx.payer, payTo: ctx.payTo, asset: ctx.asset, amountAtomic: "250000", input: "{}", status: "reserved", expiresAt: new Date(NOW + 60_000).toISOString() });
      return "pi_dup";
    });
    const out = await store.update((db) => applyPaidUnlock(db, intentId, "case_1", settlement({ txHash: hash(0xd0d) })));
    assert.equal(out.duplicate, true);
    assert.equal((await store.read()).paymentIntents.find((i) => i.id === "pi_dup")?.status, "refund_owed");
  });
});

describe("buyer signatures", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const deps: BuyerAuthDeps = { nowMs: () => NOW, verifyContractSignature: async () => false };
  const headersFor = async (over: { address?: string; ts?: number; message?: string } = {}) => {
    const ts = over.ts ?? NOW;
    const signature = await account.signMessage({ message: over.message ?? buyerAuthMessage({ action: "accept", orderId: "case_1", submissionId: "sub_case_1", timestampMs: ts }) });
    return new Headers({ [BUYER_HEADERS.address]: over.address ?? account.address, [BUYER_HEADERS.timestamp]: String(ts), [BUYER_HEADERS.signature]: signature });
  };
  const args = { action: "accept" as const, orderId: "case_1", submissionId: "sub_case_1" };

  it("accepts the ordering wallet's EIP-191 signature", async () => {
    const r = await verifyBuyerRequest(await headersFor(), args, deps);
    assert.deepEqual(r, { ok: true, address: account.address });
  });

  it("refuses another address, a stale timestamp, and a signature over a different submission", async () => {
    assert.equal((await verifyBuyerRequest(await headersFor({ address: STRANGER }), args, deps)).ok, false);
    assert.equal((await verifyBuyerRequest(await headersFor({ ts: NOW - 6 * 60_000 }), args, deps)).ok, false);
    const other = buyerAuthMessage({ action: "accept", orderId: "case_1", submissionId: "sub_other", timestampMs: NOW });
    assert.equal((await verifyBuyerRequest(await headersFor({ message: other }), args, deps)).ok, false);
  });

  it("reports absent headers separately from bad ones", async () => {
    const r = await verifyBuyerRequest(new Headers(), args, deps);
    assert.ok(!r.ok && r.absent);
  });
});

describe("retest reservations (pre-settlement)", () => {
  const order = { type: "retest" as const, originalId: "case_1" };

  it("a second retest payment while the first is in flight is refused before settlement", async () => {
    const store = await seeded();
    const first = await store.update((db) => reserveOrder(db, order, payerCtx()));
    const second = await store.update((db) => reserveOrder(db, order, payerCtx()));
    assert.equal(first.ok, true);
    assert.ok(!second.ok && second.error.status === 409);
    assert.match(!second.ok ? second.error.message : "", /Nothing was charged/);
  });

  it("only the buyer who ordered the original test can order its retest (refused before settlement)", async () => {
    const store = await seeded();
    const stranger = await store.update((db) => reserveOrder(db, order, payerCtx(STRANGER)));
    assert.ok(!stranger.ok && stranger.error.status === 403);
    assert.match(!stranger.ok ? stranger.error.message : "", /Nothing was charged/);
    assert.equal((await store.read()).paymentIntents.length, 0, "nothing reserved");
    const buyer = await store.update((db) => reserveOrder(db, order, payerCtx(BUYER)));
    assert.equal(buyer.ok, true);
  });

  it("a stranger's retest settlement that slipped through is a refund owed, never a retest they own", async () => {
    const store = await seeded();
    const r = await store.update((db) => reserveOrder(db, order, payerCtx(BUYER)));
    assert.ok(r.ok);
    const out = await store.update((db) => applyPaidOrder(db, r.intent.id, order, settlement({ payer: STRANGER })));
    assert.equal(out.created, null);
    assert.ok(out.conflict);
    const db = await store.read();
    assert.equal(db.cases.filter((c) => c.retestOfCaseId === "case_1").length, 0);
    assert.equal(db.paymentIntents[0].status, "refund_owed");
  });

  it("once the first retest is open, the free precheck refuses before a 402 is even issued", async () => {
    const store = await seeded();
    const r = await store.update((db) => reserveOrder(db, order, payerCtx()));
    assert.ok(r.ok);
    await store.update((db) => applyPaidOrder(db, r.intent.id, order, settlement()));
    const db = await store.read();
    assert.equal(db.cases.filter((c) => c.retestOfCaseId === "case_1").length, 1);
    assert.equal(precheckOrder(db, order, NOW)?.status, 409);
  });

  it("applyPaidOrder is idempotent per intent (a retried fulfil creates one case)", async () => {
    const store = await seeded();
    const newOrder = { type: "new" as const, input: { releaseUrl: "https://example.app", task: "Sign up", platform: "android" as const, targetDevice: { viewport: "360x800", network: "4g" as const } } };
    const r = await store.update((db) => reserveOrder(db, newOrder, payerCtx()));
    assert.ok(r.ok);
    const s = settlement({ txHash: hash(0xabc1) });
    const a = await store.update((db) => applyPaidOrder(db, r.intent.id, newOrder, s));
    const b = await store.update((db) => applyPaidOrder(db, r.intent.id, newOrder, s));
    assert.equal(a.created?.id, b.created?.id);
    const db = await store.read();
    assert.equal(db.cases.length, 2);
    assert.equal(db.receipts.filter((x) => x.txHash === s.txHash).length, 1);
  });
});

describe("recovery after a settled payment could not be stored", () => {
  it("reconcile verifies the Transfer on Celo and replays the stored order input", async () => {
    const store = await seeded();
    const newOrder = { type: "new" as const, input: { releaseUrl: "https://example.app", task: "Sign up", platform: "android" as const, targetDevice: { viewport: "360x800", network: "4g" as const } } };
    const tx = hash(0x7ec0);
    const intentId = await store.update((db) => {
      const r = reserveOrder(db, newOrder, payerCtx());
      assert.ok(r.ok);
      Object.assign(r.intent, { status: "settled_unrecorded", txHash: tx });
      return r.intent.id;
    });
    const logs = [transferLog("USDT", BUYER, WALLET, BigInt(REWARD))];
    const deps = { store, nowMs: () => NOW, getReceipt: async (h: Hex) => (h === tx ? { status: "success" as const, logs } : null) };

    const r = await reconcileIntent({ intentId }, deps);
    assert.ok(r.ok && !r.alreadyDone && r.intent.status === "settled");
    const db = await store.read();
    const created = db.cases.find((c) => c.id === r.intent.caseId);
    assert.equal(created?.requesterAgentAddress, BUYER);
    assert.equal(db.receipts.find((x) => x.txHash === tx)?.kind, "x402_payment_received");

    const again = await reconcileIntent({ intentId }, deps);
    assert.ok(again.ok && again.alreadyDone);
  });

  it("reconcile refuses a tx that did not pay the intent's amount to PayTo", async () => {
    const store = await seeded();
    const tx = hash(0x7ec1);
    const intentId = await store.update((db) => {
      const r = reserveUnlock(db, "case_1", payerCtx());
      assert.ok(r.ok);
      Object.assign(r.intent, { status: "settled_unrecorded", txHash: tx });
      return r.intent.id;
    });
    const deps = { store, nowMs: () => NOW, getReceipt: async () => ({ status: "success" as const, logs: [transferLog("USDT", BUYER, WALLET, BigInt(1))] }) };
    const r = await reconcileIntent({ intentId }, deps);
    assert.ok(!r.ok && r.code === "TX_INVALID");
    assert.equal((await store.read()).receipts.some((x) => x.kind === "x402_unlock_received"), false);
  });
});
