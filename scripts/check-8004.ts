/**
 * Read-only ERC-8004 check on Celo mainnet. Sends no transactions.
 *
 *   npm run check:8004
 *
 * 1. Confirms the Identity Registry has code on 42220.
 * 2. If ERC8004_AGENT_ID is set: ownerOf(id) must equal AGENT_WALLET_ADDRESS.
 * 3. Otherwise discovers candidate ids from `Registered(agentId, agentURI, owner)` and
 *    `Transfer(from, to, tokenId)` logs addressed to the wallet via the Celo Blockscout
 *    API (forno caps eth_getLogs at 5,000 blocks), then confirms each with ownerOf.
 * Prints the 8004scan.io URL for every confirmed id.
 */
import { envOrNull, requireEnv, run } from "./_env";

import { getAddress, pad, type Address } from "viem";

import { getCeloPublicClient } from "@/lib/attribution";
import { CONTRACTS } from "@/lib/celo-config";
import { IDENTITY_REGISTRY_ABI, IDENTITY_REGISTRY_FIRST_BLOCK } from "@/lib/erc8004";
import { erc8004ScanUrl } from "@/lib/format";

const REGISTERED_TOPIC = "0xca52e62c367d81bb2e328eb795f7c7ba24afb478408a26c0e201d155c449bc4a";
const BLOCKSCOUT_API = "https://celo.blockscout.com/api";

/** keccak256("Transfer(address,address,uint256)") */
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

async function logsByTopic2(topic0: string, topic2: string): Promise<{ topics: string[] }[]> {
  const params = new URLSearchParams({
    module: "logs",
    action: "getLogs",
    fromBlock: IDENTITY_REGISTRY_FIRST_BLOCK.toString(),
    toBlock: "latest",
    address: CONTRACTS.erc8004IdentityRegistry,
    topic0,
    topic2,
    topic0_2_opr: "and",
  });
  const res = await fetch(`${BLOCKSCOUT_API}?${params}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Blockscout logs API returned HTTP ${res.status}`);
  const body = (await res.json()) as { result?: { topics: string[] }[] | string };
  return Array.isArray(body.result) ? body.result : [];
}

/** Candidate ids: registered with owner = wallet, or transferred to the wallet later. ownerOf confirms each. */
async function discoverIds(owner: Address): Promise<bigint[]> {
  const topic = pad(owner, { size: 32 }).toLowerCase();
  const [registered, received] = await Promise.all([logsByTopic2(REGISTERED_TOPIC, topic), logsByTopic2(TRANSFER_TOPIC, topic)]);
  const ids = new Set<bigint>([...registered.map((l) => BigInt(l.topics[1])), ...received.map((l) => BigInt(l.topics[3]))]);
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

run(async () => {
  const wallet = getAddress(requireEnv("AGENT_WALLET_ADDRESS"));
  const configuredId = envOrNull("ERC8004_AGENT_ID");
  const client = getCeloPublicClient();
  const registry = CONTRACTS.erc8004IdentityRegistry;

  const code = await client.getCode({ address: registry });
  if (!code || code === "0x") throw new Error(`No contract code at ${registry} on chain ${await client.getChainId()}`);
  const version = await client.readContract({ address: registry, abi: IDENTITY_REGISTRY_ABI, functionName: "getVersion" }).catch(() => "unknown");
  const balance = await client.readContract({ address: registry, abi: IDENTITY_REGISTRY_ABI, functionName: "balanceOf", args: [wallet] });

  console.log(`Chain          ${await client.getChainId()} (Celo mainnet)`);
  console.log(`Registry       ${registry} (IdentityRegistry ${version})`);
  console.log(`Agent wallet   ${wallet}`);
  console.log(`Agents owned   ${balance}`);

  const candidates = configuredId ? [BigInt(configuredId)] : await discoverIds(wallet);
  if (!configuredId) console.log(`Discovered     ${candidates.length ? candidates.join(", ") : "none"} (Registered/Transfer logs to wallet, via Blockscout)`);

  let confirmed = 0;
  for (const id of candidates) {
    const owner = await client.readContract({ address: registry, abi: IDENTITY_REGISTRY_ABI, functionName: "ownerOf", args: [id] }).catch(() => null);
    const ok = owner?.toLowerCase() === wallet.toLowerCase();
    const uri = ok ? await client.readContract({ address: registry, abi: IDENTITY_REGISTRY_ABI, functionName: "tokenURI", args: [id] }).catch(() => "") : "";
    console.log(`\nagentId ${id}: ${ok ? "OWNED by agent wallet" : `owner is ${owner ?? "none (not minted)"}`}`);
    if (ok) {
      confirmed++;
      console.log(`  agentURI  ${uri.length > 140 ? `${uri.slice(0, 140)}…` : uri || "(empty)"}`);
      console.log(`  8004scan  ${erc8004ScanUrl(id.toString())}`);
    }
  }

  if (!confirmed) {
    console.log("\nNo ERC-8004 identity owned by AGENT_WALLET_ADDRESS yet. Altana auto-registers one after the first admin action (docs/SDK_NOTES.md §6.11).");
    process.exitCode = 1;
  } else if (!configuredId) {
    console.log("\nSet ERC8004_AGENT_ID in your env to the id above.");
  }
});
