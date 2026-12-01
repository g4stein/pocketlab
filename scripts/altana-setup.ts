/**
 * Create/load the Altana smart agentic wallet and grant the scoped session key
 * (Celo mainnet 42220). OWNER-ONLY: run on your machine, never on Vercel.
 *
 * DRY RUN by default: sizes the caps from live Textile previews, prints the
 * full policy and the relay's quote for the grant. Nothing is signed or sent.
 *
 *   npm run altana:setup -- --new-session-key # print a NEW session key; put it in .env.local first
 *   npm run altana:setup                      # dry run
 *   npm run altana:setup -- --send            # grant on mainnet
 *   npm run altana:setup -- --send --sync     # …and push the verified session to POCKETLAB_URL
 *
 * Policy (all enforced on-chain by the Altana account):
 *   spend   ALTANA_SESSION_SPEND_CAP_USDT per ALTANA_SESSION_SPEND_PERIOD (fees in USD₮ count too)
 *           + one cap per local token = live preview(USD₮ cap) × 1.25 (fallback bounds on no_quote)
 *   calls   transfer on USD₮/cNGN/wBRL/wARS/wMXN/wCOP/IDRX, approve on USD₮, Permit2 approve,
 *           Textile LimitOrderReactor + VaultOrderExecutor
 *   expiry  now + ALTANA_SESSION_TTL_HOURS
 *
 * `--send` refuses to run unless ALTANA_SESSION_PRIVATE_KEY is already in
 * .env.local, so the key a grant authorizes can never exist only in memory.
 * Create one with --new-session-key. The key is never written to the data store.
 *
 * Altana grants carry no ERC-8021 tag (the SDK tags session executes only). The
 * grant is recorded after checking on Celo that it succeeded, belongs to the
 * agent wallet, and that the account holds the key.
 */
import { envOrNull, hasFlag, requireEnv, run } from "./_env";
import { localDeps, requireDurableStore, syncToLive, txLine } from "./_owner";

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
  if (hasFlag("new-session-key")) {
    const key = generatePrivateKey();
    console.log("New Altana session key. Nothing was sent.");
    console.log(`Session address ${signerFromPrivateKey(key).address}`);
    console.log("\nPut this line in .env.local now (replace the empty one), save, then run the dry run again:\n");
    console.log(`ALTANA_SESSION_PRIVATE_KEY=${key}`);
    console.log("\nNever paste it anywhere else. Add it to Vercel (Production) after the grant succeeds.");
    return;
  }
  const send = hasFlag("send");
  const admin = getAltanaAdminClient(requireEnv("AGENT_PRIVATE_KEY"));
  const wallet = admin.wallet.address;
  const envWallet = envOrNull("AGENT_WALLET_ADDRESS");
  if (envWallet && envWallet.toLowerCase() !== wallet.toLowerCase()) {
    throw new Error(`AGENT_WALLET_ADDRESS ${envWallet} is not the admin key's address ${wallet} (EIP-7702: they must match)`);
  }

  const envSessionKey = envOrNull("ALTANA_SESSION_PRIVATE_KEY");
  if (send && !envSessionKey) {
    throw new Error("--send needs ALTANA_SESSION_PRIVATE_KEY in .env.local first, so the granted key is saved before anything is sent. Run with --new-session-key, save the line it prints, then retry.");
  }
  if (envSessionKey && !/^0x[0-9a-fA-F]{64}$/.test(envSessionKey)) throw new Error("ALTANA_SESSION_PRIVATE_KEY must be 0x followed by 64 hex characters");
  if (send) console.log(`Store      ${requireDurableStore()}`);
  // Dry run without a saved key: a throwaway key, only to price the grant.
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
  if (!tag.ok) console.warn(`Could not re-read the grant yet (${tag.message}); it is still verified below.`);
  else console.log(`ERC-8021   ${tag.verdict}${tag.codes.length ? ` · codes ${tag.codes.join(",")}` : " · Altana grants carry no tag (only session executes are tagged)"}`);

  const state = sessionStateFromGrant({ session: res, keyId: res.keyId, keyHash: res.keyHash, policy, grantTxHash: res.transactionHash });
  const saved = await recordVerifiedGrant(state, localDeps());
  console.log(`Stored     session ${saved.id} (RPC-verified: tx succeeded, agent wallet, key held on-chain)`);
  console.log("\nNext: add ALTANA_SESSION_PRIVATE_KEY (the value already in .env.local) to Vercel Production and redeploy.");
  if (hasFlag("sync")) await syncToLive({ altanaSession: saved });
});
