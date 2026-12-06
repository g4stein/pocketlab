"use client";

/**
 * The buyer's wallet on Celo mainnet: an injected wallet (extension, or a wallet
 * app's own browser) or a WalletConnect session (walletconnect.ts), and x402
 * payments signed by it. The wallet only signs: an EIP-3009
 * authorization for each x402 payment (the Celo facilitator settles it and
 * pays the gas) and plain EIP-191 messages for unlock re-reads and accepts.
 * It never sends a transaction from this page.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPublicClient, createWalletClient, custom, erc20Abi, getAddress, type Address, type EIP1193Provider } from "viem";
import { celo } from "viem/chains";

import { BUYER_HEADERS, buyerAuthMessage, type BuyerAction } from "@/lib/buyer-auth-message";
import { CELO_CAIP2, X402_ASSETS } from "@/lib/celo-config";
import { connectWalletConnect, disconnectWalletConnect, isPickerClosed, restoreWalletConnect, walletPromptStore, type WalletPrompt } from "@/lib/client/walletconnect";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export type WalletState =
  | { status: "disconnected" }
  | { status: "connecting" }
  | { status: "connected"; address: Address; chainId: number };

export type WalletKind = "injected" | "walletconnect";

/**
 * The one wallet every buyer action signs with: the WalletConnect session once
 * the buyer picked one, else the injected wallet. Order, unlock, accept and
 * retest all read it through provider(), so they always use the same signer.
 */
let active: { kind: WalletKind; provider: EIP1193Provider; wallet: string | null } | null = null;

const injected = (): EIP1193Provider | null => (typeof window !== "undefined" && window.ethereum ? window.ethereum : null);

function provider(): EIP1193Provider | null {
  return active?.provider ?? injected();
}

export function walletClient(address: Address) {
  const p = provider();
  if (!p) throw new Error("No wallet connected");
  return createWalletClient({ account: address, chain: celo, transport: custom(p) });
}

/** Reads go through the wallet's own RPC (WalletConnect: forno), so no extra endpoint or CORS setup is needed. */
export function walletPublicClient() {
  const p = provider();
  if (!p) throw new Error("No wallet connected");
  return createPublicClient({ chain: celo, transport: custom(p) });
}

/** Set when the buyer disconnected an injected wallet, so the page stops reading its accounts until they connect again. */
const INJECTED_OFF = "pocketlab.injected-off";

export function useBuyerWallet() {
  const [state, setState] = useState<WalletState>({ status: "disconnected" });
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<WalletKind | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [hasInjected, setHasInjected] = useState(false);
  /** Bumped whenever the active provider changes, so the event listeners re-attach. */
  const [epoch, setEpoch] = useState(0);

  const read = useCallback(async (request: boolean) => {
    const p = provider();
    if (!p || (!active && !request && localStorage.getItem(INJECTED_OFF))) return setState({ status: "disconnected" });
    try {
      const accounts = (await p.request({ method: request ? "eth_requestAccounts" : "eth_accounts" })) as string[];
      if (!accounts.length) return setState({ status: "disconnected" });
      const chainId = Number(await p.request({ method: "eth_chainId" }));
      setState({ status: "connected", address: getAddress(accounts[0]), chainId });
    } catch (err) {
      setError(isUserRejection(err) ? "You declined the connection in your wallet. Nothing was shared." : err instanceof Error ? err.message.split("\n")[0].slice(0, 200) : "The wallet refused the connection");
      setState({ status: "disconnected" });
    }
  }, []);

  const activate = useCallback((next: typeof active) => {
    active = next;
    setKind(next?.kind ?? (injected() ? "injected" : null));
    setWalletName(next?.wallet ?? null);
    setEpoch((e) => e + 1);
  }, []);

  // First load: restore an earlier WalletConnect session, else read the injected wallet (never prompts).
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(async () => {
      setHasInjected(Boolean(injected()));
      const wc = await restoreWalletConnect();
      if (!alive) return;
      if (wc) activate({ kind: "walletconnect", provider: wc.provider, wallet: wc.wallet });
      else if (injected()) setKind("injected");
      await read(false);
    });
    return () => {
      alive = false;
    };
  }, [activate, read]);

  // Account, network and session changes in the wallet refresh the page's view of it.
  useEffect(() => {
    const p = provider();
    if (!p) return;
    const onChange = () => void read(false);
    const onGone = () => {
      if (active?.kind !== "walletconnect") return;
      void disconnectWalletConnect();
      activate(null);
      setState({ status: "disconnected" });
    };
    p.on?.("accountsChanged", onChange);
    p.on?.("chainChanged", onChange);
    p.on?.("disconnect", onGone as never);
    return () => {
      p.removeListener?.("accountsChanged", onChange);
      p.removeListener?.("chainChanged", onChange);
      p.removeListener?.("disconnect", onGone as never);
    };
  }, [read, activate, epoch]);

  /** The wallet in this browser (extension, or the wallet app's own browser). */
  const connect = useCallback(async () => {
    setError(null);
    if (!injected()) return;
    localStorage.removeItem(INJECTED_OFF);
    if (active) {
      await disconnectWalletConnect();
      activate(null);
    }
    setState({ status: "connecting" });
    await read(true);
  }, [read, activate]);

  /** The WalletConnect picker: a wallet app on this phone, or a QR code on a desktop. */
  const connectWalletConnectFlow = useCallback(async () => {
    setError(null);
    setState({ status: "connecting" });
    try {
      const wc = await connectWalletConnect();
      activate({ kind: "walletconnect", provider: wc.provider, wallet: wc.wallet });
      await read(false);
    } catch (err) {
      if (!isPickerClosed(err)) {
        setError(isUserRejection(err) ? "You declined the connection in your wallet. Nothing was shared." : "WalletConnect could not connect. Try again, or open PocketLab inside your wallet app.");
      }
      await read(false);
    }
  }, [read, activate]);

  const disconnect = useCallback(async () => {
    setError(null);
    if (active?.kind === "walletconnect") {
      await disconnectWalletConnect();
      activate(null);
    } else {
      localStorage.setItem(INJECTED_OFF, "1");
      await injected()?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] } as never).catch(() => {});
    }
    setState({ status: "disconnected" });
  }, [activate]);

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

  return {
    state,
    error,
    kind,
    /** Name of the WalletConnect wallet app ("Trust Wallet"), when connected through WalletConnect. */
    walletName,
    /** True when this browser has its own wallet (extension or wallet-app browser). */
    hasInjected,
    connect,
    connectWalletConnect: connectWalletConnectFlow,
    disconnect,
    switchToCelo,
    onCelo: state.status === "connected" && state.chainId === celo.id,
  };
}

/** The "Approve in <wallet>" prompt while a WalletConnect request waits in the wallet app. */
export function useWalletPrompt(): WalletPrompt | null {
  return useSyncExternalStore(walletPromptStore.subscribe, walletPromptStore.get, walletPromptStore.getServer);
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
