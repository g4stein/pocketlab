/**
 * Altana smart agentic wallet setup for PocketLab (Celo mainnet).
 *
 *   npx tsx scripts/altana-setup.mts            # QUOTE ONLY: signs nothing, sends nothing
 *   npx tsx scripts/altana-setup.mts --provision  # off-chain relay registration (free), then quote
 *   npx tsx scripts/altana-setup.mts --grant      # sends the grant (first tagged mainnet tx)
 *
 * Keys (never committed; the default paths are outside the repo):
 *   Admin key:   AGENT_PRIVATE_KEY, else `secrets.agentPrivateKey` in SELF_SESSION_FILE
 *                (the Self Agent ID #252 key, so wallet = 0xA52e…ea4e).
 *   Session key: ALTANA_SESSION_PRIVATE_KEY, else ALTANA_SECRETS_DIR/session.key
 *                (generated once and saved with mode 0600).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CELO,
  NATIVE_TOKEN,
  createClient,
  formatQuoteLine,
  serializeSession,
  signerFromPrivateKey,
  type SessionPermissions,
} from "@altananetwork/sdk";
import { verifyTx } from "@celo/attribution-tags";
import { createPublicClient, formatUnits, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  CELO_ATTRIBUTION_TAG,
  CELO_CHAIN,
  CONTRACTS,
  TOKENS,
  assertAttributionTag,
  celoscanTxUrl,
} from "../src/lib/celo-config";

const SECRETS_DIR = process.env.ALTANA_SECRETS_DIR ?? "/projects/sandbox/.secrets/altana";
const SELF_SESSION_FILE =
  process.env.SELF_SESSION_FILE ?? "/projects/sandbox/.secrets/self/session.json";
const RPC_URL = process.env.CELO_RPC_URL ?? "https://forno.celo.org";

/* ---------------------------- session policy ----------------------------- */
/** Textile's minimum USD₮ sell in every Celo corridor is 1 USD₮ (GET /v2/rfq/levels), so leave room above it. */
const SPEND_CAP_USDT = BigInt(process.env.ALTANA_SESSION_SPEND_CAP_USDT ?? "3000000"); // 3 USD₮
const SPEND_PERIOD = (process.env.ALTANA_SESSION_SPEND_PERIOD ?? "day") as "day";
/**
 * Each newly registered session key costs a ~$0.55 Keystore fee, so this one
 * session must last the whole hackathon and judging (winners announced 11 Dec).
 */
const EXPIRES_AT = process.env.ALTANA_SESSION_EXPIRES_AT ?? "2026-12-14T14:00:00Z";
/**
 * Daily cap on CELO for relay fees. A plain session transfer was quoted at
 * ~0.32 CELO, so 3 CELO/day allows roughly 9 transactions.
 */
const FEE_CAP_CELO = BigInt("3000000000000000000"); // 3 CELO

const permissions: SessionPermissions = {
  calls: [
    { to: TOKENS.USDT.address }, // USD₮ payouts / approvals
    { to: CONTRACTS.textileLimitOrderReactor }, // Textile FX swaps
    { to: CONTRACTS.permit2 }, // x402 permit2 rail
    { to: CONTRACTS.erc8004IdentityRegistry }, // agent identity updates
    // Local-stablecoin payouts after a Textile swap (ERC-20 transfer / approve).
    { to: TOKENS.cNGN.address },
    { to: TOKENS.IDRX.address },
    { to: TOKENS.wARS.address },
    { to: TOKENS.wBRL.address },
    { to: TOKENS.wMXN.address },
    { to: TOKENS.wCOP.address },
  ],
  // Each ERC-20 the session sends needs its own spend limit, or the account reverts
  // with NoSpendPermissions. Local caps are ~3 USD₮/day at Textile rates read 2026-12-03.
  spend: [
    { token: TOKENS.USDT.address, limit: SPEND_CAP_USDT, period: SPEND_PERIOD },
    { token: TOKENS.cNGN.address, limit: BigInt("4500000000"), period: "day" }, // 4,500 cNGN (6 dp)
    { token: TOKENS.IDRX.address, limit: BigInt("5600000"), period: "day" }, // 56,000 IDRX (2 dp)
    { token: TOKENS.wARS.address, limit: BigInt("5300000000000000000000"), period: "day" }, // 5,300 wARS
    { token: TOKENS.wBRL.address, limit: BigInt("17000000000000000000"), period: "day" }, // 17 wBRL
    { token: TOKENS.wMXN.address, limit: BigInt("60000000000000000000"), period: "day" }, // 60 wMXN
    { token: TOKENS.wCOP.address, limit: BigInt("10500000000000000000000"), period: "day" }, // 10,500 wCOP
  ],
};

/** ERC-8004 record Altana registers after the first admin action (otherwise "Altana Agent"). */
const AGENT_IDENTITY = {
  name: "PocketLab",
  description:
    "Real-device mobile QA agent on Celo: developer agents order a test over x402, verified human testers record it and get paid in USD₮ or local stablecoins.",
  endpoint: "https://github.com/g4stein/pocketlab",
};

/* --------------------------------- keys ---------------------------------- */
function loadAdminKey(): Hex {
  if (process.env.AGENT_PRIVATE_KEY) return process.env.AGENT_PRIVATE_KEY as Hex;
  const s = JSON.parse(readFileSync(SELF_SESSION_FILE, "utf8"));
  const key = s?.secrets?.agentPrivateKey;
  if (!key) throw new Error(`No AGENT_PRIVATE_KEY and no key in ${SELF_SESSION_FILE}`);
  return key as Hex;
}

function loadOrCreateSessionKey(): Hex {
  if (process.env.ALTANA_SESSION_PRIVATE_KEY) return process.env.ALTANA_SESSION_PRIVATE_KEY as Hex;
  const file = path.join(SECRETS_DIR, "session.key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim() as Hex;
  mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  writeFileSync(file, key, { mode: 0o600 });
  console.log(`Generated new session key -> ${file}`);
  return key;
}

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

/* --------------------------------- main ---------------------------------- */
async function main() {
  const doGrant = process.argv.includes("--grant");
  const tag = assertAttributionTag(CELO_ATTRIBUTION_TAG);

  const adminKey = loadAdminKey();
  const wallet = { address: privateKeyToAccount(adminKey).address };
  const adminSigner = signerFromPrivateKey(adminKey);
  const sessionSigner = signerFromPrivateKey(loadOrCreateSessionKey());
  const expiry = Math.floor(Date.parse(EXPIRES_AT) / 1000);
  if (!Number.isFinite(expiry) || expiry <= Date.now() / 1000 + 3600) {
    throw new Error(`ALTANA_SESSION_EXPIRES_AT "${EXPIRES_AT}" must be a future ISO date`);
  }

  const client = createClient({ chains: [CELO], appCode: tag, agentIdentity: AGENT_IDENTITY });

  // The relay serves only accounts registered with it ("eoa not delegated" otherwise).
  // createWallet is off-chain: it signs the EIP-7702 authorization and hands it to the
  // relay; the setCode lands as a preCall of the first transaction. No fee, no tx.
  if (process.argv.includes("--provision") || doGrant) {
    const created = await client.createWallet({ signer: adminSigner });
    if (created.address.toLowerCase() !== wallet.address.toLowerCase()) {
      throw new Error(`createWallet returned ${created.address}, expected ${wallet.address}`);
    }
    console.log("Relay provisioning: OK (off-chain)");
  }

  console.log("Wallet (admin EOA = smart account):", wallet.address);
  console.log("Session public key:", sessionSigner.publicKey ?? "(see signer)");
  console.log("Attribution codes: altana," + tag);
  console.log("Expiry:", new Date(expiry * 1000).toISOString());
  console.log("Permissions:", json(permissions));

  const grantArgs = {
    wallet,
    signer: adminSigner,
    permissions,
    expiry,
    sessionSigner,
    feeToken: NATIVE_TOKEN,
    feeSpendLimit: FEE_CAP_CELO,
    x402Tokens: [TOKENS.USDT.address],
    register: process.env.ALTANA_REGISTER !== "false",
  };

  const quote = await client.quoteGrantSession(grantArgs);
  console.log("\n=== Quote (nothing signed or sent) ===");
  for (const line of quote.lines) console.log(" ", formatQuoteLine(line, CELO));
  for (const b of quote.balances) {
    console.log(
      `  balance ${b.symbol}: have ${formatUnits(b.balance, b.decimals)}, need ${formatUnits(b.needed, b.decimals)} -> ${b.sufficient ? "OK" : "INSUFFICIENT"}`,
    );
  }
  console.log("  quote complete:", quote.complete);

  if (!doGrant) {
    console.log("\nQuote only. Re-run with --grant to send.");
    return;
  }

  console.log("\n=== Granting session on Celo mainnet ===");
  const result = await client.grantSession({
    ...grantArgs,
    onStatus: (s, d) => console.log("  status:", s, d ? json(d) : ""),
  });
  console.log("status:", result.status);
  console.log("legs:", json(result.legs));
  if (result.status !== "granted") throw new Error("Grant failed; see legs above");

  mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(SECRETS_DIR, "session.json"),
    json({ ...serializeSession(result), keyId: result.keyId, keyHash: result.keyHash, transactionHash: result.transactionHash }),
    { mode: 0o600 },
  );

  const hash = result.transactionHash;
  if (hash) {
    console.log("grant tx:", celoscanTxUrl(hash));
    const pub = createPublicClient({ chain: CELO_CHAIN, transport: http(RPC_URL) });
    const decoded = await verifyTx({ client: pub, hash });
    console.log("verifyTx:", json(decoded));
    console.log(
      decoded?.codes.includes(tag)
        ? `TAG OK: ${tag} found`
        : `TAG NOT FOUND by verifyTx. STOP and investigate before sending anything else.`,
    );
  }
  if (result.agentIdentities) console.log("ERC-8004:", json(result.agentIdentities));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
