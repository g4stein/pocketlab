/**
 * Textile FX RFQ v2 payloads, decimals, response validation and settlement
 * calls. `fetch` is injected; no request leaves the process.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { privateKeyToAccount } from "viem/accounts";
import { hashTypedData, recoverMessageAddress, recoverAddress, type Hex } from "viem";

import { assertSessionCalls, buildSessionCallAllowlist } from "@/lib/altana-policy";
import { CONTRACTS, TOKENS } from "@/lib/celo-config";
import {
  atomicToDecimal,
  buildRfqBody,
  buildSwapCalls,
  previewQuote,
  rateFromAmounts,
  requestFirmQuote,
  signTakerProof,
  takerControlText,
  takerControlTypedData,
  TextileError,
  validateFirmQuote,
  type TextileDeps,
} from "@/lib/textile-fx";

import { TESTER, WALLET } from "./helpers/chain-fakes";

const NOW = Date.parse("2026-11-30T12:00:00Z");

function fakeFetch(responses: Array<{ status: number; body: unknown } | Error>) {
  const calls: { url: string; init: RequestInit; body: Record<string, unknown> | null }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: init.body ? JSON.parse(String(init.body)) : null });
    const r = responses.shift();
    if (!r) throw new Error("unexpected fetch");
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

const deps = (f: TextileDeps["fetch"], apiKey: string | null = null): TextileDeps => ({ fetch: f, apiUrl: "https://textile.test/v2", apiKey, nowMs: () => NOW });

describe("Textile RFQ payload builder", () => {
  it("always sends includeAttribution: false and never builderCodes", () => {
    const b = buildRfqBody({ to: "cNGN", amountUsdtAtomic: "2500000" });
    assert.equal(b.includeAttribution, false);
    assert.equal("builderCodes" in b, false);
    assert.equal("settlementCapabilities" in b, false);
    assert.equal(b.chainId, 42220);
    assert.equal(b.sellToken, TOKENS.USDT.address);
    assert.equal(b.buyToken, TOKENS.cNGN.address);
    assert.equal(b.sellAmount, "2500000");
  });

  it("covers every Celo corridor with the right buy token", () => {
    for (const t of ["cNGN", "wARS", "wBRL", "wMXN", "wCOP", "IDRX"] as const) assert.equal(buildRfqBody({ to: t, amountUsdtAtomic: "1000000" }).buyToken, TOKENS[t].address);
  });

  it("refuses unsupported corridors and sub-$1 amounts", () => {
    assert.throws(() => buildRfqBody({ to: "USDC", amountUsdtAtomic: "1000000" }), TextileError);
    assert.throws(() => buildRfqBody({ to: "wBRL", amountUsdtAtomic: "999999" }), /at least 1 USD₮/);
  });

  it("formats 6, 18 and 2 decimal tokens exactly", () => {
    assert.equal(atomicToDecimal("7236832124", TOKENS.cNGN.decimals), "7236.832124");
    assert.equal(atomicToDecimal("27942531608955466119", TOKENS.wBRL.decimals), "27.942531608955466119");
    assert.equal(atomicToDecimal("27942531608955466119", TOKENS.wBRL.decimals, 4), "27.9425");
    assert.equal(atomicToDecimal("9209485", TOKENS.IDRX.decimals), "92094.85");
    assert.equal(atomicToDecimal("100", TOKENS.IDRX.decimals), "1");
    assert.equal(atomicToDecimal("0", 18), "0");
  });

  it("derives the human rate from quoted amounts (not from rateRay)", () => {
    assert.equal(rateFromAmounts("5000000", "7236832124", 6), "1447.366424");
    assert.equal(rateFromAmounts("5000000", "27942531608955466119", 18), "5.588506");
    assert.equal(rateFromAmounts("5000000", "9209485", 2), "18418.97");
  });
});

describe("previewQuote", () => {
  const preview = (buyAmount: string) => ({
    status: 200,
    body: { data: { status: "preview", sellAmount: "2500000", buyAmount, feeAmount: "499", takerPays: "2500000", rateRay: "1", routing: {} } },
  });

  it("posts the keyless preview (no Authorization even with a partner key) and attaches a Ripio link for LatAm", async () => {
    const f = fakeFetch([preview("13971265804477733059")]);
    const q = await previewQuote({ to: "wBRL", amountUsdtAtomic: "2500000", recipient: TESTER }, deps(f.fetch, "tx_live_secret"));
    assert.equal(f.calls[0].url, "https://textile.test/v2/rfq/preview");
    assert.equal(f.calls[0].body?.includeAttribution, false);
    assert.equal(new Headers(f.calls[0].init.headers).get("authorization"), null);
    assert.equal(q.status, "preview");
    assert.equal(q.buyAmount, "13971265804477733059");
    assert.equal(q.corridor.toDecimals, 18);
    assert.ok(q.ripioUrl?.startsWith("https://ramp.ripio.com/?country=BR&chain=42220&token=WBRL&amount=13&address="));
    assert.equal(q.source, "textile-rfq-v2-preview");
  });

  it("has no Ripio link for non-LatAm corridors or without an address", async () => {
    const a = await previewQuote({ to: "cNGN", amountUsdtAtomic: "2500000", recipient: TESTER }, deps(fakeFetch([preview("3618416062")]).fetch));
    assert.equal(a.ripioUrl, null);
    const b = await previewQuote({ to: "wARS", amountUsdtAtomic: "2500000" }, deps(fakeFetch([preview("3618416062000000000000")]).fetch));
    assert.equal(b.ripioUrl, null);
  });

  it("returns no_quote as a normal answer, never a made-up number", async () => {
    const f = fakeFetch([{ status: 200, body: { data: { status: "no_quote", reason: "no_makers_online", retryAfterMs: 4000 } } }]);
    const q = await previewQuote({ to: "wCOP", amountUsdtAtomic: "2500000" }, deps(f.fetch));
    assert.equal(q.status, "no_quote");
    assert.equal(q.buyAmount, null);
    assert.equal(q.rate, null);
    assert.equal(q.noQuoteReason, "no_makers_online");
    assert.equal(q.retryAfterMs, 4000);
  });

  it("maps outages to 502/503", async () => {
    await assert.rejects(() => previewQuote({ to: "wMXN", amountUsdtAtomic: "2500000" }, deps(fakeFetch([new Error("ECONNRESET")]).fetch)), (e: unknown) => e instanceof TextileError && e.status === 502);
    await assert.rejects(() => previewQuote({ to: "wMXN", amountUsdtAtomic: "2500000" }, deps(fakeFetch([{ status: 500, body: { error: { code: "internal" } } }]).fetch)), (e: unknown) => e instanceof TextileError && e.status === 502);
    await assert.rejects(() => previewQuote({ to: "wMXN", amountUsdtAtomic: "2500000" }, deps(fakeFetch([{ status: 429, body: { error: { code: "rate_limited" } } }]).fetch)), (e: unknown) => e instanceof TextileError && e.status === 503);
    await assert.rejects(() => previewQuote({ to: "wMXN", amountUsdtAtomic: "2500000" }, deps(fakeFetch([{ status: 200, body: { nope: true } }]).fetch)), /off-schema/);
  });
});

function firm(over: { spender?: string; route?: string; attributionSuffix?: string | null; approvalTo?: string; swapTo?: string; expiresInMs?: number; takerPays?: string } = {}) {
  const spender = over.spender ?? CONTRACTS.textileLimitOrderReactor;
  return {
    data: {
      rfqId: "rfq_1",
      claimToken: "rfqc_1",
      status: "quoted",
      ...(over.route ? { route: over.route } : {}),
      quote: {
        sellAmount: "2500000",
        buyAmount: "13971265804477733059",
        feeAmount: "499",
        takerPays: over.takerPays ?? "2500000",
        rateRay: "178902938000000000005419780",
        expiresAt: new Date(NOW + (over.expiresInMs ?? 50_000)).toISOString(),
        orderDeadline: new Date(NOW + 55_000).toISOString(),
        reactor: CONTRACTS.textileLimitOrderReactor,
        spender,
        taker: WALLET,
      },
      transactions: {
        approval: { to: over.approvalTo ?? TOKENS.USDT.address, data: "0x095ea7b3", value: "0", chainId: 42220 },
        swap: { to: over.swapTo ?? spender, data: "0x0d335884aabbcc", value: "0", chainId: 42220 },
      },
      ...(over.attributionSuffix !== undefined ? { attributionSuffix: over.attributionSuffix } : {}),
    },
  };
}

describe("firm quote validation and settlement calls", () => {
  const expect = { to: "wBRL" as const, taker: WALLET, sellAmount: BigInt(2_500_000), nowMs: NOW };

  it("accepts reactor and VaultOrderExecutor spenders", () => {
    assert.equal(validateFirmQuote(firm(), expect).spender, CONTRACTS.textileLimitOrderReactor);
    assert.equal(validateFirmQuote(firm({ spender: CONTRACTS.textileVaultOrderExecutor }), expect).spender, CONTRACTS.textileVaultOrderExecutor);
  });

  it("refuses unknown spenders, recall routes, extra tags, non-USD₮ approvals and short windows", () => {
    assert.throws(() => validateFirmQuote(firm({ spender: TESTER }), expect), /not an allowlisted Textile contract/);
    assert.throws(() => validateFirmQuote(firm({ swapTo: CONTRACTS.textileVaultOrderExecutor }), expect), /Swap target differs/);
    assert.throws(() => validateFirmQuote(firm({ route: "gmx-recall-v1" }), expect), /Unsupported Textile settlement route/);
    assert.throws(() => validateFirmQuote(firm({ attributionSuffix: "0xabcd" }), expect), /tagged the swap/);
    assert.throws(() => validateFirmQuote(firm({ approvalTo: TOKENS.USDC.address }), expect), /not for USD₮/);
    assert.throws(() => validateFirmQuote(firm({ expiresInMs: 2_000 }), expect), /expires too soon/);
    assert.throws(() => validateFirmQuote(firm({ takerPays: "2500001" }), expect), /exceeds/);
    assert.throws(() => validateFirmQuote({ data: { rfqId: "r", status: "no_quote", reason: "no_valid_quote" } }, expect), /no firm quote/);
  });

  it("builds approve(+reset) + swap calls that pass the session allowlist", () => {
    const q = validateFirmQuote(firm(), expect);
    const fresh = buildSwapCalls(q, BigInt(0));
    assert.equal(fresh.length, 2);
    const reset = buildSwapCalls(q, BigInt(10));
    assert.equal(reset.length, 3, "USD₮ needs approve(0) before a new nonzero approval");
    const covered = buildSwapCalls(q, BigInt(5_000_000));
    assert.equal(covered.length, 1);
    assert.equal(covered[0].to, CONTRACTS.textileLimitOrderReactor);
    for (const calls of [fresh, reset, covered]) assertSessionCalls(calls, buildSessionCallAllowlist());
  });

  it("keyless firm request signs a TakerControl proof only when Textile asks", async () => {
    const f = fakeFetch([
      { status: 401, body: { error: { code: "unauthorized", message: "proof", details: { reason: "proof_of_control_required" } } } },
      { status: 200, body: firm() },
    ]);
    let signed = 0;
    const q = await requestFirmQuote(
      { to: "wBRL", amountUsdtAtomic: "2500000", taker: WALLET, signProof: async () => (signed++, { nonce: `0x${"11".repeat(32)}`, issuedAt: NOW, signature: "0x1234" }) },
      deps(f.fetch),
    );
    assert.equal(q.rfqId, "rfq_1");
    assert.equal(signed, 1);
    assert.equal(f.calls[0].body?.takerProof, undefined);
    assert.ok(f.calls[1].body?.takerProof);
    assert.equal(f.calls[1].body?.includeAttribution, false);
  });

  it("keyed firm request sends the bearer key and no proof", async () => {
    const f = fakeFetch([{ status: 200, body: firm() }]);
    await requestFirmQuote({ to: "wBRL", amountUsdtAtomic: "2500000", taker: WALLET }, deps(f.fetch, "tx_live_k"));
    assert.equal(new Headers(f.calls[0].init.headers).get("authorization"), "Bearer tx_live_k");
    assert.equal(f.calls[0].body?.takerProof, undefined);
  });

  it("refuses a firm request with neither key nor proof signer", async () => {
    await assert.rejects(() => requestFirmQuote({ to: "wBRL", amountUsdtAtomic: "2500000", taker: WALLET }, deps(fakeFetch([]).fetch)), (e: unknown) => e instanceof TextileError && e.code === "CONFIG_REQUIRED");
  });
});

describe("TakerControl proof", () => {
  const account = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex);
  const signer = { address: account.address, signTypedData: (td: ReturnType<typeof takerControlTypedData>) => account.signTypedData(td), signMessage: (m: string) => account.signMessage({ message: m }) };

  it("EIP-712 proof recovers to the taker", async () => {
    const p = await signTakerProof(signer, "eip712", NOW);
    const digest = hashTypedData(takerControlTypedData(account.address, p.nonce, p.issuedAt));
    assert.equal(await recoverAddress({ hash: digest, signature: p.signature }), account.address);
    assert.equal(p.scheme, undefined);
  });

  it("eip191 proof uses the documented text byte for byte", async () => {
    const p = await signTakerProof(signer, "eip191", NOW);
    assert.equal(p.scheme, "eip191");
    const text = takerControlText(account.address, p.nonce, p.issuedAt);
    assert.ok(text.startsWith("Textile Taker Control\nVersion: 1\n\nSign to prove you control this wallet so Textile can request a firm\nquote for it."));
    assert.ok(text.includes(`Wallet: ${account.address.toLowerCase()}\nChain: 42220\n`));
    assert.equal(await recoverMessageAddress({ message: text, signature: p.signature }), account.address);
  });
});
