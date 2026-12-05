/**
 * verifyAttributionTx across RPCs, replayed from a real Celo mainnet payout
 * (tests/helpers/altana-payout-tx.json, captured 2026-12-04). On that date
 * forno answered `null` for this receipt, which made the tagged payout show
 * as "untagged". No network: both RPCs are fakes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { TransactionNotFoundError, TransactionReceiptNotFoundError, type Hex } from "viem";

import { celoRpcUrls, verifyAttributionTx, type TxReader } from "@/lib/attribution";

const FIXTURE = JSON.parse(readFileSync(path.join(process.cwd(), "tests/helpers/altana-payout-tx.json"), "utf8")) as {
  hash: Hex;
  tx: { from: Hex; to: Hex; input: Hex; blockNumber: string };
  receipt: { status: "success"; logs: { address: Hex; topics: [Hex, ...Hex[]]; data: Hex }[] };
};
const AGENT_WALLET = "0xc5635c2803c775ec65d61c6d86b2eff8b2b898ba";

type Answer = "has" | "null" | "down";
function rpc(tx: Answer, receipt: Answer) {
  const calls = { tx: 0, receipt: 0 };
  const reader = {
    getTransaction: async ({ hash }: { hash: Hex }) => {
      calls.tx += 1;
      if (tx === "null") throw new TransactionNotFoundError({ hash });
      if (tx === "down") throw new Error("fetch failed");
      return { ...FIXTURE.tx, blockNumber: BigInt(FIXTURE.tx.blockNumber) };
    },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      calls.receipt += 1;
      if (receipt === "null") throw new TransactionReceiptNotFoundError({ hash });
      if (receipt === "down") throw new Error("fetch failed");
      return FIXTURE.receipt;
    },
  } as unknown as TxReader;
  return { reader, calls };
}

describe("verifyAttributionTx with fallback RPCs", () => {
  it("a primary RPC with no receipt reads as untagged on its own (the bug)", async () => {
    const r = await verifyAttributionTx(FIXTURE.hash, rpc("has", "null").reader);
    assert.ok(r.ok);
    assert.equal(r.verdict, "untagged");
    assert.equal(r.receiptStatus, "pending");
  });

  it("falls back to the next RPC for the receipt and credits the agent wallet", async () => {
    const fallback = rpc("has", "has");
    const r = await verifyAttributionTx(FIXTURE.hash, [rpc("has", "null").reader, fallback.reader]);
    assert.ok(r.ok);
    assert.equal(r.verdict, "match");
    assert.deepEqual(r.codes, ["altana", "celo_66e4368ef8c6"]);
    assert.equal(r.sender?.toLowerCase(), AGENT_WALLET);
    assert.equal(r.method, "verifyTx");
    assert.equal(r.credited, true);
    assert.equal(r.receiptStatus, "success");
    assert.equal(fallback.calls.receipt, 1, "the receipt is fetched once and reused by verifyTx");
  });

  it("falls back for the tx itself when the primary has not seen it", async () => {
    const r = await verifyAttributionTx(FIXTURE.hash, [rpc("null", "null").reader, rpc("has", "has").reader]);
    assert.ok(r.ok);
    assert.equal(r.verdict, "match");
  });

  it("does not call the fallback when the primary has everything", async () => {
    const fallback = rpc("has", "has");
    const r = await verifyAttributionTx(FIXTURE.hash, [rpc("has", "has").reader, fallback.reader]);
    assert.ok(r.ok && r.verdict === "match");
    assert.deepEqual(fallback.calls, { tx: 0, receipt: 0 });
  });

  it("answers 404 only when every RPC says not found, 502 when one is down", async () => {
    const nf = await verifyAttributionTx(FIXTURE.hash, [rpc("null", "null").reader, rpc("null", "null").reader]);
    assert.deepEqual(nf.ok ? null : [nf.status, nf.code], [404, "TX_NOT_FOUND"]);
    const down = await verifyAttributionTx(FIXTURE.hash, [rpc("null", "null").reader, rpc("down", "down").reader]);
    assert.deepEqual(down.ok ? null : [down.status, down.code], [502, "RPC_ERROR"]);
  });
});

describe("celoRpcUrls", () => {
  const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
  it("puts CELO_RPC_URL first, then the default fallback", () => {
    assert.deepEqual(celoRpcUrls(env({ CELO_RPC_URL: "https://forno.celo.org" })), ["https://forno.celo.org", "https://rpc.ankr.com/celo"]);
  });
  it("reads CELO_RPC_FALLBACK_URLS, de-duplicates, and 'none' disables", () => {
    assert.deepEqual(celoRpcUrls(env({ CELO_RPC_URL: "https://a", CELO_RPC_FALLBACK_URLS: "https://b, https://a ,https://c" })), ["https://a", "https://b", "https://c"]);
    assert.deepEqual(celoRpcUrls(env({ CELO_RPC_URL: "https://a", CELO_RPC_FALLBACK_URLS: "none" })), ["https://a"]);
  });
});
