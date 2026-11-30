/**
 * Post ERC-8004 feedback after a completed PocketLab job (Celo mainnet).
 *
 * DRY RUN by default: simulates giveFeedback and prints the tagged calldata.
 * Sends a real mainnet transaction only with --send.
 *
 *   npm run reputation -- --agent-id 123 --value 95 [--decimals 0] [--case case_…]
 *        [--tag1 pocketlab-qa] [--tag2 first_attempt] [--feedback-uri https://…] [--send]
 *
 * Signs with AGENT_PRIVATE_KEY (owner-only; local machine, never Vercel) through
 * createAttributedWalletClient, so the tx carries celo_66e4368ef8c6. After sending,
 * the hash is re-read with verifyAttributionTx to confirm the tag landed.
 * The registry rejects feedback from an agent's own owner; simulation catches that.
 */
import { argValue, envOrNull, hasFlag, requireEnv, run } from "./_env";

import { encodeFunctionData, keccak256, stringToHex, zeroHash, type Hex } from "viem";

import { createAttributedWalletClient, encodeAttributionSuffix, getCeloPublicClient, verifyAttributionTx } from "@/lib/attribution";
import { CELO_ATTRIBUTION_TAG, CONTRACTS, celoscanTxUrl } from "@/lib/celo-config";
import { REPUTATION_REGISTRY_ABI } from "@/lib/erc8004";

run(async () => {
  const agentIdRaw = argValue("agent-id");
  const valueRaw = argValue("value");
  if (!agentIdRaw || !/^\d+$/.test(agentIdRaw) || !valueRaw || !/^-?\d+$/.test(valueRaw)) {
    throw new Error("Usage: --agent-id <uint> --value <int> [--decimals 0..18] [--case id] [--tag1 s] [--tag2 s] [--feedback-uri url] [--send]");
  }
  const decimals = Number(argValue("decimals") ?? "0");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("--decimals must be 0..18");

  const agentId = BigInt(agentIdRaw);
  const value = BigInt(valueRaw);
  const caseId = argValue("case");
  const tag1 = argValue("tag1") ?? "pocketlab-qa";
  const tag2 = argValue("tag2") ?? (caseId ? "completed_job" : "");
  const feedbackURI = argValue("feedback-uri") ?? "";
  const endpoint = envOrNull("POCKETLAB_PUBLIC_URL") ? `${envOrNull("POCKETLAB_PUBLIC_URL")!.replace(/\/+$/, "")}/api/x402/orders` : "";
  const feedbackHash: Hex = caseId ? keccak256(stringToHex(JSON.stringify({ caseId, agentId: agentIdRaw, value: valueRaw, decimals }))) : zeroHash;

  const key = requireEnv("AGENT_PRIVATE_KEY") as Hex;
  const wallet = createAttributedWalletClient(key);
  const client = getCeloPublicClient();
  const args = [agentId, value, decimals, tag1, tag2, endpoint, feedbackURI, feedbackHash] as const;

  const data = encodeFunctionData({ abi: REPUTATION_REGISTRY_ABI, functionName: "giveFeedback", args });
  console.log(`Registry   ${CONTRACTS.erc8004ReputationRegistry} (Celo 42220)`);
  console.log(`From       ${wallet.account.address}`);
  console.log(`Feedback   agentId=${agentId} value=${value} decimals=${decimals} tag1="${tag1}" tag2="${tag2}"`);
  console.log(`Calldata   ${data.slice(0, 74)}… + ERC-8021 ${CELO_ATTRIBUTION_TAG}`);
  console.log(`Suffix     ${encodeAttributionSuffix(CELO_ATTRIBUTION_TAG)}`);

  await client.simulateContract({
    account: wallet.account,
    address: CONTRACTS.erc8004ReputationRegistry,
    abi: REPUTATION_REGISTRY_ABI,
    functionName: "giveFeedback",
    args,
  });
  console.log("Simulation OK.");

  if (!hasFlag("send")) {
    console.log("\nDry run: nothing was sent. Re-run with --send to post this feedback on Celo mainnet.");
    return;
  }

  const hash = await wallet.writeContract({
    address: CONTRACTS.erc8004ReputationRegistry,
    abi: REPUTATION_REGISTRY_ABI,
    functionName: "giveFeedback",
    args,
  });
  console.log(`Sent       ${hash}\n           ${celoscanTxUrl(hash)}`);
  const receipt = await client.waitForTransactionReceipt({ hash });
  console.log(`Receipt    ${receipt.status} in block ${receipt.blockNumber}`);
  const tag = await verifyAttributionTx(hash, client);
  if (!tag.ok) throw new Error(`Tag check failed: ${tag.message}`);
  console.log(`ERC-8021   ${tag.verdict} · codes ${tag.codes.join(",") || "none"}`);
  if (tag.verdict !== "match") process.exitCode = 1;
});
