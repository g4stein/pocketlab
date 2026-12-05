/**
 * Repo rules that used to be prose in the docs and steering file. Static
 * checks plus one runtime guard; no network.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { generatePrivateKey } from "viem/accounts";

import { AltanaConfigError, getAltanaAdminClient } from "@/lib/altana";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

describe("Altana admin key", () => {
  it("never runs on Vercel", () => {
    assert.throws(() => getAltanaAdminClient(generatePrivateKey(), env({ VERCEL: "1" })), AltanaConfigError);
  });
});

describe("owner scripts that can move funds", () => {
  /** Calls that sign, pay or send on Celo mainnet. */
  const SENDS = [
    /\bgetAltanaAdminClient\(/,
    /\bsettleTextilePayout\(/,
    /\brunOverCapProbe\(/,
    /\.(execute|grantSession|revokeSession|sendTransaction|writeContract)\(/,
    /\bwrapFetchWithPayment\(/,
    /\bfetchWithX402\(/,
  ];
  const scripts = readdirSync(path.join(ROOT, "scripts")).filter((f) => f.endsWith(".ts") && !f.startsWith("_"));

  it("x402-buy-order.ts: --accept (which pays the tester) is a dry run without --send", () => {
    const src = read("scripts/x402-buy-order.ts");
    const body = src.slice(src.indexOf("async function accept("), src.indexOf("run(async"));
    assert.ok(/if \(!hasFlag\("send"\)\)[\s\S]*?return;/.test(body) && body.indexOf('hasFlag("send")') < body.indexOf("await fetch("), "--accept must check --send before it POSTs");
  });

  it("altana-demo-revoke.ts: grant, use and revoke are dry runs without --send", () => {
    const src = read("scripts/altana-demo-revoke.ts");
    assert.match(src, /SENDING_STEPS = new Set\(\["grant", "use", "revoke"\]\)/);
    assert.ok(src.indexOf('!hasFlag("send")') < src.indexOf("switch (step)"), "the --send check runs before any step");
  });

  it("finds the money-moving scripts (guards this test against a silent no-op)", () => {
    const moving = scripts.filter((f) => SENDS.some((r) => r.test(read(`scripts/${f}`))));
    assert.ok(moving.length >= 6, `only ${moving.length} matched: ${moving.join(", ")}`);
  });

  for (const f of scripts) {
    const src = read(`scripts/${f}`);
    if (!SENDS.some((r) => r.test(src))) continue;
    it(`${f} is a dry run unless --send / --pay is given`, () => {
      const gated = /hasFlag\("(send|pay)"\)/.test(src);
      assert.ok(gated, `${f} can move funds but has no --send/--pay (or quote-by-default) gate`);
    });
  }
});

describe("docs stay in sync with the repo", () => {
  const scriptsInPackage = new Set(Object.keys(JSON.parse(read("package.json")).scripts as Record<string, string>));
  const docs = ["README.md", ...readdirSync(path.join(ROOT, "docs")).map((f) => `docs/${f}`), ".kiro/steering/pocketlab-context.md"].filter(
    (f) => f.endsWith(".md") && existsSync(path.join(ROOT, f)),
  );

  for (const doc of docs) {
    const text = read(doc);
    it(`${doc}: every \`npm run\` command exists in package.json`, () => {
      const missing = [...text.matchAll(/npm run ([a-z0-9][\w:-]*)/g)].map((m) => m[1]).filter((s) => !scriptsInPackage.has(s));
      assert.deepEqual([...new Set(missing)], []);
    });
    it(`${doc}: every relative link resolves`, () => {
      const broken = [...text.matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)]
        .map((m) => m[1])
        .filter((href) => !/^[a-z]+:/i.test(href))
        .filter((href) => !existsSync(path.resolve(ROOT, path.dirname(doc), href)));
      assert.deepEqual(broken, []);
    });
  }
});
