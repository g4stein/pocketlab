/**
 * Altana session policy, call guard, refusal classifier and the runtime
 * (scoped payout + over-cap probe) against injected fakes. No relay, no RPC.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { AltanaError, keyHashForSessionOrKey, signerFromPrivateKey } from "@altananetwork/sdk";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, parseAbi, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

import {
  executeScopedTokenPayout,
  GuardNotTriggeredError,
  AltanaRefusalError,
  runOverCapProbe,
  sessionStateFromGrant,
  sessionStateFromGrantLogs,
  type AltanaRuntimeDeps,
  type SessionExecutor,
} from "@/lib/altana";
import {
  assertSessionCalls,
  buildSessionCallAllowlist,
  buildSessionPolicy,
  buildTokenTransferCall,
  classifyAltanaFailure,
  fallbackLocalCap,
  localCapFromPreview,
  PolicyError,
  type LocalPayoutToken,
} from "@/lib/altana-policy";
import { CONTRACTS, TOKENS } from "@/lib/celo-config";
import { MemoryAdapter, RELAY_SIMULATION_LABEL, Store, type AltanaSessionState } from "@/lib/store";

import { hash, OTHER, tagOk, TESTER, transferLog, WALLET } from "./helpers/chain-fakes";

const NOW = Date.parse("2026-11-30T12:00:00Z");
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

const policy = () => buildSessionPolicy({ usdtCapAtomic: CAP, period: "day", expiry: NOW_SEC + 72 * 3600, localCapsAtomic: LOCAL, nowSec: NOW_SEC });

describe("Altana session policy", () => {
  it("allowlists transfer on every payout token, approve on USD₮, Permit2 approve only, and both Textile spenders", () => {
    const calls = buildSessionCallAllowlist();
    for (const t of ["USDT", "cNGN", "wBRL", "wARS", "wMXN", "wCOP", "IDRX"] as const) {
      assert.ok(calls.some((c) => "to" in c && c.to === TOKENS[t].address && "signature" in c && c.signature === "transfer(address,uint256)"), t);
    }
    assert.ok(calls.some((c) => "to" in c && c.to === TOKENS.USDT.address && "signature" in c && c.signature === "approve(address,uint256)"));
    assert.ok(!calls.some((c) => "to" in c && c.to === TOKENS.cNGN.address && "signature" in c && c.signature.startsWith("approve")), "no approve on local tokens");
    const permit2 = calls.filter((c) => "to" in c && c.to === CONTRACTS.permit2);
    assert.deepEqual(permit2, [{ to: CONTRACTS.permit2, signature: "approve(address,address,uint160,uint48)" }]);
    assert.ok(calls.some((c) => "to" in c && c.to === CONTRACTS.textileLimitOrderReactor && !("signature" in c)));
    assert.ok(calls.some((c) => "to" in c && c.to === CONTRACTS.textileVaultOrderExecutor && !("signature" in c)));
    assert.ok(calls.every((c) => "to" in c), "every rule names a target (no global wildcard)");
  });

  it("caps USD₮ plus every local token, with an explicit expiry", () => {
    const p = policy();
    assert.equal(p.expiry, NOW_SEC + 72 * 3600);
    assert.equal(p.permissions.spend.length, 7);
    assert.deepEqual(p.permissions.spend[0], { token: TOKENS.USDT.address, limit: CAP, period: "day" });
    assert.equal(p.permissions.spend.find((s) => s.token === TOKENS.IDRX.address)?.limit, LOCAL.IDRX);
  });

  it("refuses bad caps and expiries", () => {
    const base = { usdtCapAtomic: CAP, period: "day" as const, expiry: NOW_SEC + 3600, localCapsAtomic: LOCAL, nowSec: NOW_SEC };
    assert.throws(() => buildSessionPolicy({ ...base, usdtCapAtomic: BigInt(0) }), PolicyError);
    assert.throws(() => buildSessionPolicy({ ...base, usdtCapAtomic: BigInt(2_000) * BigInt(1e6) }), /ceiling/);
    assert.throws(() => buildSessionPolicy({ ...base, expiry: NOW_SEC + 60 }), /10 minutes/);
    assert.throws(() => buildSessionPolicy({ ...base, expiry: NOW_SEC + 40 * 86400 }), /30 days/);
    const { wCOP: _drop, ...missing } = LOCAL;
    void _drop;
    assert.throws(() => buildSessionPolicy({ ...base, localCapsAtomic: missing as Record<LocalPayoutToken, bigint> }), /Missing spend cap for wCOP/);
  });

  it("sizes local caps from a preview × 1.25 and from exact fallback bounds", () => {
    assert.equal(localCapFromPreview(BigInt(7_236_832_124)), BigInt(9_046_040_155));
    // 5 USD₮ × 25,000 IDR per USD with 2 decimals = 125,000.00 IDRX
    assert.equal(fallbackLocalCap("IDRX", CAP), BigInt(12_500_000));
    assert.equal(fallbackLocalCap("cNGN", CAP), BigInt(12_500) * BigInt(1e6));
    assert.equal(fallbackLocalCap("wBRL", CAP), BigInt(50) * BigInt(10) ** BigInt(18));
  });
});

describe("Session call guard", () => {
  const allow = buildSessionCallAllowlist();

  it("refuses plain native CELO and value-carrying calls", () => {
    assert.throws(() => assertSessionCalls([{ to: TESTER, value: BigInt(1) }], allow), (e: unknown) => e instanceof PolicyError && e.code === "NATIVE_CELO_FORBIDDEN");
    assert.throws(() => assertSessionCalls([{ to: TESTER, data: "0x" }], allow), (e: unknown) => e instanceof PolicyError && e.code === "NATIVE_CELO_FORBIDDEN");
    const t = buildTokenTransferCall("USDT", TESTER, BigInt(1));
    assert.throws(() => assertSessionCalls([{ ...t, value: BigInt(1) }], allow), /native CELO/);
  });

  it("accepts ERC-20 transfers and Textile spender calls, refuses everything else", () => {
    assertSessionCalls([buildTokenTransferCall("wBRL", TESTER, BigInt(10) ** BigInt(18))], allow);
    assertSessionCalls([{ to: CONTRACTS.textileVaultOrderExecutor, data: "0xdeadbeef00" }], allow);
    const transferFrom = encodeFunctionData({ abi: erc20Abi, functionName: "transferFrom", args: [WALLET, TESTER, BigInt(1)] });
    assert.throws(() => assertSessionCalls([{ to: TOKENS.USDT.address, data: transferFrom }], allow), (e: unknown) => e instanceof PolicyError && e.code === "ALLOWLIST_REVERT");
    const approveLocal = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [TESTER, BigInt(1)] });
    assert.throws(() => assertSessionCalls([{ to: TOKENS.cNGN.address, data: approveLocal }], allow), /not on the session allowlist/);
    assert.throws(() => assertSessionCalls([{ to: OTHER, data: "0xa9059cbb00" }], allow), /not on the session allowlist/);
    assert.throws(() => assertSessionCalls([{ to: CONTRACTS.permit2, data: "0x30f28b7a00" }], allow), /not on the session allowlist/);
  });

  it("refuses zero recipients and zero amounts", () => {
    assert.throws(() => buildTokenTransferCall("USDT", "0x0000000000000000000000000000000000000000", BigInt(1)), /zero address/);
    assert.throws(() => buildTokenTransferCall("USDT", TESTER, BigInt(0)), /positive/);
  });
});

describe("classifyAltanaFailure", () => {
  const err = (code: ConstructorParameters<typeof AltanaError>[0]["code"], relayMessage?: string) =>
    new AltanaError({ code, statement: `refused: ${code}`, action: "retry", relayMessage });

  it("maps spend-limit refusals to OVER_CAP_REVERT with the revert selector", () => {
    const r = classifyAltanaFailure(err("spend_limit_exceeded", "execution reverted: 0x9054c912"));
    assert.equal(r.code, "OVER_CAP_REVERT");
    assert.equal(r.selector, "0x9054c912");
    assert.equal(r.revertName, "ExceededSpendLimit");
    assert.equal(r.altanaCode, "spend_limit_exceeded");
  });

  it("maps a refused call after revoke to SESSION_REVOKED, otherwise ALLOWLIST_REVERT", () => {
    assert.equal(classifyAltanaFailure(err("call_not_permitted", "KeyDoesNotExist()")).code, "SESSION_REVOKED");
    assert.equal(classifyAltanaFailure(err("call_not_permitted"), { sessionStatus: "revoked" }).code, "SESSION_REVOKED");
    assert.equal(classifyAltanaFailure(err("call_not_permitted", "UnauthorizedCall")).code, "ALLOWLIST_REVERT");
  });

  it("maps expiry and infrastructure failures", () => {
    assert.equal(classifyAltanaFailure(err("session_expired")).code, "SESSION_EXPIRED");
    assert.equal(classifyAltanaFailure(err("call_not_permitted"), { sessionStatus: "expired" }).code, "SESSION_EXPIRED");
    assert.equal(classifyAltanaFailure(err("relay_unreachable")).code, "RELAY_ERROR");
    assert.equal(classifyAltanaFailure(new Error("socket hang up")).code, "RELAY_ERROR");
    assert.equal(classifyAltanaFailure(new PolicyError("NATIVE_CELO_FORBIDDEN", "x")).code, "ALLOWLIST_REVERT");
  });
});

/* -------------------------------------------------------------------------- */
/* Runtime with fakes                                                          */
/* -------------------------------------------------------------------------- */

function sessionState(over: Partial<AltanaSessionState> = {}): AltanaSessionState {
  const p = policy();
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
    ...over,
  };
}

interface FakeExec extends SessionExecutor {
  quotes: number;
  executes: number;
}

function fakeExecutor(behaviour: { quote?: () => Promise<never> | Promise<void>; txHash?: Hex }): FakeExec {
  const ex: FakeExec = {
    walletAddress: WALLET,
    keyId: hash(0xa1),
    quotes: 0,
    executes: 0,
    async quote() {
      ex.quotes++;
      if (behaviour.quote) await behaviour.quote();
      return { legs: [], fee: BigInt(0), feeToken: TOKENS.USDT.address, value: BigInt(0), feeTokenDeficit: BigInt(0), nativeNeeded: BigInt(0), nativeNeededFromRelay: false, charges: [], needs: [] };
    },
    async execute() {
      ex.executes++;
      return { callsId: hash(0xc0), transactionHash: behaviour.txHash ?? hash(0xbeef), status: "CONFIRMED" };
    },
  };
  return ex;
}

describe("Altana runtime (fakes)", () => {
  let store: Store;
  let deps: AltanaRuntimeDeps;
  let exec: FakeExec;
  let clock = NOW;
  let logs: ReturnType<typeof transferLog>[] = [];

  const setup = async (state: AltanaSessionState, ex: FakeExec) => {
    store = new Store(new MemoryAdapter());
    await store.update((db) => {
      db.altanaSessions.push(state);
    });
    exec = ex;
    deps = {
      store,
      executorFor: () => exec,
      waitForReceipt: async () => ({ status: "success", logs }),
      verifyTag: async (h) => tagOk(h),
      hasKey: async () => true,
      wallet: WALLET,
      nowMs: () => clock,
      source: "server",
    };
  };

  beforeEach(() => {
    clock = NOW;
    logs = [];
  });

  it("over-cap probe: relay refusal becomes a stored proof (self-transfer of cap + 1 USD₮), cached for a minute", async () => {
    await setup(sessionState(), fakeExecutor({ quote: async () => Promise.reject(new AltanaError({ code: "spend_limit_exceeded", statement: "over cap", action: "lower it", relayMessage: "ExceededSpendLimit 0x9054c912" })) }));
    const first = await runOverCapProbe(deps);
    assert.equal(first.freshness, "fresh");
    assert.equal(first.proof.code, "OVER_CAP_REVERT");
    assert.equal(first.proof.kind, "over_cap");
    assert.equal(first.proof.label, RELAY_SIMULATION_LABEL);
    assert.equal(first.proof.attemptedAmount, (CAP + BigInt(1_000_000)).toString());
    assert.equal(first.proof.headroom, CAP.toString());
    assert.equal(first.proof.to, WALLET, "the probe only ever sends to the wallet itself");
    assert.equal(exec.executes, 0, "a dry probe never calls execute");
    assert.equal("txHash" in first.proof, false);

    clock = NOW + 30_000;
    const second = await runOverCapProbe(deps);
    assert.equal(second.freshness, "cached");
    assert.equal(exec.quotes, 1);
    assert.equal((await store.read()).altanaProofs.length, 1);
  });

  it("post-revoke probe records SESSION_REVOKED", async () => {
    await setup(sessionState({ status: "revoked", revokeTxHash: hash(0x02) }), fakeExecutor({ quote: async () => Promise.reject(new AltanaError({ code: "call_not_permitted", statement: "no", action: "x", relayMessage: "KeyDoesNotExist()" })) }));
    const r = await runOverCapProbe(deps);
    assert.equal(r.proof.kind, "post_revoke");
    assert.equal(r.proof.code, "SESSION_REVOKED");
    assert.equal(r.proof.attemptedAmount, "1000000");
  });

  it("a relay that accepts an over-cap call is reported, never recorded as proof", async () => {
    await setup(sessionState(), fakeExecutor({}));
    await assert.rejects(() => runOverCapProbe(deps), GuardNotTriggeredError);
    assert.equal((await store.read()).altanaProofs.length, 0);
  });

  it("scoped payout: executes, checks the Transfer log, stores the real hash and the spend total", async () => {
    const amount = BigInt(1_250_000);
    await setup(sessionState(), fakeExecutor({ txHash: hash(0xfeed) }));
    logs = [transferLog("USDT", WALLET, TESTER, amount)];
    const r = await executeScopedTokenPayout({ token: "USDT", to: TESTER, amountAtomic: amount, caseId: "case_1" }, deps);
    assert.equal(r.txHash, hash(0xfeed));
    assert.equal(r.spentInPeriod, amount.toString());
    assert.equal(r.attribution.combinedAltana, true);
    const db = await store.read();
    const rec = db.receipts.find((x) => x.kind === "payout_transfer");
    assert.equal(rec?.txHash, hash(0xfeed));
    assert.equal(rec?.from, WALLET);
    assert.equal(rec?.caseId, "case_1");
    assert.equal(rec?.attributionVerified, true);
    assert.equal(rec?.meta?.spentInPeriod, amount.toString());
  });

  it("scoped payout: refuses a mismatched Transfer log", async () => {
    await setup(sessionState(), fakeExecutor({}));
    logs = [transferLog("USDT", WALLET, TESTER, BigInt(1))];
    await assert.rejects(() => executeScopedTokenPayout({ token: "USDT", to: TESTER, amountAtomic: "2" }, deps), /Transfer log/);
  });

  it("scoped payout: a revoked session is refused locally with SESSION_REVOKED and no relay call", async () => {
    await setup(sessionState({ status: "revoked", revokeTxHash: hash(0x02) }), fakeExecutor({}));
    await assert.rejects(
      () => executeScopedTokenPayout({ token: "wBRL", to: TESTER, amountAtomic: "1000" }, deps),
      (e: unknown) => e instanceof AltanaRefusalError && e.refusal.code === "SESSION_REVOKED" && e.proof?.kind === "post_revoke",
    );
    assert.equal(exec.quotes + exec.executes, 0);
  });

  it("scoped payout: an expired session is refused with SESSION_EXPIRED", async () => {
    await setup(sessionState({ expiry: NOW_SEC - 1 }), fakeExecutor({}));
    await assert.rejects(
      () => executeScopedTokenPayout({ token: "USDT", to: TESTER, amountAtomic: "1000" }, deps),
      (e: unknown) => e instanceof AltanaRefusalError && e.refusal.code === "SESSION_EXPIRED",
    );
  });

  it("scoped payout: an over-cap relay refusal is classified and stored", async () => {
    await setup(sessionState(), fakeExecutor({ quote: async () => Promise.reject(new AltanaError({ code: "spend_limit_exceeded", statement: "cap", action: "x" })) }));
    await assert.rejects(
      () => executeScopedTokenPayout({ token: "USDT", to: TESTER, amountAtomic: "9000000" }, deps),
      (e: unknown) => e instanceof AltanaRefusalError && e.refusal.code === "OVER_CAP_REVERT",
    );
    assert.equal(exec.executes, 0);
    assert.equal((await store.read()).altanaProofs[0]?.code, "OVER_CAP_REVERT");
  });
});

describe("sessionStateFromGrant", () => {
  it("stores the permissions the grant actually returned (e.g. an SDK-added fee cap), not only the requested policy", () => {
    const p = policy();
    const extra = { token: TOKENS.USDC.address, limit: BigInt(1_000_000), period: "day" as const };
    const granted = { walletAddress: WALLET, publicKey: `0x04${"ab".repeat(64)}`, expiry: p.expiry, permissions: { calls: p.permissions.calls, spend: [...p.permissions.spend, extra] } };
    const state = sessionStateFromGrant({ session: granted as unknown as Parameters<typeof sessionStateFromGrant>[0]["session"], keyId: hash(0xa1), keyHash: hash(0xa2), policy: p, nowIso: new Date(NOW).toISOString() });
    assert.equal(state.permissions.spend.length, p.permissions.spend.length + 1);
    assert.deepEqual(state.permissions.spend.at(-1), { token: TOKENS.USDC.address, limit: "1000000", period: "day" });
    assert.equal(state.permissions.calls.length, p.permissions.calls.length);
  });
});

describe("sessionStateFromGrantLogs", () => {
  const abi = parseAbi([
    "event Authorized(bytes32 indexed keyHash, (uint40 expiry, uint8 keyType, bool isSuperAdmin, bytes publicKey) key)",
    "event CanExecuteSet(bytes32 keyHash, address target, bytes4 fnSel, bool can)",
    "event SpendLimitSet(bytes32 keyHash, address token, uint8 period, uint256 limit)",
  ]);
  const log = (eventName: "Authorized" | "CanExecuteSet" | "SpendLimitSet", args: Record<string, unknown>, address: string = WALLET) => {
    const ev = abi.find((x) => x.name === eventName)!;
    const indexed = ev.inputs.filter((i) => "indexed" in i && i.indexed);
    const plain = ev.inputs.filter((i) => !("indexed" in i && i.indexed));
    return {
      address: address as `0x${string}`,
      topics: encodeEventTopics({ abi, eventName, args: Object.fromEntries(indexed.map((i) => [i.name!, args[i.name!]])) as never }) as [`0x${string}`, ...`0x${string}`[]],
      data: encodeAbiParameters(plain, plain.map((i) => args[i.name!]) as never),
    };
  };

  it("rebuilds expiry, allowlist and caps from the grant's own account events, for this key only", () => {
    const signer = signerFromPrivateKey(generatePrivateKey());
    const kh = keyHashForSessionOrKey(signer.publicKey);
    const other = hash(0xbad);
    const logs = [
      log("Authorized", { keyHash: kh, key: { expiry: NOW_SEC + 3600, keyType: 2, isSuperAdmin: false, publicKey: "0x00" } }),
      log("CanExecuteSet", { keyHash: kh, target: TOKENS.USDT.address, fnSel: "0xa9059cbb", can: true }),
      log("CanExecuteSet", { keyHash: kh, target: CONTRACTS.textileLimitOrderReactor, fnSel: "0x32323232", can: true }),
      log("CanExecuteSet", { keyHash: other, target: OTHER, fnSel: "0xa9059cbb", can: true }),
      log("SpendLimitSet", { keyHash: kh, token: TOKENS.USDT.address, period: 2, limit: CAP }),
      log("SpendLimitSet", { keyHash: kh, token: TOKENS.USDT.address, period: 2, limit: CAP }, OTHER),
    ];
    const s = sessionStateFromGrantLogs({ wallet: WALLET, sessionPublicKey: signer.publicKey, grantTxHash: hash(0x60), logs });
    assert.equal(s.expiry, NOW_SEC + 3600);
    assert.deepEqual(s.permissions.calls, [{ to: TOKENS.USDT.address, signature: "transfer(address,uint256)" }, { to: CONTRACTS.textileLimitOrderReactor }]);
    assert.deepEqual(s.permissions.spend, [{ token: TOKENS.USDT.address, limit: CAP.toString(), period: "day" }]);
    assert.equal(s.keyHash.toLowerCase(), kh.toLowerCase());
    assert.equal(s.grantTxHash, hash(0x60));
  });

  it("refuses a tx that did not authorize this key", () => {
    const signer = signerFromPrivateKey(generatePrivateKey());
    const logs = [log("Authorized", { keyHash: hash(0xbad), key: { expiry: NOW_SEC + 3600, keyType: 2, isSuperAdmin: false, publicKey: "0x00" } })];
    assert.throws(() => sessionStateFromGrantLogs({ wallet: WALLET, sessionPublicKey: signer.publicKey, grantTxHash: hash(0x60), logs }), /did not authorize/);
  });
});
