/**
 * Textile FX corridor payout to a tester, through the Altana session key
 * (Celo mainnet). OWNER-ONLY (local).
 *
 *   npm run textile:payout -- --to wBRL --amount 2.50 --recipient 0x… [--case case_…]
 *        [--send] [--eip191] [--sync]
 *
 * DRY RUN by default: a keyless RFQ v2 preview (rate, expected output, Ripio
 * link). No firm quote is requested, because a firm quote locks maker inventory.
 *
 * --send:
 *   1. firm quote for the agent wallet as taker, includeAttribution: false.
 *      With TEXTILE_API_KEY: bearer key. Without: a TakerControl proof signed by
 *      AGENT_PRIVATE_KEY (EIP-712; --eip191 for the personal_sign text form),
 *      sent only if Textile asks (proof_of_control_required). Signing moves nothing.
 *   2. Altana execute: [approve(spender, 0)?, approve(spender, takerPays), swap]
 *   3. Altana execute: ERC-20 transfer of the received amount to --recipient
 *   4. both hashes verified (receipt, Transfer logs, altana,celo_66e4368ef8c6), stored,
 *      Ripio link for wARS/wBRL/wMXN/wCOP. --sync pushes both receipts to POCKETLAB_URL.
 */
import { argValue, envOrNull, hasFlag, requireEnv, run } from "./_env";
import { localDeps, syncToLive, txLine } from "./_owner";

import { parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { TOKENS } from "@/lib/celo-config";
import { defaultReadAllowance, settleTextilePayout } from "@/lib/server/textile-settle";
import { atomicToDecimal, defaultTextileDeps, isTextileCorridorToken, previewQuote, signTakerProof, type TakerSigner } from "@/lib/textile-fx";

run(async () => {
  const to = argValue("to");
  const recipient = argValue("recipient");
  const amountRaw = argValue("amount");
  if (!to || !isTextileCorridorToken(to) || !recipient || !amountRaw || !/^\d+(\.\d{1,6})?$/.test(amountRaw)) {
    throw new Error("Usage: --to cNGN|wARS|wBRL|wMXN|wCOP|IDRX --amount <USD₮, e.g. 2.50> --recipient 0x… [--case id] [--send] [--eip191] [--sync]");
  }
  const amountUsdt = parseUnits(amountRaw, 6).toString();
  const caseId = argValue("case") ?? undefined;

  const preview = await previewQuote({ to, amountUsdtAtomic: amountUsdt, recipient });
  console.log(`Corridor   USD₮ → ${TOKENS[to].displaySymbol} (${TOKENS[to].decimals} decimals) on Celo 42220`);
  if (preview.status !== "preview" || !preview.buyAmount) {
    console.log(`Preview    no_quote (${preview.noQuoteReason}${preview.retryAfterMs ? `, retry in ${preview.retryAfterMs} ms` : ""})`);
    if (hasFlag("send")) process.exitCode = 1;
    return;
  }
  console.log(`Preview    ${amountRaw} USD₮ → ≈ ${atomicToDecimal(preview.buyAmount, TOKENS[to].decimals, 4)} ${TOKENS[to].displaySymbol} · 1 USD₮ = ${preview.rate}`);
  console.log(`Recipient  ${recipient}`);
  if (preview.ripioUrl) console.log(`Ripio      ${preview.ripioUrl}`);

  if (!hasFlag("send")) {
    console.log("\nDry run: no firm quote, nothing signed or sent. Re-run with --send to settle on Celo mainnet.");
    return;
  }

  const textile = defaultTextileDeps();
  const deps = localDeps();
  let signProof: (() => ReturnType<typeof signTakerProof>) | undefined;
  if (!textile.apiKey) {
    const account = privateKeyToAccount(requireEnv("AGENT_PRIVATE_KEY") as Hex);
    if (account.address.toLowerCase() !== deps.wallet.toLowerCase()) throw new Error("AGENT_PRIVATE_KEY does not control AGENT_WALLET_ADDRESS");
    const signer: TakerSigner = {
      address: account.address,
      signTypedData: (td) => account.signTypedData(td),
      signMessage: (message) => account.signMessage({ message }),
    };
    const scheme = hasFlag("eip191") ? "eip191" : "eip712";
    signProof = () => signTakerProof(signer, scheme);
    console.log(`Auth       keyless takerProof (${scheme}), signed by the wallet's admin key only if Textile asks`);
  } else {
    console.log("Auth       TEXTILE_API_KEY (bearer)");
  }
  if (envOrNull("TEXTILE_API_URL")) console.log(`Textile    ${textile.apiUrl}`);

  const r = await settleTextilePayout({ to, amountUsdtAtomic: amountUsdt, recipient, caseId }, { altana: deps, textile, signProof, readAllowance: defaultReadAllowance });
  console.log(`\nRFQ        ${r.quote.rfqId} · takerPays ${atomicToDecimal(r.quote.takerPays, 6)} USD₮ · spender ${r.quote.spender}`);
  console.log(txLine("Swap tx", r.swap.txHash));
  console.log(`           received ${atomicToDecimal(r.swap.received, TOKENS[to].decimals, 6)} ${TOKENS[to].displaySymbol} · tag ${r.swap.receipt.attributionCodes.join(",")} · reported ${r.swap.reportedToTextile}`);
  console.log(txLine("Payout tx", r.payout.txHash));
  console.log(`           tag ${r.payout.attribution.codes.join(",")} (${r.payout.attribution.verdict}) · spent this period ${r.payout.spentInPeriod}`);
  if (r.ripioUrl) console.log(`Ripio      ${r.ripioUrl}`);
  if (!r.payout.attribution.combinedAltana || !r.swap.receipt.attributionVerified) process.exitCode = 1;

  if (hasFlag("sync")) await syncToLive({ receipts: [r.swap.receipt, r.payout.receipt] });
});
