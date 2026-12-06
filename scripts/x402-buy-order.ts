/**
 * Buyer agent for PocketLab's x402 endpoints (Celo mainnet).
 *
 * DRY RUN by default: sends the request unpaid and prints the 402 payment
 * requirements. Signs and pays only with --pay.
 *
 *   npm run x402:buy -- --release-url https://staging.example.app --task "Sign up and add an item to cart" \
 *        [--viewport 360x800] [--network 3g] [--platform android] [--name "Team"]
 *   npm run x402:buy -- --retest case_…
 *   npm run x402:buy -- --unlock case_…        (signed by BUYER_PRIVATE_KEY: free if this buyer already unlocked)
 *   npm run x402:buy -- --accept case_… --submission sub_… --send   (no payment: signs the accept; the agent pays the tester; dry run without --send)
 *   common: [--url https://your-host] [--asset USDT|USDC|USAT] [--max-atomic 5000000] [--pay]
 *
 * Pays from BUYER_PRIVATE_KEY: a separate buyer wallet (local .env.local only),
 * never PocketLab's own PayTo. The client caps one payment at --max-atomic
 * (default 5.00) and only for the asset you chose.
 */
import { argValue, envOrNull, hasFlag, requireEnv, run } from "./_env";

import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { toClientEvmSigner } from "@x402/evm";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import type { Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

import { getCeloPublicClient } from "@/lib/attribution";
import { BUYER_HEADERS, buyerAuthMessage, type BuyerAction } from "@/lib/server/buyer-auth";
import { CELO_CAIP2, celoscanTxUrl, X402_ASSETS } from "@/lib/celo-config";
import { formatUnits } from "@/lib/format";

function requestFor(base: string): { url: string; body: string } {
  const retest = argValue("retest");
  const unlock = argValue("unlock");
  if (unlock) return { url: `${base}/api/x402/results/${encodeURIComponent(unlock)}/unlock`, body: "" };
  if (retest) return { url: `${base}/api/x402/orders`, body: JSON.stringify({ retestOfCaseId: retest }) };
  const releaseUrl = argValue("release-url");
  const task = argValue("task");
  if (!releaseUrl || !task) throw new Error("Pass --release-url and --task (new order), --retest <caseId> or --unlock <orderId>.");
  const name = argValue("name");
  return {
    url: `${base}/api/x402/orders`,
    body: JSON.stringify({
      releaseUrl,
      task,
      platform: argValue("platform") ?? "android",
      targetDevice: { viewport: argValue("viewport") ?? "360x800", network: argValue("network") ?? "3g" },
      ...(name ? { requesterName: name } : {}),
    }),
  };
}

/** Buyer signature headers (EIP-191) for unlock re-reads and accepts. */
async function buyerHeaders(account: PrivateKeyAccount, action: BuyerAction, orderId: string, submissionId?: string): Promise<Record<string, string>> {
  const timestampMs = Date.now();
  const signature = await account.signMessage({ message: buyerAuthMessage({ action, orderId, timestampMs, submissionId }) });
  return { [BUYER_HEADERS.address]: account.address, [BUYER_HEADERS.timestamp]: String(timestampMs), [BUYER_HEADERS.signature]: signature };
}

/** --accept: sign and accept a reviewed submission; the agent then pays the tester. */
async function accept(base: string, orderId: string) {
  const submissionId = argValue("submission");
  if (!submissionId) throw new Error("--accept needs --submission <submissionId> (it is in the unlock report).");
  const account = privateKeyToAccount(requireEnv("BUYER_PRIVATE_KEY") as Hex);
  const url = `${base}/api/orders/${encodeURIComponent(orderId)}/accept`;
  if (!hasFlag("send")) {
    console.log(`Dry run: would POST ${url} as ${account.address} for submission ${submissionId}.`);
    console.log("Accepting makes PocketLab pay the tester on Celo mainnet and cannot be undone. Re-run with --send to accept.");
    return;
  }
  console.log(`POST ${url} as ${account.address}`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...(await buyerHeaders(account, "accept", orderId, submissionId)) },
    body: JSON.stringify({ submissionId }),
  });
  console.log(`HTTP ${res.status}\n${await res.text()}`);
  if (!res.ok && res.status !== 202) process.exitCode = 1;
}

run(async () => {
  const base = (argValue("url") ?? envOrNull("POCKETLAB_URL") ?? "http://localhost:3000").replace(/\/+$/, "");
  const acceptId = argValue("accept");
  if (acceptId) return accept(base, acceptId);
  const symbol = (argValue("asset") ?? "USDT").toUpperCase();
  const asset = X402_ASSETS.find((a) => a.symbol === symbol);
  if (!asset) throw new Error(`--asset must be one of ${X402_ASSETS.map((a) => a.symbol).join(", ")}`);
  const maxAtomic = argValue("max-atomic") ?? "5000000";
  if (!/^\d+$/.test(maxAtomic)) throw new Error("--max-atomic must be an integer (6 decimals)");

  const { url, body } = requestFor(base);
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  // An unlock signed by the ordering buyer is free if that buyer already paid for it.
  const unlockId = argValue("unlock");
  const buyerKey = envOrNull("BUYER_PRIVATE_KEY");
  if (unlockId && buyerKey) Object.assign(headers, await buyerHeaders(privateKeyToAccount(buyerKey as Hex), "unlock", unlockId));
  const init: RequestInit = { method: "POST", headers, body: body || undefined };

  console.log(`POST ${url}`);
  if (body) console.log(`body ${body}`);

  const unpaid = await fetch(url, init);
  const header = unpaid.headers.get("payment-required");
  if (unpaid.status !== 402 || !header) {
    console.log(`\nHTTP ${unpaid.status} (no payment requested)\n${await unpaid.text()}`);
    if (unpaid.status >= 400) process.exitCode = 1;
    return;
  }
  const required = decodePaymentRequiredHeader(header);
  console.log(`\n402 Payment Required · x402 v${required.x402Version} · ${required.resource.description}`);
  for (const r of required.accepts) {
    const known = X402_ASSETS.find((a) => a.address.toLowerCase() === r.asset.toLowerCase());
    console.log(`  ${r.scheme} ${r.network} ${formatUnits(r.amount, known?.decimals ?? 6)} ${known?.displaySymbol ?? r.asset} → ${r.payTo} (domain ${String(r.extra?.name)} v${String(r.extra?.version)})`);
  }
  if (required.extensions) console.log(`  extensions: ${Object.keys(required.extensions).join(", ")}`);

  if (!hasFlag("pay")) {
    console.log("\nDry run: nothing was signed or paid. Re-run with --pay to pay from BUYER_PRIVATE_KEY on Celo mainnet.");
    return;
  }

  const account = privateKeyToAccount(requireEnv("BUYER_PRIVATE_KEY") as Hex);
  const payTo = envOrNull("PAYTO_ADDRESS");
  if (payTo && payTo.toLowerCase() === account.address.toLowerCase()) throw new Error("BUYER_PRIVATE_KEY is PocketLab's own PayTo; use a separate buyer wallet.");

  const client = new x402Client((_v, reqs) => {
    const pick = reqs.find((r) => r.network === CELO_CAIP2 && r.asset.toLowerCase() === asset.address.toLowerCase());
    if (!pick) throw new Error(`Server does not offer ${asset.displaySymbol} on ${CELO_CAIP2}`);
    return pick;
  });
  client.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network: CELO_CAIP2, asset: asset.address, maxAmountPerPayment: maxAtomic }] });
  registerExactEvmScheme(client, { signer: toClientEvmSigner(account, getCeloPublicClient()) });

  console.log(`\nPaying from ${account.address} in ${asset.displaySymbol} (cap ${formatUnits(maxAtomic, 6)})…`);
  const res = await wrapFetchWithPayment(fetch, client)(url, init);
  const receiptHeader = res.headers.get("payment-response");
  console.log(`HTTP ${res.status}\n${await res.text()}`);
  if (receiptHeader) {
    const settle = decodePaymentResponseHeader(receiptHeader);
    console.log(`\nSettled: ${settle.success} · ${settle.network} · payer ${settle.payer ?? "—"}`);
    if (/^0x[0-9a-fA-F]{64}$/.test(settle.transaction)) console.log(`tx ${settle.transaction}\n   ${celoscanTxUrl(settle.transaction as Hex)}`);
  }
  if (!res.ok) process.exitCode = 1;
});
