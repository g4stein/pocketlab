"use client";

/**
 * Injected browser wallet (MetaMask, Trust Wallet, Valora, Rabby…) on Celo
 * mainnet, and x402 payments signed by it. The wallet only signs: an EIP-3009
 * authorization for each x402 payment (the Celo facilitator settles it and
 * pays the gas) and plain EIP-191 messages for unlock re-reads and accepts.
 * It never sends a transaction from this page.
 */
import { useCallback, useEffect, useState } from "react";
import { createPublicClient, createWalletClient, custom, erc20Abi, getAddress, type Address, type EIP1193Provider } from "viem";
import { celo } from "viem/chains";

import { BUYER_HEADERS, buyerAuthMessage, type BuyerAction } from "@/lib/buyer-auth-message";
import { CELO_CAIP2, X402_ASSETS } from "@/lib/celo-config";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export type WalletState =
  | { status: "unavailable" }
  | { status: "disconnected" }
  | { status: "connecting" }
  | { status: "connected"; address: Address; chainId: number };

function provider(): EIP1193Provider | null {
  return typeof window !== "undefined" && window.ethereum ? window.ethereum : null;
}

export function walletClient(address: Address) {
  const p = provider();
  if (!p) throw new Error("No browser wallet found");
  return createWalletClient({ account: address, chain: celo, transport: custom(p) });
}

/** Reads go through the wallet's own RPC, so no extra endpoint or CORS setup is needed. */
export function walletPublicClient() {
  const p = provider();
  if (!p) throw new Error("No browser wallet found");
  return createPublicClient({ chain: celo, transport: custom(p) });
}

export function useInjectedWallet() {
  const [state, setState] = useState<WalletState>({ status: "disconnected" });
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async (request: boolean) => {
    const p = provider();
    if (!p) return setState({ status: "unavailable" });
    try {
      const accounts = (await p.request({ method: request ? "eth_requestAccounts" : "eth_accounts" })) as string[];
      if (!accounts.length) return setState({ status: "disconnected" });
      const chainId = Number(await p.request({ method: "eth_chainId" }));
      setState({ status: "connected", address: getAddress(accounts[0]), chainId });
    } catch (err) {
      setError(isUserRejection(err) ? "You declined the connection in your wallet. Nothing was shared." : err instanceof Error ? err.message : "The wallet refused the connection");
      setState({ status: "disconnected" });
    }
  }, []);

  useEffect(() => {
    const p = provider();
    // read() sets state after an await, never synchronously inside the effect.
    void Promise.resolve().then(() => read(false));
    if (!p) return;
    const onChange = () => void read(false);
    p.on?.("accountsChanged", onChange);
    p.on?.("chainChanged", onChange);
    return () => {
      p.removeListener?.("accountsChanged", onChange);
      p.removeListener?.("chainChanged", onChange);
    };
  }, [read]);

  const connect = useCallback(async () => {
    setError(null);
    setState({ status: "connecting" });
    await read(true);
  }, [read]);

  /** Switches (or adds) Celo mainnet in the wallet. */
  const switchToCelo = useCallback(async () => {
    const p = provider();
    if (!p || state.status !== "connected") return;
    setError(null);
    const failed = (err: unknown) =>
      setError(isUserRejection(err) ? "You declined the network switch in your wallet." : err instanceof Error ? err.message.split("\n")[0].slice(0, 200) : "Could not switch to Celo");
    try {
      await walletClient(state.address).switchChain({ id: celo.id });
    } catch (switchErr) {
      // Add Celo only when the wallet does not know it (EIP-3085 / 4902); a declined switch is not asked twice.
      if (!isUnknownChain(switchErr)) {
        failed(switchErr);
      } else {
        try {
          await walletClient(state.address).addChain({ chain: celo });
        } catch (err) {
          failed(err);
        }
      }
    }
    await read(false);
  }, [read, state]);

  return { state, error, connect, switchToCelo, onCelo: state.status === "connected" && state.chainId === celo.id };
}

/** True when the user declined in the wallet (EIP-1193 code 4001), anywhere in the error's cause chain. */
export function isUserRejection(err: unknown): boolean {
  for (let e = err, i = 0; e && typeof e === "object" && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    const x = e as { code?: unknown; name?: unknown; message?: unknown };
    if (x.code === 4001 || x.name === "UserRejectedRequestError" || (typeof x.message === "string" && /user (rejected|denied)/i.test(x.message))) return true;
  }
  return false;
}

/** True when the wallet does not know the chain yet (EIP-1193 code 4902), anywhere in the error's cause chain. */
function isUnknownChain(err: unknown): boolean {
  if (isUserRejection(err)) return false;
  for (let e = err, i = 0; e && typeof e === "object" && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    const x = e as { code?: unknown; name?: unknown; message?: unknown };
    if (x.code === 4902 || x.name === "SwitchChainError" || (typeof x.message === "string" && /unrecognized chain|unknown chain|chain .*not (been )?added/i.test(x.message))) return true;
  }
  return false;
}

/** USD₮ / USDC / USA₮ balances of `address`, atomic (6 decimals). */
export async function stablecoinBalances(address: Address): Promise<Record<string, bigint>> {
  const client = walletPublicClient();
  const out: Record<string, bigint> = {};
  await Promise.all(
    X402_ASSETS.map(async (a) => {
      try {
        out[a.symbol] = await client.readContract({ address: a.address, abi: erc20Abi, functionName: "balanceOf", args: [address] });
      } catch {
        out[a.symbol] = BigInt(0);
      }
    }),
  );
  return out;
}

export interface PaidResult<T> {
  ok: boolean;
  status: number;
  body: T | null;
  /** Settlement tx hash from the PAYMENT-RESPONSE header, when present. */
  txHash: string | null;
}

/**
 * POSTs to a PocketLab x402 route and pays the 402 from the connected wallet,
 * in `assetSymbol`, never more than `maxAtomic`. Extra headers ride along on
 * both the unpaid and the paid request.
 */
export async function payX402<T>(args: {
  url: string;
  body?: unknown;
  address: Address;
  assetSymbol: string;
  maxAtomic: string;
  headers?: Record<string, string>;
  /** Called once the wallet has signed the authorization, before the facilitator settles (UI state only). */
  onSigned?: () => void;
}): Promise<PaidResult<T>> {
  const [{ x402Client }, { registerExactEvmScheme }, { wrapFetchWithPayment }, { decodePaymentResponseHeader }] = await Promise.all([
    import("@x402/core/client"),
    import("@x402/evm/exact/client"),
    import("@x402/fetch"),
    import("@x402/core/http"),
  ]);
  const asset = X402_ASSETS.find((a) => a.symbol === args.assetSymbol);
  if (!asset) throw new Error(`Unsupported asset ${args.assetSymbol}`);

  const wallet = walletClient(args.address);
  const signer = {
    address: args.address,
    signTypedData: async (m: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }) => {
      const sig = await wallet.signTypedData({ account: args.address, domain: m.domain, types: m.types, primaryType: m.primaryType, message: m.message } as Parameters<typeof wallet.signTypedData>[0]);
      args.onSigned?.();
      return sig;
    },
  };
  const client = new x402Client((_v, reqs) => {
    const pick = reqs.find((r) => r.network === CELO_CAIP2 && r.asset.toLowerCase() === asset.address.toLowerCase());
    if (!pick) throw new Error(`PocketLab does not offer ${asset.displaySymbol} on Celo`);
    return pick;
  });
  client.setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network: CELO_CAIP2, asset: asset.address, maxAmountPerPayment: args.maxAtomic }] });
  registerExactEvmScheme(client, { signer });

  const res = await wrapFetchWithPayment(fetch, client)(args.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...(args.headers ?? {}) },
    body: args.body === undefined ? undefined : JSON.stringify(args.body),
  });
  const body = (await res.json().catch(() => null)) as T | null;
  let txHash: string | null = null;
  const header = res.headers.get("payment-response");
  if (header) {
    try {
      const s = decodePaymentResponseHeader(header);
      txHash = /^0x[0-9a-fA-F]{64}$/.test(s.transaction) ? s.transaction : null;
    } catch {
      txHash = null;
    }
  }
  return { ok: res.ok, status: res.status, body, txHash };
}

/** A readable error for a failed paid request (PocketLab envelope, or the facilitator's `{ error }`). */
export function paidError(status: number, body: unknown): { ok: false; code: "PAYMENT_FAILED" | "INTERNAL"; message: string } & Record<string, unknown> {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.code === "string" && typeof b.message === "string") return { ...(b as object), ok: false } as never;
    if (typeof b.error === "string") {
      const reason = b.error === "insufficient_funds" ? "Not enough balance in this wallet for the payment (pick another stablecoin or top up on Celo). Nothing was charged." : `Payment refused: ${b.error}. Nothing was charged.`;
      return { ok: false, code: "PAYMENT_FAILED", message: reason };
    }
  }
  return { ok: false, code: status === 402 ? "PAYMENT_FAILED" : "INTERNAL", message: `HTTP ${status}` };
}

/** EIP-191 buyer signature headers for a free unlock re-read or an accept. */
export async function buyerHeaders(address: Address, action: BuyerAction, orderId: string, submissionId?: string): Promise<Record<string, string>> {
  const timestampMs = Date.now();
  const signature = await walletClient(address).signMessage({ account: address, message: buyerAuthMessage({ action, orderId, timestampMs, submissionId }) });
  return { [BUYER_HEADERS.address]: address, [BUYER_HEADERS.timestamp]: String(timestampMs), [BUYER_HEADERS.signature]: signature };
}
