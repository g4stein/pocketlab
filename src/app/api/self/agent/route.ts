import { connection } from "next/server";
import { isAddress, pad, parseAbi, type Address } from "viem";

import { getCeloPublicClient } from "@/lib/attribution";
import { CONTRACTS } from "@/lib/celo-config";
import { apiError, json } from "@/lib/server/api";

const ABI = parseAbi([
  "function getAgentId(bytes32 agentPubKey) view returns (uint256)",
  "function hasHumanProof(uint256 agentId) view returns (bool)",
  "function isProofFresh(uint256 agentId) view returns (bool)",
  "function agentNonces(address agent) view returns (uint256)",
]);

/**
 * GET /api/self/agent?address=0x… — public, read-only Self Agent ID status of an
 * agent address on Celo mainnet (the browser tester polls it while the person
 * scans with the Self app). Also returns the agent's registration nonce.
 */
export async function GET(req: Request) {
  await connection();
  const address = new URL(req.url).searchParams.get("address")?.trim() ?? "";
  if (!isAddress(address)) return apiError(400, { code: "BAD_REQUEST", message: "Pass ?address=0x… (the tester agent address)" });
  const client = getCeloPublicClient();
  const registry = CONTRACTS.selfAgentRegistry;
  try {
    const [agentId, nonce] = await Promise.all([
      client.readContract({ address: registry, abi: ABI, functionName: "getAgentId", args: [pad(address as Address, { size: 32 })] }),
      client.readContract({ address: registry, abi: ABI, functionName: "agentNonces", args: [address as Address] }),
    ]);
    let hasHumanProof = false;
    let isProofFresh = false;
    if (agentId > BigInt(0)) {
      [hasHumanProof, isProofFresh] = await Promise.all([
        client.readContract({ address: registry, abi: ABI, functionName: "hasHumanProof", args: [agentId] }),
        client.readContract({ address: registry, abi: ABI, functionName: "isProofFresh", args: [agentId] }),
      ]);
    }
    return json({ ok: true, address, agentId: agentId > BigInt(0) ? agentId.toString() : null, nonce: nonce.toString(), verified: hasHumanProof && isProofFresh, hasHumanProof, isProofFresh, registry });
  } catch (err) {
    // viem error text can carry the RPC URL (and an API key in its path): log it, never return it.
    console.error("[self/agent] registry read failed", err);
    return apiError(502, { code: "RPC_ERROR", message: "Could not read the Self registry on Celo. Try again in a moment." });
  }
}
