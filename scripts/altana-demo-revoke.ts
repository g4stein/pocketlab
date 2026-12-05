/**
 * Altana track demo on the entry's agent wallet, using a THROWAWAY session key.
 * The live payout session is never touched. OWNER-ONLY (local): needs
 * AGENT_PRIVATE_KEY and AGENT_WALLET_ADDRESS in .env.local.
 *
 *   npm run altana:demo-revoke                         # quote the demo grant (nothing sent)
 *   npm run altana:demo-revoke -- grant --send         # 1 tx  (~0.3 CELO)
 *   npm run altana:demo-revoke -- use --send           # 1 tx  (0.001 USD₮ to the wallet itself, tagged)
 *   npm run altana:demo-revoke -- overcap              # refused before sending (spend cap)
 *   npm run altana:demo-revoke -- offlist              # refused before sending (allowlist)
 *   npm run altana:demo-revoke -- quote-revoke         # nothing sent
 *   npm run altana:demo-revoke -- revoke --send        # 1 tx  (~0.15 CELO)
 *   npm run altana:demo-revoke -- after                # refused before sending (key revoked)
 *
 * The three sending steps (grant, use, revoke) are dry runs without --send.
 *
 * The demo key is generated once into .data/altana-demo/ (git-ignored). Each
 * refused step asks the relay for a quote only; if a quote unexpectedly
 * succeeds the script stops and sends nothing.
 *
 * Demo session: USD₮ only, 0.02 USD₮/day, 1 CELO/day for relay fees, 24 h,
 * `register: false` (account-only, so no Keystore registration fee).
 */
import "./_env";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CELO,
  NATIVE_TOKEN,
  accountHasKey,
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
import { createPublicClient, encodeFunctionData, erc20Abi, formatUnits, getAddress, http, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hasFlag, requireEnv } from "./_env";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN, TOKENS, assertAttributionTag, celoscanTxUrl } from "@/lib/celo-config";

const DIR = path.resolve(process.cwd(), ".data", "altana-demo");
const CAP_USDT = BigInt(20000); // 0.02 USD₮ per day
const FEE_CAP_CELO = BigInt("1000000000000000000"); // 1 CELO per day for relay fees
const USE_AMOUNT = BigInt(1000); // 0.001 USD₮
const OVERCAP_AMOUNT = BigInt(50000); // 0.05 USD₮ > cap
/** Steps that broadcast a transaction; every other step only quotes. */
const SENDING_STEPS = new Set(["grant", "use", "revoke"]);

const tag = assertAttributionTag(CELO_ATTRIBUTION_TAG);
const client = createClient({ chains: [CELO], appCode: tag, agentIdentity: false });
const pub = createPublicClient({ chain: CELO_CHAIN, transport: http(process.env.CELO_RPC_URL || "https://forno.celo.org") });

function admin() {
  const key = requireEnv("AGENT_PRIVATE_KEY") as Hex;
  const expected = getAddress(requireEnv("AGENT_WALLET_ADDRESS"));
  const address = privateKeyToAccount(key).address;
  if (address !== expected) throw new Error(`AGENT_PRIVATE_KEY controls ${address}, not AGENT_WALLET_ADDRESS ${expected}`);
  return { wallet: { address }, signer: signerFromPrivateKey(key) };
}

function demoKey(): Hex {
  const f = path.join(DIR, "session.key");
  if (existsSync(f)) return readFileSync(f, "utf8").trim() as Hex;
  mkdirSync(DIR, { recursive: true });
  const k = generatePrivateKey();
  writeFileSync(f, k, { mode: 0o600 });
  return k;
}

function demoSession(): Session {
  const f = path.join(DIR, "session.json");
  if (!existsSync(f)) throw new Error("No demo session yet. Run the `grant` step first.");
  return deserializeSession(JSON.parse(readFileSync(f, "utf8")), signerFromPrivateKey(demoKey()));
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
    register: false,
  };
}

/** Ask the relay for a quote only; report the refusal, never send. */
async function expectRefused(label: string, calls: Call[]) {
  try {
    await client.quoteExecute({ session: demoSession(), calls, feeToken: NATIVE_TOKEN });
  } catch (err) {
    const code = isAltanaError(err) ? (err as { code?: string }).code : "error";
    console.log(`${label}: REFUSED before sending (${code})`);
    console.log(`   ${(err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 300)}`);
    return;
  }
  console.log(`${label}: the relay quoted it. Not sending. Investigate before continuing.`);
  process.exitCode = 2;
}

async function main() {
  const step = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "quote";
  const { wallet, signer } = admin();
  console.log(`Wallet     ${wallet.address}\nDemo key   ${privateKeyToAccount(demoKey()).address}\nStep       ${step}\n`);
  if (SENDING_STEPS.has(step) && !hasFlag("send")) {
    console.log(`Dry run: "${step}" sends a Celo mainnet transaction. Nothing was sent. Re-run with --send.`);
    return;
  }

  switch (step) {
    case "quote": {
      const q = await client.quoteGrantSession(grantArgs());
      for (const l of q.lines) console.log(" ", formatQuoteLine(l, CELO));
      for (const b of q.balances) {
        console.log(`  ${b.symbol}: have ${formatUnits(b.balance, b.decimals)}, need ${formatUnits(b.needed, b.decimals)} -> ${b.sufficient ? "OK" : "INSUFFICIENT"}`);
      }
      console.log("  complete:", q.complete);
      break;
    }
    case "grant": {
      const r = await client.grantSession(grantArgs());
      if (r.status !== "granted") throw new Error(`Grant failed: ${JSON.stringify(r.legs.map((l) => l.reason))}`);
      writeFileSync(path.join(DIR, "session.json"), JSON.stringify({ ...serializeSession(r), keyHash: r.keyHash, grantTx: r.transactionHash }), { mode: 0o600 });
      console.log(`Granted    ${r.transactionHash ? celoscanTxUrl(r.transactionHash) : "(no hash)"}`);
      break;
    }
    case "use": {
      const s = demoSession();
      const res = await client.execute({ session: s, calls: [transfer(TOKENS.USDT.address, s.walletAddress, USE_AMOUNT)], feeToken: NATIVE_TOKEN });
      console.log(`Use        0.001 USD₮ to self (inside the 0.02 cap): ${res.status}`);
      if (res.transactionHash) {
        await pub.waitForTransactionReceipt({ hash: res.transactionHash });
        const intents = await verifyIntents({ client: pub, hash: res.transactionHash });
        console.log(`           ${celoscanTxUrl(res.transactionHash)}`);
        console.log(`           tag: ${intents?.map((i) => i.attribution?.codes.join(",")).join(" | ") ?? "none"}`);
      }
      break;
    }
    case "overcap": {
      const s = demoSession();
      await expectRefused("Over cap   0.05 USD₮ > 0.02/day", [transfer(TOKENS.USDT.address, s.walletAddress, OVERCAP_AMOUNT)]);
      break;
    }
    case "offlist": {
      const s = demoSession();
      await expectRefused("Off list   cNGN contract is not allowed", [transfer(TOKENS.cNGN.address, s.walletAddress, BigInt(0))]);
      break;
    }
    case "quote-revoke": {
      const q = await client.quoteRevokeSession({ wallet, signer, session: demoSession(), feeToken: NATIVE_TOKEN });
      for (const l of q.lines) console.log(" ", formatQuoteLine(l, CELO));
      console.log("  complete:", q.complete);
      break;
    }
    case "revoke": {
      const s = demoSession();
      const r = await client.revokeSession({ wallet, signer, session: s, feeToken: NATIVE_TOKEN });
      const hash = (r as { transactionHash?: Hex }).transactionHash;
      console.log(`Revoked    ${r.status} ${hash ? celoscanTxUrl(hash) : ""}`);
      if (hash) await pub.waitForTransactionReceipt({ hash });
      const stored = JSON.parse(readFileSync(path.join(DIR, "session.json"), "utf8"));
      console.log(`On-chain   demo key still on account: ${await accountHasKey(pub as unknown as PublicClient, wallet.address, stored.keyHash)}`);
      break;
    }
    case "after": {
      const s = demoSession();
      await expectRefused("After      0.001 USD₮ with the revoked key", [transfer(TOKENS.USDT.address, s.walletAddress, USE_AMOUNT)]);
      break;
    }
    default:
      throw new Error(`Unknown step "${step}"`);
  }
}

main().catch((err) => {
  console.error(isAltanaError(err) ? `${(err as { code?: string }).code}: ${err.message}` : err);
  process.exit(1);
});
