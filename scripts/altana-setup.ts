/**
 * Create/load the Altana smart agentic wallet and grant the scoped session key
 * (Celo mainnet 42220). OWNER-ONLY: run on your machine, never on Vercel.
 *
 * DRY RUN by default: sizes the caps from live Textile previews, prints the
 * full policy and the relay's quote for the grant. Nothing is signed or sent.
 *
 *   npm run altana:setup                      # dry run
 *   npm run altana:setup -- --send            # grant on mainnet (one tagged tx)
 *   npm run altana:setup -- --send --sync     # …and push the verified session to POCKETLAB_URL
 *
 * Policy (all enforced on-chain by the Altana account):
 *   spend   ALTANA_SESSION_SPEND_CAP_USDT per ALTANA_SESSION_SPEND_PERIOD (fees in USD₮ count too)
 *           + one cap per local token = live preview(USD₮ cap) × 1.25 (fallback bounds on no_quote)
 *   calls   transfer on USD₮/cNGN/wBRL/wARS/wMXN/wCOP/IDRX, approve on USD₮, Permit2 approve,
 *           Textile LimitOrderReactor + VaultOrderExecutor
 *   expiry  now + ALTANA_SESSION_TTL_HOURS
 *
 * The grant tx is re-read with verifyTx: it must carry altana,celo_66e4368ef8c6
 * and credit the agent wallet. If ALTANA_SESSION_PRIVATE_KEY is empty a new key
 * is generated and printed ONCE after a successful grant: put it in your secret
 * store / Vercel env. It is never written to the data store.
 */
import { envOrNull, hasFlag, requireEnv, run } from "./_env";
import { localDeps, syncToLive, txLine } from "./_owner";

import { CELO, formatQuoteLine, signerFromPrivateKey } from "@altananetwork/sdk";
import { generatePrivateKey } from "viem/accounts";
import type { Hex } from "viem";

import { ALTANA_COMBINED_TAG, getAltanaAdminClient, recordVerifiedGrant, sessionStateFromGrant } from "@/lib/altana";
import {
  buildSessionPolicy,
  fallbackLocalCap,
  localCapFromPreview,
  SPEND_PERIODS,
  type LocalPayoutToken,
  type SpendPeriod,
} from "@/lib/altana-policy";
import { verifyAttributionTx } from "@/lib/attribution";
import { PAYOUT_LOCAL_TOKENS, TOKENS } from "@/lib/celo-config";
import { labelFor } from "@/lib/server/status";
import { atomicToDecimal, previewQuote } from "@/lib/textile-fx";

run(async () => {
  const send = hasFlag("send");
  const admin = getAltanaAdminClient(requireEnv("AGENT_PRIVATE_KEY"));
  const wallet = admin.wallet.address;
  const envWallet = envOrNull("AGENT_WALLET_ADDRESS");
  if (envWallet && envWallet.toLowerCase() !== wallet.toLowerCase()) {
    throw new Error(`AGENT_WALLET_ADDRESS ${envWallet} is not the admin key's address ${wallet} (EIP-7702: they must match)`);
  }

  const envSessionKey = envOrNull("ALTANA_SESSION_PRIVATE_KEY");
  const sessionKey = (envSessionKey ?? generatePrivateKey()) as Hex;
  const sessionSigner = signerFromPrivateKey(sessionKey);

  const capUsdt = BigInt(envOrNull("ALTANA_SESSION_SPEND_CAP_USDT") ?? "5000000");
  const period = (envOrNull("ALTANA_SESSION_SPEND_PERIOD") ?? "day") as SpendPeriod;
  if (!SPEND_PERIODS.includes(period)) throw new Error(`ALTANA_SESSION_SPEND_PERIOD must be one of ${SPEND_PERIODS.join(", ")}`);
  const ttlHours = Number(envOrNull("ALTANA_SESSION_TTL_HOURS") ?? "72");
  const nowSec = Math.floor(Date.now() / 1000);
  const expiry = nowSec + Math.round(ttlHours * 3600);

  console.log(`Wallet     ${wallet} (Altana smart agentic wallet, Celo 42220)`);
  console.log(`Tag        ${ALTANA_COMBINED_TAG}`);
  console.log(`Session    ${sessionSigner.address}${envSessionKey ? " (from ALTANA_SESSION_PRIVATE_KEY)" : " (new key, printed once after --send)"}`);
  console.log("\nSizing local caps from live Textile FX previews of the USD₮ cap × 1.25 …");

  const localCaps = {} as Record<LocalPayoutToken, bigint>;
  const rows: string[][] = [["USD₮", atomicToDecimal(capUsdt, 6), "env ALTANA_SESSION_SPEND_CAP_USDT"]];
  for (const t of PAYOUT_LOCAL_TOKENS) {
    let source: string;
    try {
      const q = await previewQuote({ to: t, amountUsdtAtomic: capUsdt.toString() });
      if (q.status === "preview" && q.buyAmount) {
        localCaps[t] = localCapFromPreview(BigInt(q.buyAmount));
        source = `preview ${atomicToDecimal(q.buyAmount, TOKENS[t].decimals, 2)} × 1.25 (rate ${q.rate})`;
      } else {
        localCaps[t] = fallbackLocalCap(t, capUsdt);
        source = `FALLBACK (preview ${q.noQuoteReason})`;
      }
    } catch (err) {
      localCaps[t] = fallbackLocalCap(t, capUsdt);
      source = `FALLBACK (${err instanceof Error ? err.message : "preview failed"})`;
    }
    rows.push([TOKENS[t].displaySymbol, atomicToDecimal(localCaps[t], TOKENS[t].decimals, 2), source]);
  }

  const policy = buildSessionPolicy({ usdtCapAtomic: capUsdt, period, expiry, localCapsAtomic: localCaps, nowSec });

  console.log(`\nSpend caps (per ${period}, fixed UTC windows; relay fees in USD₮ count against the USD₮ cap)`);
  for (const [sym, cap, src] of rows) console.log(`  ${sym.padEnd(6)} ${cap.padStart(22)}   ${src}`);
  console.log("\nContract allowlist");
  for (const c of policy.permissions.calls) console.log(`  ${labelFor("to" in c ? c.to : undefined).padEnd(20)} ${"to" in c ? c.to : "*"}  ${"signature" in c ? c.signature : "(any function)"}`);
  console.log(`\nExpiry     ${new Date(expiry * 1000).toISOString()} (${expiry}, in ${ttlHours} h)`);

  try {
    const quote = await admin.quoteGrantSession(policy, sessionSigner);
    console.log("\nRelay quote for the grant");
    for (const line of quote.lines) console.log(`  ${formatQuoteLine(line, CELO)}`);
    if (!quote.complete) console.log("  (incomplete: some legs are priced later)");
  } catch (err) {
    console.log(`\nRelay quote unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!send) {
    console.log("\nDry run: nothing was signed or sent. Re-run with --send to grant this session on Celo mainnet.");
    return;
  }

  await admin.createWallet();
  const res = await admin.grantSession(policy, sessionSigner, (s) => console.log(`  … ${s}`));
  if (res.status !== "granted" || !res.transactionHash) {
    console.error(`Grant ${res.status}. Legs:`);
    for (const l of res.legs) console.error(`  ${l.chainId} ${l.kind} ${l.status} ${l.transactionHash ?? ""} ${l.reason ?? ""}`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${txLine("Grant tx", res.transactionHash)}`);
  for (const a of res.agentIdentities ?? []) console.log(`ERC-8004   ${a.status}${a.status === "registered" ? ` agentId ${a.agentId}` : ` (${a.reason})`}`);

  const tag = await verifyAttributionTx(res.transactionHash);
  if (!tag.ok) throw new Error(`Could not re-read the grant: ${tag.message}`);
  console.log(`ERC-8021   ${tag.verdict} · codes ${tag.codes.join(",") || "none"} · sender ${tag.sender ?? tag.from} · method ${tag.method}`);
  if (tag.verdict !== "match" || !tag.combinedAltana) {
    console.error("The grant is NOT tagged altana,celo_66e4368ef8c6. Stop and check SDK_NOTES §7 before sending anything else.");
    process.exitCode = 1;
  }

  const state = sessionStateFromGrant({ session: res, keyId: res.keyId, keyHash: res.keyHash, policy, grantTxHash: res.transactionHash });
  const saved = await recordVerifiedGrant(state, localDeps());
  console.log(`Stored     session ${saved.id} (RPC-verified) in the local store`);

  if (!envSessionKey) {
    console.log("\n=== NEW SESSION KEY (shown once; store it now, never commit it) ===");
    console.log(`ALTANA_SESSION_PRIVATE_KEY=${sessionKey}`);
    console.log("===================================================================");
  }
  if (hasFlag("sync")) await syncToLive({ altanaSession: saved });
});
