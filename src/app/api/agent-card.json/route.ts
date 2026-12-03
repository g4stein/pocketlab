import { connection } from "next/server";

import { CELO_ATTRIBUTION_TAG, CELO_CAIP2, CELO_CHAIN_ID, CONTRACTS, selfAgentInfoUrl, X402_ASSETS } from "@/lib/celo-config";
import { erc8004ScanUrl, isAddress } from "@/lib/format";
import { publicX402Settings } from "@/lib/server/x402-env";

const envUint = (key: string) => {
  const v = process.env[key]?.trim();
  return v && /^\d+$/.test(v) ? v : null;
};

/**
 * Machine-readable agent card: an ERC-8004 registration file
 * (type …#registration-v1) plus an `x402` block other agents can use to pay us.
 *
 * Point the ERC-8004 agentURI at this URL. Values come from server env at
 * request time; anything not configured is null, never a placeholder.
 */
export async function GET(req: Request) {
  await connection();
  const origin = new URL(req.url).origin;
  const x402 = publicX402Settings();
  const erc8004AgentId = envUint("ERC8004_AGENT_ID");
  const selfAgentId = envUint("SELF_AGENT_ID");
  const agentWallet = isAddress(process.env.AGENT_WALLET_ADDRESS?.trim()) ? process.env.AGENT_WALLET_ADDRESS!.trim() : null;

  const accepts = (amount: string) =>
    X402_ASSETS.map((a) => ({
      scheme: "exact",
      network: CELO_CAIP2,
      asset: a.address,
      symbol: a.displaySymbol,
      decimals: a.decimals,
      amount,
      extra: { name: a.eip712.name, version: a.eip712.version },
    }));

  const card = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: "PocketLab",
    description:
      "Paid real-device mobile QA on Celo. A buyer agent pays over x402 to commission a test of one release URL and one user task; a Self-verified human records it on a real phone; the buyer pays again to unlock the clip and the timestamped failure report, then orders a post-fix retest from the same tester.",
    image: `${origin}/logo.png`,
    services: [
      { name: "web", endpoint: origin },
      { name: "agent-card", endpoint: `${origin}/api/agent-card.json` },
      { name: "x402", endpoint: `${origin}/api/x402/orders`, version: "2" },
    ],
    x402Support: true,
    active: true,
    registrations: erc8004AgentId
      ? [{ agentId: Number(erc8004AgentId), agentRegistry: `eip155:${CELO_CHAIN_ID}:${CONTRACTS.erc8004IdentityRegistry}` }]
      : [],
    supportedTrust: ["reputation"],

    // ---- PocketLab extensions (ignored by ERC-8004 readers) ----
    chainId: CELO_CHAIN_ID,
    agentWallet,
    erc8004: erc8004AgentId ? { agentId: erc8004AgentId, scanUrl: erc8004ScanUrl(erc8004AgentId) } : null,
    selfAgentId: selfAgentId ? { agentId: selfAgentId, infoUrl: selfAgentInfoUrl(selfAgentId) } : null,
    attributionTag: CELO_ATTRIBUTION_TAG,
    x402: {
      version: 2,
      configured: x402.configured,
      network: CELO_CAIP2,
      facilitator: x402.facilitatorUrl,
      payTo: x402.payTo,
      currencies: X402_ASSETS.map((a) => ({ symbol: a.displaySymbol, asset: a.address, decimals: a.decimals })),
      builderCode: CELO_ATTRIBUTION_TAG,
      endpoints: [
        {
          method: "POST",
          path: "/api/x402/orders",
          url: `${origin}/api/x402/orders`,
          description: "Commission a real-device test (or a post-fix retest of an existing case).",
          body: {
            new: { releaseUrl: "https://…", task: "string ≤ 500", platform: "android|ios|any", targetDevice: { viewport: "360x800", network: "5g" }, requesterName: "optional" },
            retest: { retestOfCaseId: "case_…" },
          },
          accepts: accepts(x402.prices.orderAtomic),
        },
        {
          method: "POST",
          path: "/api/x402/results/:orderId/unlock",
          url: `${origin}/api/x402/results/{orderId}/unlock`,
          description: "Unlock the full clip URL and timestamped failure report of a completed recording.",
          accepts: accepts(x402.prices.unlockAtomic),
        },
      ],
    },
  };

  return Response.json(card, {
    headers: { "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": "*" },
  });
}
