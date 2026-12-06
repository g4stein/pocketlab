/** Buyer wallet helpers for /order: wallet-app links, approval methods, redirect safety. No network. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { FEATURED_WALLETS, WALLETCONNECT_PROJECT_ID } from "@/lib/celo-config";
import { needsWalletApproval, walletAppLinks, walletRedirectLink } from "@/lib/wallet-links";

const read = (f: string) => readFileSync(path.resolve(process.cwd(), f), "utf8");

describe("open PocketLab inside a wallet app", () => {
  it("keeps the path and the pre-filled order query", () => {
    const url = "https://pocketlab-eight.vercel.app/order?url=https%3A%2F%2Fapp.example&task=Sign%20up";
    const [mm, trust] = walletAppLinks(url);
    assert.equal(mm.href, "https://metamask.app.link/dapp/pocketlab-eight.vercel.app/order?url=https%3A%2F%2Fapp.example&task=Sign%20up");
    assert.equal(new URL(trust.href).searchParams.get("url"), url);
    assert.equal(new URL(trust.href).hostname, "link.trustwallet.com");
  });

  it("offers nothing for non-https pages (localhost, bad input)", () => {
    assert.deepEqual(walletAppLinks("http://localhost:3000/order"), []);
    assert.deepEqual(walletAppLinks("not a url"), []);
  });
});

describe("wallet approvals over WalletConnect", () => {
  it("signatures and network changes need the person in the wallet app; reads do not", () => {
    for (const m of ["eth_signTypedData_v4", "personal_sign", "wallet_switchEthereumChain"]) assert.equal(needsWalletApproval(m), true, m);
    for (const m of ["eth_call", "eth_chainId", "eth_accounts", "eth_getBalance"]) assert.equal(needsWalletApproval(m), false, m);
  });

  it("brings the wallet app forward only through an app scheme or https, never javascript: or http:", () => {
    assert.equal(walletRedirectLink({ native: "trust://", universal: "https://link.trustwallet.com" }), "trust://");
    assert.equal(walletRedirectLink({ universal: "https://metamask.app.link" }), "https://metamask.app.link");
    assert.equal(walletRedirectLink({ native: "javascript:alert(1)" }), null);
    assert.equal(walletRedirectLink({ native: "http://evil.example" }), null);
    assert.equal(walletRedirectLink(undefined), null);
  });
});

describe("WalletConnect setup", () => {
  it("has a project id and features Trust Wallet and MetaMask", () => {
    assert.match(WALLETCONNECT_PROJECT_ID, /^[0-9a-f]{32}$/);
    assert.equal(Object.keys(FEATURED_WALLETS).sort().join(","), "metamask,trust");
  });

  it("asks for Celo mainnet only and keeps the library out of other pages", () => {
    const wc = read("src/lib/client/walletconnect.ts");
    assert.match(wc, /optionalChains: \[CELO_ID\]/);
    assert.ok(!/\bchains: \[(?!CELO_ID)/.test(wc), "no other chain");
    assert.match(wc, /await import\("@walletconnect\/ethereum-provider"\)|import\("@walletconnect\/ethereum-provider"\)/);
    assert.ok(!/^import .*@walletconnect\/ethereum-provider/m.test(wc.replace(/^import type .*$/gm, "")), "only a lazy import");
    for (const f of ["src/app/layout.tsx", "src/components/home/Home.tsx", "src/components/tester/TesterDesk.tsx", "src/components/verify/Evidence.tsx"]) {
      assert.ok(!read(f).includes("walletconnect"), `${f} must not load WalletConnect`);
    }
  });

  it("the first unlock asks for one approval (payment), not a login signature first", () => {
    assert.match(read("src/components/order/BuyerPanel.tsx"), /unlockedOnchain \|\| closed \? await buyerHeaders\(address, "unlock", orderId\) : undefined/);
  });
});
