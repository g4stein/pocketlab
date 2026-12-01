/**
 * Admin bearer auth, RPC-validated sync, revoke recording, the private Blob
 * adapter with optimistic concurrency, and the committed ledger merge.
 * Every chain read and Blob call is an injected fake.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { recordVerifiedRevoke, TxCheckError } from "@/lib/altana";
import { checkAdminBearer } from "@/lib/server/admin-auth";
import { syncVerifiedState } from "@/lib/server/admin-sync";
import type { TxValidationDeps } from "@/lib/server/tx-validate";
import {
  BlobAdapter,
  createAdapter,
  emptyDatabase,
  MemoryAdapter,
  mergeVerifiedLedger,
  Store,
  StoreConflictError,
  VerifiedLedgerSchema,
  type BlobStateIO,
  type ReceiptEvent,
} from "@/lib/store";

import { hash, OTHER, tagOk, TESTER, transferLog, WALLET } from "./helpers/chain-fakes";

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
const TOKEN = "t".repeat(40);
const req = (auth?: string) => new Request("https://pocketlab.test/api/admin/sync", { method: "POST", headers: auth ? { authorization: auth } : {} });

describe("checkAdminBearer", () => {
  it("fails closed without a (long enough) token", async () => {
    const a = checkAdminBearer(req(`Bearer ${TOKEN}`), env({}));
    assert.equal(a.ok, false);
    if (!a.ok) assert.equal(a.response.status, 503);
    const b = checkAdminBearer(req("Bearer short"), env({ POCKETLAB_ADMIN_TOKEN: "short" }));
    assert.equal(b.ok, false);
    if (!b.ok) assert.equal(b.response.status, 503);
  });

  it("401s on a missing or wrong bearer, passes the right one", async () => {
    const e = env({ POCKETLAB_ADMIN_TOKEN: TOKEN });
    for (const h of [undefined, `Bearer ${TOKEN}x`, `Basic ${TOKEN}`, TOKEN]) {
      const r = checkAdminBearer(req(h), e);
      assert.equal(r.ok, false, String(h));
      if (!r.ok) assert.equal(r.response.status, 401);
    }
    assert.equal(checkAdminBearer(req(`Bearer ${TOKEN}`), e).ok, true);
  });
});

/* -------------------------------------------------------------------------- */

const payout = (over: Partial<ReceiptEvent> = {}): ReceiptEvent => ({
  id: "rcpt_1",
  createdAt: "2026-11-30T12:00:00.000Z",
  kind: "payout_transfer",
  chainId: 42220,
  txHash: hash(0x77),
  from: WALLET,
  to: TESTER,
  token: "wBRL",
  amount: "13971265804477733059",
  attributionCodes: ["forged"],
  attributionVerified: true,
  ...over,
});

function txDeps(over: { tag?: Parameters<typeof tagOk>[1]; logs?: ReturnType<typeof transferLog>[]; notFound?: boolean } = {}): TxValidationDeps {
  return {
    verifyTag: async (h) => (over.notFound ? { ok: false, status: 404, code: "TX_NOT_FOUND", message: "no tx" } : tagOk(h, over.tag)),
    getLogs: async () => over.logs ?? [transferLog("wBRL", WALLET, TESTER, BigInt("13971265804477733059"))],
  };
}

describe("syncVerifiedState (RPC-validated)", () => {
  it("stores a verified payout with attribution read from the chain, not the caller", async () => {
    const store = new Store(new MemoryAdapter());
    const r = await syncVerifiedState({ receipts: [payout()], altanaProofs: [] }, { store, tx: txDeps(), wallet: WALLET });
    assert.deepEqual(r, { ok: true, counts: { receiptsAdded: 1, receiptsSkipped: 0, proofsAdded: 0 } });
    const saved = (await store.read()).receipts[0];
    assert.deepEqual(saved.attributionCodes, ["altana", "celo_66e4368ef8c6"]);
    assert.equal(saved.attributionVerified, true);
    const again = await syncVerifiedState({ receipts: [payout({ id: "rcpt_dup" })], altanaProofs: [] }, { store, tx: txDeps(), wallet: WALLET });
    assert.equal(again.ok && again.counts.receiptsSkipped, 1);
  });

  it("rejects reverted, unknown, wrong-sender, untagged and wrong-amount hashes, and writes nothing", async () => {
    const cases: [string, TxValidationDeps, ReceiptEvent][] = [
      ["reverted", txDeps({ tag: { receiptStatus: "reverted" } }), payout()],
      ["not found", txDeps({ notFound: true }), payout()],
      ["wrong sender", txDeps({ tag: { sender: OTHER } }), payout()],
      ["untagged", txDeps({ tag: { verdict: "untagged", codes: [], combinedAltana: false } }), payout()],
      ["tag without altana", txDeps({ tag: { codes: ["celo_66e4368ef8c6"], combinedAltana: false } }), payout()],
      ["wrong amount", txDeps({ logs: [transferLog("wBRL", WALLET, TESTER, BigInt(1))] }), payout()],
      ["wrong recipient", txDeps({ logs: [transferLog("wBRL", WALLET, OTHER, BigInt("13971265804477733059"))] }), payout()],
      ["no hash", txDeps(), payout({ txHash: undefined })],
      ["x402 kind", txDeps(), payout({ kind: "x402_payment_received" })],
    ];
    for (const [name, deps, r] of cases) {
      const store = new Store(new MemoryAdapter());
      const out = await syncVerifiedState({ receipts: [payout({ id: "ok", txHash: hash(0x78) }), r], altanaProofs: [] }, { store, tx: deps, wallet: WALLET });
      assert.equal(out.ok, false, name);
      assert.equal((await store.read()).receipts.length, 0, `${name}: nothing written`);
    }
  });

  it("stores relay-simulation proofs as local-script evidence, only for our wallet", async () => {
    const store = new Store(new MemoryAdapter());
    const proof = {
      id: "altana_proof_1",
      createdAt: "2026-11-30T12:00:00.000Z",
      kind: "over_cap" as const,
      code: "OVER_CAP_REVERT" as const,
      label: "relay simulation refused · no tx sent" as const,
      altanaCode: "spend_limit_exceeded",
      selector: "0x9054c912",
      revertName: "ExceededSpendLimit",
      relayMessage: null,
      walletAddress: WALLET,
      token: "USDT" as const,
      to: WALLET,
      attemptedAmount: "6000000",
      headroom: "5000000",
      source: "server" as const,
    };
    const ok = await syncVerifiedState({ receipts: [], altanaProofs: [proof] }, { store, tx: txDeps(), wallet: WALLET });
    assert.equal(ok.ok && ok.counts.proofsAdded, 1);
    assert.equal((await store.read()).altanaProofs[0].source, "local-script");
    const bad = await syncVerifiedState({ receipts: [], altanaProofs: [{ ...proof, id: "p2", walletAddress: OTHER }] }, { store, tx: txDeps(), wallet: WALLET });
    assert.equal(bad.ok, false);
  });
});

describe("recordVerifiedRevoke", () => {
  const seed = async () => {
    const store = new Store(new MemoryAdapter());
    await store.update((db) => {
      db.altanaSessions.push({
        id: "s1",
        walletAddress: WALLET,
        sessionPublicKey: `0x04${"ab".repeat(64)}`,
        keyId: hash(1),
        keyHash: hash(2),
        expiry: 2_000_000_000,
        permissions: { calls: [{ to: TESTER }], spend: [{ limit: "1", period: "day" }] },
        status: "active",
        grantTxHash: hash(3),
        createdAt: "2026-11-30T10:00:00.000Z",
        updatedAt: "2026-11-30T10:00:00.000Z",
      });
    });
    return store;
  };

  it("refuses a hash after which the account still holds the key", async () => {
    const store = await seed();
    await assert.rejects(
      () => recordVerifiedRevoke(hash(9), { store, verifyTag: async (h) => tagOk(h), hasKey: async () => true, wallet: WALLET, nowMs: () => Date.now() }),
      (e: unknown) => e instanceof TxCheckError && e.status === 409,
    );
    assert.equal((await store.read()).altanaSessions[0].status, "active");
  });

  it("refuses a revoke credited to another wallet", async () => {
    const store = await seed();
    await assert.rejects(() => recordVerifiedRevoke(hash(9), { store, verifyTag: async (h) => tagOk(h, { sender: OTHER }), hasKey: async () => false, wallet: WALLET, nowMs: () => Date.now() }), TxCheckError);
  });

  it("marks the session revoked with the verified hash and a receipt", async () => {
    const store = await seed();
    const s = await recordVerifiedRevoke(hash(9), { store, verifyTag: async (h) => tagOk(h), hasKey: async () => false, wallet: WALLET, nowMs: () => Date.now() });
    assert.equal(s.status, "revoked");
    assert.equal(s.revokeTxHash, hash(9));
    const db = await store.read();
    assert.equal(db.receipts.filter((r) => r.kind === "altana_session_revoked" && r.txHash === hash(9)).length, 1);
  });

  // Altana admin actions are untagged and sent by the relay's executor.
  const untagged = (h: `0x${string}`) => tagOk(h, { verdict: "untagged", codes: [], sender: null, credited: false, tagPresent: false, combinedAltana: false, lastCodeIsOurs: false, from: OTHER });
  const accountLog = { address: WALLET, topics: [hash(0x77)] as [`0x${string}`], data: "0x" as `0x${string}` };

  it("accepts an untagged revoke when the receipt holds an event from the agent wallet's account", async () => {
    const store = await seed();
    const s = await recordVerifiedRevoke(hash(9), { store, verifyTag: async (h) => untagged(h), hasKey: async () => false, wallet: WALLET, nowMs: () => Date.now(), waitForReceipt: async () => ({ status: "success", logs: [accountLog] }) });
    assert.equal(s.status, "revoked");
    const r = (await store.read()).receipts.find((x) => x.kind === "altana_session_revoked");
    assert.equal(r?.attributionVerified, false);
    assert.deepEqual(r?.attributionCodes, []);
    assert.match(r?.meta?.detail ?? "", /no ERC-8021 tag/);
  });

  it("refuses an untagged tx with no event from the agent wallet", async () => {
    const store = await seed();
    const otherLog = { ...accountLog, address: OTHER };
    await assert.rejects(
      () => recordVerifiedRevoke(hash(9), { store, verifyTag: async (h) => untagged(h), hasKey: async () => false, wallet: WALLET, nowMs: () => Date.now(), waitForReceipt: async () => ({ status: "success", logs: [otherLog] }) }),
      (e: unknown) => e instanceof TxCheckError && e.status === 422,
    );
    assert.equal((await store.read()).altanaSessions[0].status, "active");
  });
});

/* -------------------------------------------------------------------------- */

/** In-memory Blob store with ETags, honouring ifMatch / create-only like the real API. */
function fakeBlob() {
  let doc: { text: string; etag: string } | null = null;
  let n = 0;
  const io: BlobStateIO & { puts: number; raceOnce?: () => void } = {
    puts: 0,
    async get() {
      return doc ? { ...doc } : null;
    },
    async put(_p, body, ifMatch) {
      io.puts++;
      if (io.raceOnce) {
        const r = io.raceOnce;
        io.raceOnce = undefined;
        r();
      }
      if (ifMatch === null ? doc !== null : doc?.etag !== ifMatch) throw new StoreConflictError();
      doc = { text: body, etag: `"e${++n}"` };
      return { etag: doc.etag };
    },
  };
  return { io, peek: () => doc, poke: (text: string) => (doc = { text, etag: `"e${++n}"` }) };
}

describe("BlobAdapter + Store (optimistic concurrency)", () => {
  it("creates, reloads and persists across Store instances (cold starts)", async () => {
    const b = fakeBlob();
    await new Store(new BlobAdapter(b.io)).update((db) => {
      db.sybilLog.push({ id: "l1", at: "2026-11-30T12:00:00.000Z", decision: "allowed", codeRef: "x" });
    });
    const coldStart = new Store(new BlobAdapter(b.io));
    assert.equal((await coldStart.read()).sybilLog.length, 1);
  });

  it("re-runs the change on a lost race so both writers' data survive", async () => {
    const b = fakeBlob();
    const store = new Store(new BlobAdapter(b.io));
    await store.update((db) => void db.cases.push());
    b.io.raceOnce = () => {
      const other = JSON.parse(b.peek()!.text);
      other.sybilLog.push({ id: "from-other-instance", at: "2026-11-30T12:00:00.000Z", decision: "allowed", codeRef: "x" });
      b.poke(JSON.stringify(other));
    };
    let runs = 0;
    await store.update((db) => {
      runs++;
      db.sybilLog.push({ id: "mine", at: "2026-11-30T12:00:01.000Z", decision: "allowed", codeRef: "y" });
    });
    assert.equal(runs, 2);
    const ids = (await store.read()).sybilLog.map((l) => l.id).sort();
    assert.deepEqual(ids, ["from-other-instance", "mine"]);
  });

  it("gives up after 3 retries with StoreConflictError", async () => {
    const io: BlobStateIO = { get: async () => null, put: async () => Promise.reject(new StoreConflictError()) };
    let runs = 0;
    await assert.rejects(() => new Store(new BlobAdapter(io)).update(() => void runs++), StoreConflictError);
    assert.equal(runs, 4);
  });

  it("picks the private Blob driver from POCKETLAB_STATE_BLOB_TOKEN and refuses the public clip token", () => {
    assert.match(createAdapter(env({ POCKETLAB_STATE_BLOB_TOKEN: "vercel_blob_rw_priv_x" })).description, /^blob\(private\)/);
    assert.throws(() => createAdapter(env({ POCKETLAB_STATE_BLOB_TOKEN: "same", BLOB_READ_WRITE_TOKEN: "same" })), /separate PRIVATE store/);
    assert.throws(() => createAdapter(env({ POCKETLAB_STORE_DRIVER: "blob" })), /needs POCKETLAB_STATE_BLOB_TOKEN/);
    assert.equal(createAdapter(env({ POCKETLAB_STORE_DRIVER: "memory", POCKETLAB_STATE_BLOB_TOKEN: "x" })).description, "memory");
  });
});

describe("committed verified-mainnet ledger", () => {
  it("ships empty, with zero entries", () => {
    const raw = JSON.parse(readFileSync(path.join(process.cwd(), "data/verified-mainnet.json"), "utf8"));
    const l = VerifiedLedgerSchema.parse(raw);
    assert.equal(l.receipts.length + l.altanaSessions.length + l.altanaProofs.length, 0);
  });

  it("merges without duplicating stored entries", async () => {
    const r = payout({ attributionCodes: ["altana", "celo_66e4368ef8c6"] });
    const ledger = VerifiedLedgerSchema.parse({ version: 1, receipts: [r, { ...r, id: "same-tx-other-id" }] });
    const db = mergeVerifiedLedger(emptyDatabase(), ledger);
    assert.equal(db.receipts.length, 1);
    const store = new Store(new MemoryAdapter(), { ledger });
    await store.update((d) => void d.receipts.length);
    assert.equal((await store.read()).receipts.length, 1, "a write does not double the ledger");
  });
});
