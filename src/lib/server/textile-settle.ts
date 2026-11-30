/**
 * One Textile FX corridor payout, end to end, through the Altana session key:
 *
 *   1. firm RFQ v2 quote for the agent wallet as taker (includeAttribution: false)
 *   2. Altana execute #1: [approve(spender,0)?, approve(spender,takerPays), swap]  → tag on the swap
 *   3. receipt + ERC-8021 check, Transfer logs give the exact local amount received
 *   4. report the hash to Textile (courtesy)
 *   5. Altana execute #2: ERC-20 transfer of that amount to the tester  → tag on the payout
 *   6. store `textile_swap` + `payout_transfer` (with `ripioUrl` for LatAm corridors)
 *
 * Two executes keep a tagged tx for the conversion AND for the payout
 * (Altana tags only the last call with data in a batch).
 */
import "server-only";

import { erc20Abi, isAddress, type Address, type Hex } from "viem";

import { CONTRACTS, TOKENS } from "@/lib/celo-config";
import { getCeloPublicClient } from "@/lib/attribution";
import { AltanaExecutionError, executeScopedTokenPayout, runScopedCalls, type AltanaRuntimeDeps, type ScopedPayoutResult } from "@/lib/altana";
import { isRipioToken, ripioRampUrl } from "@/lib/ripio";
import { transferredAmount } from "@/lib/server/tx-validate";
import { newId, type ReceiptEvent } from "@/lib/store";
import {
  buildSwapCalls,
  cancelRfq,
  isTextileCorridorToken,
  MIN_ACCEPT_MARGIN_MS,
  reportRfqTx,
  requestFirmQuote,
  TextileError,
  type FirmQuote,
  type TakerProof,
  type TextileCorridorToken,
  type TextileDeps,
} from "@/lib/textile-fx";

export interface SettleDeps {
  altana: AltanaRuntimeDeps;
  textile: TextileDeps;
  /** Keyless path only (local script): signs TakerControl with the taker wallet. */
  signProof?: () => Promise<TakerProof>;
  readAllowance(owner: Address, spender: Address): Promise<bigint>;
}

export function defaultReadAllowance(owner: Address, spender: Address): Promise<bigint> {
  return getCeloPublicClient().readContract({ address: TOKENS.USDT.address, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
}

export interface SettleInput {
  to: TextileCorridorToken;
  amountUsdtAtomic: string;
  /** The tester's external wallet. */
  recipient: string;
  caseId?: string;
  runId?: string;
}

export interface SettleResult {
  quote: Pick<FirmQuote, "rfqId" | "takerPays" | "buyAmount" | "rateRay" | "spender"> & { expiresAt: string };
  swap: { txHash: Hex; receipt: ReceiptEvent; received: string; reportedToTextile: boolean };
  payout: ScopedPayoutResult;
  ripioUrl: string | null;
}

/** Thrown after the swap landed but the payout did not: funds are in the agent wallet. */
export class PartialSettlementError extends Error {
  constructor(
    message: string,
    readonly swapTxHash: Hex,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "PartialSettlementError";
  }
}

export async function settleTextilePayout(input: SettleInput, deps: SettleDeps): Promise<SettleResult> {
  if (!isTextileCorridorToken(input.to)) throw new TextileError(`Unsupported corridor USD₮ → ${input.to}`, 400, "BAD_REQUEST");
  if (!isAddress(input.recipient)) throw new TextileError("recipient is not an address", 400, "BAD_REQUEST");
  const wallet = deps.altana.wallet;
  if (input.recipient.toLowerCase() === wallet.toLowerCase()) throw new TextileError("The payout must reach a wallet outside PocketLab", 400, "BAD_REQUEST");

  const quote = await requestFirmQuote({ to: input.to, amountUsdtAtomic: input.amountUsdtAtomic, taker: wallet, signProof: deps.signProof }, deps.textile);
  const allowance = await deps.readAllowance(wallet, quote.spender);
  const calls = buildSwapCalls(quote, allowance);
  if (quote.expiresAtMs - deps.altana.nowMs() < MIN_ACCEPT_MARGIN_MS) {
    await cancelRfq(quote, deps.textile);
    throw new TextileError("The firm quote expired before it could be sent. Request a new one.", 503, "UPSTREAM_ERROR");
  }

  let exec;
  try {
    exec = await runScopedCalls(calls, { token: "USDT", to: quote.spender, amount: quote.takerPays }, deps.altana);
  } catch (err) {
    await cancelRfq(quote, deps.textile);
    throw err;
  }

  const received = transferredAmount(exec.logs, input.to, { to: wallet });
  const spent = transferredAmount(exec.logs, "USDT", { from: wallet });
  if (received <= BigInt(0)) throw new AltanaExecutionError(`Swap ${exec.txHash} landed but delivered no ${input.to} to the wallet`, { txHash: exec.txHash });
  const reported = await reportRfqTx(quote, exec.txHash, deps.textile);

  const swapReceipt: ReceiptEvent = {
    id: newId("rcpt"),
    createdAt: new Date(deps.altana.nowMs()).toISOString(),
    kind: "textile_swap",
    chainId: 42220,
    txHash: exec.txHash,
    callsId: exec.callsId,
    from: wallet,
    to: quote.spender,
    token: "USDT",
    amount: (spent > BigInt(0) ? spent : quote.takerPays).toString(),
    attributionCodes: exec.tag.codes,
    attributionVerified: exec.tag.verdict === "match" && exec.tag.credited,
    ...(input.caseId ? { caseId: input.caseId } : {}),
    ...(input.runId ? { runId: input.runId } : {}),
    meta: {
      detail: `USD₮ → ${TOKENS[input.to].displaySymbol} · Textile FX RFQ v2`,
      rfqId: quote.rfqId,
      buyToken: input.to,
      buyAmount: received.toString(),
      quotedBuyAmount: quote.buyAmount.toString(),
      rateRay: quote.rateRay,
      spender: quote.spender,
      spenderLabel: quote.spender.toLowerCase() === CONTRACTS.textileVaultOrderExecutor.toLowerCase() ? "VaultOrderExecutor" : "LimitOrderReactor",
      recipient: input.recipient,
    },
  };
  await deps.altana.store.update((db) => {
    db.receipts.push(swapReceipt);
  });

  const ripioUrl = isRipioToken(input.to) ? ripioRampUrl({ token: input.to, amount: received.toString(), address: input.recipient }) : null;
  let payout: ScopedPayoutResult;
  try {
    payout = await executeScopedTokenPayout(
      {
        token: input.to,
        to: input.recipient,
        amountAtomic: received,
        caseId: input.caseId,
        runId: input.runId,
        meta: { detail: `Textile FX payout · ${TOKENS[input.to].displaySymbol}`, swapTxHash: exec.txHash, rfqId: quote.rfqId, ...(ripioUrl ? { ripioUrl } : {}) },
      },
      deps.altana,
    );
  } catch (err) {
    throw new PartialSettlementError(`Swap ${exec.txHash} settled, but the payout failed: ${err instanceof Error ? err.message : String(err)}`, exec.txHash, err);
  }

  return {
    quote: { rfqId: quote.rfqId, takerPays: quote.takerPays, buyAmount: quote.buyAmount, rateRay: quote.rateRay, spender: quote.spender, expiresAt: new Date(quote.expiresAtMs).toISOString() },
    swap: { txHash: exec.txHash, receipt: swapReceipt, received: received.toString(), reportedToTextile: reported },
    payout,
    ripioUrl,
  };
}
