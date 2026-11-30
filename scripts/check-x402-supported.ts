/**
 * Read-only check of the Celo x402 facilitator's supported assets.
 *
 *   npm run check:x402
 *
 * Prints every eip155:42220 `exact` asset from GET {X402_FACILITATOR_URL}/supported
 * with its decimals, EIP-712 domain and transfer method, then checks each asset
 * PocketLab offers (X402_ASSETS) three ways: listed by the facilitator with the
 * same domain, same on-chain `decimals()`, and on-chain `DOMAIN_SEPARATOR()` equal
 * to the EIP-712 hash of that domain. Exits 1 on any mismatch. Sends no tx.
 */
import { envOrNull, run } from "./_env";

import { domainSeparator, erc20Abi, parseAbi, type Address } from "viem";

import { getCeloPublicClient } from "@/lib/attribution";
import { CELO_CAIP2, CELO_CHAIN_ID, SERVICES, TOKENS, X402_ASSETS } from "@/lib/celo-config";

type SupportedAsset = { asset: string; symbol: string; decimals: number; name: string; version: string; assetTransferMethod: string };
type Supported = { kinds: { x402Version: number; scheme: string; network: string; extra?: { supportedAssets?: SupportedAsset[]; extensions?: string[] } }[]; extensions?: string[] };

const DOMAIN_ABI = parseAbi(["function DOMAIN_SEPARATOR() view returns (bytes32)"]);

run(async () => {
  const base = (envOrNull("X402_FACILITATOR_URL") ?? SERVICES.x402FacilitatorUrl).replace(/\/+$/, "");
  const key = envOrNull("X402_API_KEY");
  const res = await fetch(`${base}/supported`, { headers: key ? { "X-API-Key": key } : {}, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GET ${base}/supported → HTTP ${res.status}`);
  const supported = (await res.json()) as Supported;

  const kind = supported.kinds.find((k) => k.x402Version === 2 && k.scheme === "exact" && k.network === CELO_CAIP2);
  if (!kind) throw new Error(`Facilitator lists no x402 v2 exact kind for ${CELO_CAIP2}`);
  const assets = kind.extra?.supportedAssets ?? [];

  console.log(`Facilitator ${base}  (${key ? "with" : "without"} X-API-Key)`);
  console.log(`Kind        x402 v2 · exact · ${CELO_CAIP2} · extensions: ${(kind.extra?.extensions ?? []).join(", ") || "none"}\n`);
  console.log("symbol   decimals  method    EIP-712 name / version         address");
  for (const a of assets) {
    console.log(`${a.symbol.padEnd(8)} ${String(a.decimals).padEnd(9)} ${a.assetTransferMethod.padEnd(9)} ${`${a.name} / ${a.version}`.padEnd(30)} ${a.asset}`);
  }
  const idrxListed = assets.some((a) => a.asset.toLowerCase() === TOKENS.IDRX.address.toLowerCase());
  console.log(`\nIDRX ${TOKENS.IDRX.address}: ${idrxListed ? "LISTED (update celo-config)" : "not listed → never offered by PocketLab"}`);

  const client = getCeloPublicClient();
  let problems = 0;
  console.log("\nPocketLab offers (src/lib/celo-config.ts X402_ASSETS):");
  for (const ours of X402_ASSETS) {
    const theirs = assets.find((a) => a.asset.toLowerCase() === ours.address.toLowerCase());
    const issues: string[] = [];
    if (!theirs) issues.push("not listed by the facilitator");
    else {
      if (theirs.name !== ours.eip712.name || theirs.version !== ours.eip712.version) issues.push(`domain ${theirs.name}/${theirs.version} ≠ ours ${ours.eip712.name}/${ours.eip712.version}`);
      if (theirs.decimals !== ours.decimals) issues.push(`decimals ${theirs.decimals} ≠ ${ours.decimals}`);
      if (theirs.assetTransferMethod !== ours.transferMethod) issues.push(`method ${theirs.assetTransferMethod} ≠ ${ours.transferMethod}`);
    }
    const [decimals, onchainSeparator] = await Promise.all([
      client.readContract({ address: ours.address as Address, abi: erc20Abi, functionName: "decimals" }),
      client.readContract({ address: ours.address as Address, abi: DOMAIN_ABI, functionName: "DOMAIN_SEPARATOR" }),
    ]);
    if (decimals !== ours.decimals) issues.push(`on-chain decimals ${decimals}`);
    const expected = domainSeparator({ domain: { name: ours.eip712.name, version: ours.eip712.version, chainId: CELO_CHAIN_ID, verifyingContract: ours.address as Address } });
    if (expected !== onchainSeparator) issues.push("on-chain DOMAIN_SEPARATOR does not match the EIP-712 domain");
    problems += issues.length;
    console.log(`  ${issues.length ? "✗" : "✓"} ${ours.displaySymbol.padEnd(5)} ${ours.address} ${issues.length ? issues.join("; ") : "listed · domain + decimals + DOMAIN_SEPARATOR match"}`);
  }
  if (problems) process.exitCode = 1;
});
