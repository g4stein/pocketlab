/**
 * Sends one tiny session-key transaction (USD₮ transfer from the wallet to itself)
 * and checks that it carries the ERC-8021 tag. No funds leave the wallet; only the
 * relay fee is spent.
 *
 *   npx tsx scripts/altana-tag-test.mts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CELO,
  NATIVE_TOKEN,
  createClient,
  deserializeSession,
  parseAttribution,
  signerFromPrivateKey,
} from "@altananetwork/sdk";
import { verifyIntents, verifyTx } from "@celo/attribution-tags";
import { createPublicClient, encodeFunctionData, erc20Abi, http, type Hex } from "viem";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN, TOKENS, assertAttributionTag, celoscanTxUrl } from "../src/lib/celo-config";

const SECRETS_DIR = process.env.ALTANA_SECRETS_DIR ?? "/projects/sandbox/.secrets/altana";
const AMOUNT = BigInt(process.env.TAG_TEST_AMOUNT ?? "10000"); // 0.01 USD₮

async function main() {
  const tag = assertAttributionTag(CELO_ATTRIBUTION_TAG);
  const key = (process.env.ALTANA_SESSION_PRIVATE_KEY ??
    readFileSync(path.join(SECRETS_DIR, "session.key"), "utf8").trim()) as Hex;
  const stored = JSON.parse(readFileSync(path.join(SECRETS_DIR, "session.json"), "utf8"));
  const session = deserializeSession(stored, signerFromPrivateKey(key));

  const client = createClient({ chains: [CELO], appCode: tag, agentIdentity: false });
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [session.walletAddress, AMOUNT],
  });

  console.log(`Sending ${AMOUNT} atomic USD₮ ${session.walletAddress} -> itself via session key`);
  const res = await client.execute({
    session,
    calls: [{ to: TOKENS.USDT.address, data }],
    feeToken: NATIVE_TOKEN,
  });
  console.log("status:", res.status, "callsId:", res.callsId, "feeToken:", res.feeToken);
  if (!res.transactionHash) throw new Error("No transaction hash returned");
  console.log("tx:", celoscanTxUrl(res.transactionHash));

  const pub = createPublicClient({ chain: CELO_CHAIN, transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org") });
  await pub.waitForTransactionReceipt({ hash: res.transactionHash });
  const tx = await pub.getTransaction({ hash: res.transactionHash });
  const intents = await verifyIntents({ client: pub, hash: res.transactionHash });
  const decoded = await verifyTx({ client: pub, hash: res.transactionHash });
  console.log("verifyIntents:", JSON.stringify(intents));
  console.log("verifyTx:", JSON.stringify(decoded));
  console.log("altana parseAttribution:", JSON.stringify(parseAttribution(tx.input)));

  const credited = intents?.some(
    (i) => i.sender.toLowerCase() === session.walletAddress.toLowerCase() && i.attribution?.codes.includes(tag),
  );
  console.log(credited ? `TAG OK: ${tag} credited to ${session.walletAddress}` : "TAG NOT FOUND: stop and investigate");
  if (!credited) process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
