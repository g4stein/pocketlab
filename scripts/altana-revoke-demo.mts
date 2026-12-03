/**
 * Altana track demo: a throwaway session key is granted, used, blocked by its
 * cap and allowlist, revoked in one transaction, then stopped.
 * The main PocketLab session (scripts/altana-setup.mts) is not touched.
 *
 *   npx tsx scripts/altana-revoke-demo.mts quote     # cost of the grant (nothing sent)
 *   npx tsx scripts/altana-revoke-demo.mts grant     # 1 tx
 *   npx tsx scripts/altana-revoke-demo.mts use       # 1 tx: 0.001 USD₮ to self, inside the cap
 *   npx tsx scripts/altana-revoke-demo.mts overcap   # 0.05 USD₮ > 0.02 cap: refused, nothing sent
 *   npx tsx scripts/altana-revoke-demo.mts offlist   # cNGN is not on the allowlist: refused, nothing sent
 *   npx tsx scripts/altana-revoke-demo.mts quote-revoke
 *   npx tsx scripts/altana-revoke-demo.mts revoke    # 1 tx
 *   npx tsx scripts/altana-revoke-demo.mts after     # the revoked key is refused, nothing sent
 *
 * Blocked attempts are checked with quoteExecute first; if a quote unexpectedly
 * succeeds, the script stops instead of sending.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CELO,
  NATIVE_TOKEN,
  createClient,
  deserializeSession,
  formatQuoteLine,
  isAltanaError,
  serializeSession,
  signerFromPrivateKey,
  type Call,
  type Session,
} from "@altananetwork/sdk";
import { verifyIntents } from "@celo/attribution-tags";
import { createPublicClient, encodeFunctionData, erc20Abi, formatUnits, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN, TOKENS, assertAttributionTag, celoscanTxUrl } from "../src/lib/celo-config";

const DIR = process.env.ALTANA_DEMO_DIR ?? "/projects/sandbox/.secrets/altana-demo";
const SELF_SESSION_FILE = process.env.SELF_SESSION_FILE ?? "/projects/sandbox/.secrets/self/session.json";
const CAP_USDT = BigInt(20000); // 0.02 USD₮ per day
const FEE_CAP_CELO = BigInt("1000000000000000000"); // 1 CELO per day for relay fees

const tag = assertAttributionTag(CELO_ATTRIBUTION_TAG);
const client = createClient({ chains: [CELO], appCode: tag, agentIdentity: false });
const pub = createPublicClient({ chain: CELO_CHAIN, transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org") });
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

function admin() {
  const key = (process.env.AGENT_PRIVATE_KEY ?? JSON.parse(readFileSync(SELF_SESSION_FILE, "utf8")).secrets.agentPrivateKey) as Hex;
  return { wallet: { address: privateKeyToAccount(key).address }, signer: signerFromPrivateKey(key) };
}

function demoKey(): Hex {
  const f = path.join(DIR, "session.key");
  if (existsSync(f)) return readFileSync(f, "utf8").trim() as Hex;
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const k = generatePrivateKey();
  writeFileSync(f, k, { mode: 0o600 });
  return k;
}

function loadDemoSession(): Session {
  const stored = JSON.parse(readFileSync(path.join(DIR, "session.json"), "utf8"));
  return deserializeSession(stored, signerFromPrivateKey(demoKey()));
}

const transfer = (token: Hex, to: Hex, amount: bigint): Call => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
});

function grantArgs() {
  const { wallet, signer } = admin();
  return {
    wallet,
    signer,
    permissions: {
      calls: [{ to: TOKENS.USDT.address }],
      spend: [{ token: TOKENS.USDT.address, limit: CAP_USDT, period: "day" as const }],
    },
    expiry: Math.floor(Date.now() / 1000) + 24 * 3600,
    sessionSigner: signerFromPrivateKey(demoKey()),
    feeToken: NATIVE_TOKEN,
    feeSpendLimit: FEE_CAP_CELO,
    register: false, // account-only session: no Keystore fee for this throwaway key
  };
}

async function printTag(hash: Hex) {
  await pub.waitForTransactionReceipt({ hash });
  const intents = await verifyIntents({ client: pub, hash });
  console.log("tx:", celoscanTxUrl(hash));
  console.log("tag:", json(intents?.map((i) => ({ sender: i.sender, codes: i.attribution?.codes }))));
}

/** Expect the relay to refuse; never send if it does not. */
async function expectRefused(label: string, calls: Call[]) {
  const session = loadDemoSession();
  try {
    await client.quoteExecute({ session, calls, feeToken: NATIVE_TOKEN });
  } catch (err) {
    const code = isAltanaError(err) ? (err as { code?: string }).code : undefined;
    console.log(`${label}: REFUSED before sending (${code ?? "error"})`);
    console.log("  ", (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 300));
    return;
  }
  console.log(`${label}: quote unexpectedly succeeded. Not sending. Investigate.`);
  process.exitCode = 2;
}

async function main() {
  const step = process.argv[2] ?? "quote";
  const { wallet } = admin();
  console.log("wallet:", wallet.address, "| demo session key:", privateKeyToAccount(demoKey()).address);

  if (step === "quote") {
    const q = await client.quoteGrantSession(grantArgs());
    for (const l of q.lines) console.log(" ", formatQuoteLine(l, CELO));
    for (const b of q.balances)
      console.log(`  ${b.symbol}: have ${formatUnits(b.balance, b.decimals)}, need ${formatUnits(b.needed, b.decimals)} -> ${b.sufficient ? "OK" : "INSUFFICIENT"}`);
    console.log("  complete:", q.complete);
  } else if (step === "grant") {
    const r = await client.grantSession(grantArgs());
    console.log("status:", r.status, "| legs:", json(r.legs.map((l) => ({ kind: l.kind, status: l.status, reason: l.reason }))));
    if (r.status !== "granted") throw new Error("grant failed");
    writeFileSync(path.join(DIR, "session.json"), json({ ...serializeSession(r), keyHash: r.keyHash, grantTx: r.transactionHash }), { mode: 0o600 });
    if (r.transactionHash) console.log("grant tx:", celoscanTxUrl(r.transactionHash));
  } else if (step === "use") {
    const session = loadDemoSession();
    const res = await client.execute({ session, calls: [transfer(TOKENS.USDT.address, session.walletAddress, BigInt(1000))], feeToken: NATIVE_TOKEN });
    console.log("use (0.001 USD₮ to self, inside the 0.02 cap):", res.status);
    if (res.transactionHash) await printTag(res.transactionHash);
  } else if (step === "overcap") {
    const s = loadDemoSession();
    await expectRefused("over cap (0.05 USD₮ > 0.02/day)", [transfer(TOKENS.USDT.address, s.walletAddress, BigInt(50000))]);
  } else if (step === "offlist") {
    const s = loadDemoSession();
    await expectRefused("off allowlist (cNGN contract)", [transfer(TOKENS.cNGN.address, s.walletAddress, BigInt(0))]);
  } else if (step === "quote-revoke") {
    const { signer } = admin();
    const q = await client.quoteRevokeSession({ wallet, signer, session: loadDemoSession(), feeToken: NATIVE_TOKEN });
    for (const l of q.lines) console.log(" ", formatQuoteLine(l, CELO));
    console.log("  complete:", q.complete);
  } else if (step === "revoke") {
    const { signer } = admin();
    const r = await client.revokeSession({ wallet, signer, session: loadDemoSession(), feeToken: NATIVE_TOKEN });
    console.log("revoke status:", r.status, "| statusCode:", r.statusCode);
    const hash = (r as { transactionHash?: Hex }).transactionHash;
    if (hash) console.log("revoke tx:", celoscanTxUrl(hash));
  } else if (step === "after") {
    const s = loadDemoSession();
    await expectRefused("after revoke (0.001 USD₮, inside the old cap)", [transfer(TOKENS.USDT.address, s.walletAddress, BigInt(1000))]);
  } else {
    throw new Error(`unknown step ${step}`);
  }
}

main().catch((err) => {
  console.error(isAltanaError(err) ? `${(err as { code?: string }).code}: ${err.message}` : err);
  process.exit(1);
});
