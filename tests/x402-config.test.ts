import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BUILDER_CODE } from "@x402/extensions/builder-code";

import { CELO_CAIP2, TOKENS, X402_ASSETS } from "@/lib/celo-config";
import { DEFAULT_ORDER_PRICE_ATOMIC, DEFAULT_UNLOCK_PRICE_ATOMIC, readX402Prices, readX402SellerConfig } from "@/lib/server/x402-env";
import { buildAcceptedOffers, buildRouteConfig } from "@/lib/x402-celo";

/** Next.js types NODE_ENV as required on ProcessEnv; tests pass partial envs. */
const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

const PAY_TO = "0x000000000000000000000000000000000000dEaD";

type Offer = { scheme: string; network: string; payTo: unknown; price: unknown; maxTimeoutSeconds?: number };

describe("x402 Celo seller config", () => {
  const offers = buildAcceptedOffers("2000000", PAY_TO) as Offer[];

  it("offers USD₮ first, then USDC and USA₮, all exact on eip155:42220", () => {
    assert.deepEqual(
      offers.map((o) => (o.price as { asset: string }).asset),
      [TOKENS.USDT.address, TOKENS.USDC.address, TOKENS.USAT.address],
    );
    for (const o of offers) {
      assert.equal(o.scheme, "exact");
      assert.equal(o.network, CELO_CAIP2);
      assert.equal(o.network, "eip155:42220");
      assert.equal(o.payTo, PAY_TO);
    }
  });

  it("uses explicit asset + atomic amount + EIP-712 domain, never '$' shorthand", () => {
    for (const o of offers) {
      assert.equal(typeof o.price, "object", "price must be an AssetAmount, not Money");
      const p = o.price as { asset: string; amount: string; extra: { name: string; version: string } };
      assert.match(p.amount, /^\d+$/);
      assert.equal(p.amount, "2000000");
      assert.ok(!JSON.stringify(o).includes("$"), "no $ shorthand anywhere in the offer");
      assert.ok(p.extra.name && p.extra.version);
    }
    const byAsset = Object.fromEntries(offers.map((o) => { const p = o.price as { asset: string; extra: unknown }; return [p.asset, p.extra]; }));
    assert.deepEqual(byAsset[TOKENS.USDT.address], { name: "Tether USD", version: "1" });
    assert.deepEqual(byAsset[TOKENS.USDC.address], { name: "USDC", version: "2" });
    assert.deepEqual(byAsset[TOKENS.USAT.address], { name: "Tether America USD", version: "1" });
  });

  it("never offers IDRX (not on the Celo facilitator)", () => {
    const assets = offers.map((o) => (o.price as { asset: string }).asset.toLowerCase());
    assert.ok(!assets.includes(TOKENS.IDRX.address.toLowerCase()));
    assert.ok(!X402_ASSETS.some((a) => a.address.toLowerCase() === TOKENS.IDRX.address.toLowerCase()));
    assert.equal(TOKENS.IDRX.x402, null);
  });

  it("attaches the builder-code extension with app code celo_66e4368ef8c6", () => {
    const route = buildRouteConfig("order", "2000000", PAY_TO);
    const ext = route.extensions?.[BUILDER_CODE] as { info: { a?: string } } | undefined;
    assert.ok(ext, "builder-code extension declared");
    assert.equal(ext.info.a, "celo_66e4368ef8c6");
    assert.equal((route.accepts as Offer[]).length, 3);
  });

  it("rejects bad prices and payTo values", () => {
    assert.throws(() => buildAcceptedOffers("$0.01", PAY_TO));
    assert.throws(() => buildAcceptedOffers("0", PAY_TO));
    assert.throws(() => buildAcceptedOffers("1.5", PAY_TO));
    assert.throws(() => buildAcceptedOffers("1000", "not-an-address"));
  });

  it("reads prices from env with 2.00 / 0.25 defaults and refuses junk", () => {
    assert.deepEqual(readX402Prices(env({})), { orderAtomic: DEFAULT_ORDER_PRICE_ATOMIC, unlockAtomic: DEFAULT_UNLOCK_PRICE_ATOMIC });
    assert.equal(DEFAULT_ORDER_PRICE_ATOMIC, "2000000");
    assert.equal(DEFAULT_UNLOCK_PRICE_ATOMIC, "250000");
    assert.deepEqual(readX402Prices(env({ X402_ORDER_PRICE_ATOMIC: "3000000" })).orderAtomic, "3000000");
    assert.throws(() => readX402Prices(env({ X402_ORDER_PRICE_ATOMIC: "$2" })));
    assert.throws(() => readX402Prices(env({ X402_UNLOCK_PRICE_ATOMIC: "0" })));
  });

  it("is CONFIG_REQUIRED without X402_API_KEY or PAYTO_ADDRESS (names only, no values)", () => {
    assert.deepEqual(readX402SellerConfig(env({})), { ok: false, missing: ["X402_API_KEY", "PAYTO_ADDRESS"] });
    assert.deepEqual(readX402SellerConfig(env({ X402_API_KEY: "k" })), { ok: false, missing: ["PAYTO_ADDRESS"] });
    const ok = readX402SellerConfig(env({ X402_API_KEY: "k", PAYTO_ADDRESS: PAY_TO }));
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.facilitatorUrl, "https://api.x402.celo.org");
  });
});
