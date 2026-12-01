/**
 * verifyTesterAgentForJob, end to end against the REAL Self verifier logic:
 * agents sign with real secp256k1 keys (SelfAgent.signRequest) and the real
 * SelfAgentVerifier checks timestamp, signature recovery and replay.
 *
 * Only the on-chain reads are test doubles, injected explicitly through
 * `deps` (there is no env flag or production path that can do this):
 *   - SelfAgentVerifier#checkOnChain / #getSelfProviderAddress (registry status)
 *   - deps.readHumanProof (our own hasHumanProof / isProofFresh read)
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { SelfAgent, SelfAgentVerifier } from "@selfxyz/agent-sdk";
import { zeroPadValue } from "ethers";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { signAgentRequest } from "@/lib/client/self-tester";

import { verifyTesterAgentForJob, type GateDeps } from "@/lib/self-gate";
import { MemoryAdapter, Store, type QACase } from "@/lib/store";

const SELF_PROVIDER = "0x00000000000000000000000000000000000000AA";
const N1 = BigInt("1234567890123456789012345678901234567890"); // one human, two agents
const N2 = BigInt("9876543210987654321098765432109876543210"); // another human

type OnChain = { agentId: bigint; nullifier: bigint; agentCount: bigint; fresh?: boolean };

function makeVerifier(registry: Map<string, OnChain>) {
  const verifier = SelfAgentVerifier.create().network("mainnet").sybilLimit(5).build();
  const v = verifier as unknown as Record<string, unknown>;
  v.checkOnChain = async (agentKey: string) => {
    const e = registry.get(agentKey.toLowerCase());
    return {
      isVerified: Boolean(e),
      isProofFresh: e?.fresh ?? Boolean(e),
      agentId: e?.agentId ?? BigInt(0),
      agentCount: e?.agentCount ?? BigInt(0),
      nullifier: e?.nullifier ?? BigInt(0),
      providerAddress: e ? SELF_PROVIDER : "",
      proofExpiresAtTimestamp: BigInt(Math.floor(Date.now() / 1000) + 86_400 * 300),
    };
  };
  v.getSelfProviderAddress = async () => SELF_PROVIDER;
  return verifier;
}

const URL_ = "https://pocketlab.test/api/self/test-gate";

async function signed(agent: SelfAgent, body: string) {
  const headers = await agent.signRequest("POST", URL_, body);
  return new Request(URL_, { method: "POST", body, headers: { ...headers, "content-type": "application/json" } });
}

describe("verifyTesterAgentForJob", () => {
  let store: Store;
  let deps: GateDeps;
  let agentA: SelfAgent;
  let agentB: SelfAgent;
  let agentD: SelfAgent;
  const registry = new Map<string, OnChain>();

  beforeEach(() => {
    registry.clear();
    agentA = new SelfAgent({ privateKey: generatePrivateKey(), network: "mainnet" });
    agentB = new SelfAgent({ privateKey: generatePrivateKey(), network: "mainnet" });
    agentD = new SelfAgent({ privateKey: generatePrivateKey(), network: "mainnet" });
    registry.set(zeroPadValue(agentA.address, 32).toLowerCase(), { agentId: BigInt(101), nullifier: N1, agentCount: BigInt(2) });
    registry.set(zeroPadValue(agentB.address, 32).toLowerCase(), { agentId: BigInt(102), nullifier: N1, agentCount: BigInt(2) });
    registry.set(zeroPadValue(agentD.address, 32).toLowerCase(), { agentId: BigInt(201), nullifier: N2, agentCount: BigInt(1) });
    store = new Store(new MemoryAdapter());
    deps = {
      verifier: makeVerifier(registry),
      readHumanProof: async (agentId) => ({ hasHumanProof: [101, 102, 201].includes(Number(agentId)), isProofFresh: true }),
      store,
    };
  });

  it("allows a verified agent and claims the human's first attempt", async () => {
    const r = await verifyTesterAgentForJob(await signed(agentA, '{"jobId":"job_1"}'), "job_1", false, { deps });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.status, 200);
    assert.equal(r.tester.selfAgentId, "101");
    assert.equal(r.tester.humanNullifier, N1.toString());
    assert.equal(r.reentry, false);
    const db = await store.read();
    assert.equal(db.jobClaims.length, 1);
    assert.equal(db.sybilLog.at(-1)?.decision, "allowed");
    assert.match(db.sybilLog.at(-1)?.codeRef ?? "", /^src\/lib\/self-gate\.ts:\d+$/);
  });

  it("accepts a request signed in the browser by the PocketLab tester page (same scheme as the SDK)", async () => {
    const key = generatePrivateKey();
    const browser = { privateKey: key, address: privateKeyToAccount(key).address, humanAddress: null, createdAt: new Date().toISOString() };
    registry.set(zeroPadValue(browser.address, 32).toLowerCase(), { agentId: BigInt(201), nullifier: N2, agentCount: BigInt(1) });
    const body = '{"jobId":"job_9"}';
    const headers = await signAgentRequest(browser, "POST", URL_, body);
    const r = await verifyTesterAgentForJob(new Request(URL_, { method: "POST", body, headers: { ...headers, "content-type": "application/json" } }), "job_9", false, { deps });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.tester.agentAddress.toLowerCase(), browser.address.toLowerCase());
  });

  it("refuses an unsigned bot with 403 UNVERIFIED_AGENT and logs it", async () => {
    const bot = new Request(URL_, { method: "POST", body: '{"jobId":"job_1"}' });
    const r = await verifyTesterAgentForJob(bot, "job_1", false, { deps });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.status, 403);
    assert.equal(r.code, "UNVERIFIED_AGENT");
    const db = await store.read();
    assert.equal(db.sybilLog.at(-1)?.decision, "rejected_invalid_signature");
    assert.equal(db.jobClaims.length, 0);
  });

  it("refuses a signed agent that is not registered with Self (403)", async () => {
    const stranger = new SelfAgent({ privateKey: generatePrivateKey(), network: "mainnet" });
    const r = await verifyTesterAgentForJob(await signed(stranger, "{}"), "job_1", false, { deps });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.status, 403);
    assert.equal(r.log?.decision, "rejected_not_verified");
  });

  it("refuses a tampered body: the signature covers it (403)", async () => {
    const req = await signed(agentA, '{"jobId":"job_1"}');
    const r = await verifyTesterAgentForJob(req, "job_1", false, { deps, signedBody: '{"jobId":"job_2"}' });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.status, 403);
    assert.equal(r.log?.decision, "rejected_invalid_signature");
  });

  it("refuses when the registry says hasHumanProof is false or the proof is stale", async () => {
    const stale = { ...deps, readHumanProof: async () => ({ hasHumanProof: true, isProofFresh: false }) };
    const r1 = await verifyTesterAgentForJob(await signed(agentA, "{}"), "job_1", false, { deps: stale });
    assert.equal(r1.ok, false);
    if (!r1.ok) assert.equal(r1.log?.decision, "rejected_proof_expired");
    const none = { ...deps, readHumanProof: async () => ({ hasHumanProof: false, isProofFresh: false }) };
    const r2 = await verifyTesterAgentForJob(await signed(agentA, '{"x":1}'), "job_1", false, { deps: none });
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.status, 403);
  });

  it("refuses a zero nullifier so a misconfigured sybil limit can never bypass the check", async () => {
    registry.set(zeroPadValue(agentA.address, 32).toLowerCase(), { agentId: BigInt(101), nullifier: BigInt(0), agentCount: BigInt(0) });
    const r = await verifyTesterAgentForJob(await signed(agentA, "{}"), "job_1", false, { deps });
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.status, 403);
      assert.match(r.message, /nullifier/);
    }
  });

  it("blocks a second agent of the same human with 429 and logs both agent ids", async () => {
    const a = await verifyTesterAgentForJob(await signed(agentA, '{"jobId":"job_1"}'), "job_1", false, { deps });
    assert.equal(a.ok, true);
    const b = await verifyTesterAgentForJob(await signed(agentB, '{"jobId":"job_1"}'), "job_1", false, { deps });
    assert.equal(b.ok, false);
    if (b.ok) return;
    assert.equal(b.status, 429);
    assert.equal(b.code, "SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED");
    assert.equal(b.log?.decision, "rejected_first_attempt_already_rewarded");
    assert.equal(b.log?.selfAgentId, "102");
    assert.equal(b.log?.priorSelfAgentId, "101");
    assert.equal(b.log?.nullifierPrefix, `${N1.toString().slice(0, 10)}…`);
    assert.equal(b.log?.humanNullifier, undefined, "full nullifier is not written to the log");

    // A different human is unaffected; agent A coming back is a re-entry, not a second slot.
    const d = await verifyTesterAgentForJob(await signed(agentD, '{"jobId":"job_1"}'), "job_1", false, { deps });
    assert.equal(d.ok, true);
    const again = await verifyTesterAgentForJob(await signed(agentA, '{"jobId":"job_1","n":2}'), "job_1", false, { deps });
    assert.equal(again.ok && again.reentry, true);
    assert.equal((await store.read()).jobClaims.length, 2);
  });

  it("lets the original human earn on an explicit retest order (isRetest: true)", async () => {
    const at = new Date().toISOString();
    const base: Omit<QACase, "id"> = {
      createdAt: at,
      updatedAt: at,
      requesterAgentAddress: "0x000000000000000000000000000000000000dEaD",
      releaseUrl: "https://example.com",
      task: "Checkout",
      platform: "android",
      rewardUsdt: "2000000",
      status: "open",
    };
    await store.update((db) => {
      db.cases.push({ ...base, id: "case_orig", status: "submitted" });
      db.cases.push({ ...base, id: "case_retest", retestOfCaseId: "case_orig", retestTesterNullifier: N1.toString() });
    });

    // Agent B shares human N1 with the original tester (agent A): the developer re-hired that human.
    const ok = await verifyTesterAgentForJob(await signed(agentB, '{"jobId":"case_retest"}'), "case_retest", true, { deps });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.claim.kind, "retest");

    const other = await verifyTesterAgentForJob(await signed(agentD, '{"jobId":"case_retest"}'), "case_retest", true, { deps });
    assert.equal(other.ok, false);
    if (!other.ok) {
      assert.equal(other.status, 403);
      assert.equal(other.code, "NOT_RETEST_TESTER");
    }

    const notRetest = await verifyTesterAgentForJob(await signed(agentA, '{"jobId":"case_orig"}'), "case_orig", true, { deps });
    assert.equal(notRetest.ok, false);
    if (!notRetest.ok) assert.equal(notRetest.status, 409);
  });
});
