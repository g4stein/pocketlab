/**
 * End-to-end x402 test: a demo "developer agent" orders a QA case and pays in USD₮.
 *
 *   npx tsx scripts/x402-order-test.mts --fund 30000   # agent wallet -> dev agent, 0.03 USD₮ (Altana session, tagged)
 *   BASE_URL=http://localhost:3999 npx tsx scripts/x402-order-test.mts   # pay for one order
 *
 * The dev agent is a plain EOA whose key is generated once into
 * DEV_AGENT_SECRETS_DIR/key (outside the repo). It needs USD₮ only: the
 * facilitator pays gas for EIP-3009 transfers.
 *
 * The dev agent is funded by the team, so its payments prove the flow works;
 * they are not independent-user traction.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CELO, NATIVE_TOKEN, createClient, deserializeSession, signerFromPrivateKey } from "@altananetwork/sdk";
import { verifyIntents } from "@celo/attribution-tags";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createPublicClient, encodeFunctionData, erc20Abi, formatUnits, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  CELO_ATTRIBUTION_TAG,
  CELO_CAIP2,
  CELO_CHAIN,
  TOKENS,
  assertAttributionTag,
  celoscanTxUrl,
} from "../src/lib/celo-config";

const RPC_URL = process.env.CELO_RPC_URL ?? "https://forno.celo.org";
const DEV_DIR = process.env.DEV_AGENT_SECRETS_DIR ?? "/projects/sandbox/.secrets/dev-agent";
const ALTANA_DIR = process.env.ALTANA_SECRETS_DIR ?? "/projects/sandbox/.secrets/altana";
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3999";
/** Refuse to pay more than this per order (atomic USD₮). */
const MAX_PAYMENT = process.env.MAX_PAYMENT_USDT ?? "20000";

const pub = createPublicClient({ chain: CELO_CHAIN, transport: http(RPC_URL) });

function devAgentKey(): Hex {
  const file = path.join(DEV_DIR, "key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim() as Hex;
  mkdirSync(DEV_DIR, { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  writeFileSync(file, key, { mode: 0o600 });
  console.log(`Generated dev agent key -> ${file}`);
  return key;
}

const usdtBalance = (address: `0x${string}`) =>
  pub.readContract({ address: TOKENS.USDT.address, abi: erc20Abi, functionName: "balanceOf", args: [address] });

async function fund(amount: bigint, to: `0x${string}`) {
  const tag = assertAttributionTag(CELO_ATTRIBUTION_TAG);
  const key = readFileSync(path.join(ALTANA_DIR, "session.key"), "utf8").trim() as Hex;
  const stored = JSON.parse(readFileSync(path.join(ALTANA_DIR, "session.json"), "utf8"));
  const session = deserializeSession(stored, signerFromPrivateKey(key));
  const client = createClient({ chains: [CELO], appCode: tag, agentIdentity: false });
  const res = await client.execute({
    session,
    calls: [{ to: TOKENS.USDT.address, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }) }],
    feeToken: NATIVE_TOKEN,
  });
  console.log("fund status:", res.status, res.transactionHash ? celoscanTxUrl(res.transactionHash) : res.callsId);
  if (res.transactionHash) {
    await pub.waitForTransactionReceipt({ hash: res.transactionHash });
    const intents = await verifyIntents({ client: pub, hash: res.transactionHash });
    console.log("tag:", JSON.stringify(intents?.map((i) => i.attribution?.codes)));
  }
}

async function order(account: ReturnType<typeof privateKeyToAccount>) {
  const client = new x402Client();
  client.setSpendControls({
    allowedAssets: [{ network: CELO_CAIP2, asset: TOKENS.USDT.address, maxAmountPerPayment: MAX_PAYMENT }],
  });
  client.register("eip155:*", new ExactEvmScheme(account, { rpcUrl: RPC_URL }));
  const payFetch = wrapFetchWithPayment(fetch, client);

  const res = await payFetch(`${BASE_URL}/api/cases`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      releaseUrl: "https://example.com/release-1.2.0",
      task: "Open the signup page on a phone, create an account, and add one item to the cart",
      platform: "any",
    }),
  });
  console.log("order status:", res.status);
  console.log("order body:", (await res.text()).slice(0, 400));
  const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
  if (header) {
    const settle = decodePaymentResponseHeader(header);
    console.log("settlement:", JSON.stringify(settle));
    if (settle.transaction) console.log("x402 tx:", celoscanTxUrl(settle.transaction as Hex));
  } else {
    console.log("no payment-response header (payment not settled)");
  }
}

async function main() {
  const account = privateKeyToAccount(devAgentKey());
  console.log("dev agent:", account.address, "USD₮", formatUnits(await usdtBalance(account.address), 6));

  const i = process.argv.indexOf("--fund");
  if (i !== -1) {
    const amount = BigInt(process.argv[i + 1] ?? "30000");
    await fund(amount, account.address);
    console.log("dev agent USD₮ now", formatUnits(await usdtBalance(account.address), 6));
    return;
  }
  await order(account);
  console.log("dev agent USD₮ after", formatUnits(await usdtBalance(account.address), 6));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
