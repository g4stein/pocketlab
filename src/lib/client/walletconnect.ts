"use client";

/**
 * WalletConnect for buyers on /order who have no injected wallet (regular
 * Chrome or Safari on a phone, a desktop without an extension).
 *
 * The official EthereumProvider shows the WalletConnect wallet picker: on a
 * phone, tapping Trust Wallet or MetaMask opens that app to approve the
 * connection; on a desktop it shows a QR code. Celo mainnet only, no email or
 * social login. The result is a plain EIP-1193 provider, so every signature
 * (the EIP-3009 x402 authorization, the EIP-191 buyer messages) takes exactly the
 * same path as an injected wallet. Nothing here sends a transaction.
 *
 * The library is loaded only when it is needed: when the buyer taps
 * WalletConnect, or when an earlier WalletConnect session is being restored.
 */
import type { EIP1193Provider } from "viem";

import { CELO_DEFAULT_RPC_URL, FEATURED_WALLETS, WALLETCONNECT_PROJECT_ID } from "@/lib/celo-config";
import { needsWalletApproval, walletRedirectLink } from "@/lib/wallet-links";

type WcProvider = Awaited<ReturnType<(typeof import("@walletconnect/ethereum-provider"))["EthereumProvider"]["init"]>>;

const CELO_ID = 42220;
/** Remembers that the last connection was WalletConnect, so a reload restores it. */
const SESSION_FLAG = "pocketlab.wallet";

let wcPromise: Promise<WcProvider> | null = null;

function getWalletConnect(): Promise<WcProvider> {
  if (!wcPromise) {
    wcPromise = import("@walletconnect/ethereum-provider")
      .then(({ EthereumProvider }) =>
        EthereumProvider.init({
          projectId: WALLETCONNECT_PROJECT_ID,
          // Optional, not required: a wallet that does not list Celo still connects, and the page asks it to switch.
          optionalChains: [CELO_ID],
          rpcMap: { [CELO_ID]: CELO_DEFAULT_RPC_URL },
          showQrModal: true,
          metadata: {
            name: "PocketLab",
            description: "A Self-verified person tests your release on a real phone, paid on Celo.",
            url: window.location.origin,
            icons: [`${window.location.origin}/logo.png`],
          },
          qrModalOptions: {
            themeMode: "light",
            explorerRecommendedWalletIds: [FEATURED_WALLETS.trust, FEATURED_WALLETS.metamask],
            themeVariables: { "--wcm-z-index": "1000" },
          },
        }),
      )
      .catch((err) => {
        wcPromise = null;
        throw err;
      });
  }
  return wcPromise;
}

/* -------------------------------------------------------------------------- */
/* "Approve in your wallet" prompt (shared by Order and My Orders)             */
/* -------------------------------------------------------------------------- */

export interface WalletPrompt {
  wallet: string;
  /** Opens the wallet app (from the session's redirect metadata), when it has one. */
  link: string | null;
}

let prompt: WalletPrompt | null = null;
const listeners = new Set<() => void>();
function setPrompt(p: WalletPrompt | null) {
  prompt = p;
  for (const l of listeners) l();
}
export const walletPromptStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  get: () => prompt,
  getServer: () => null,
};

const isPhoneBrowser = () => typeof navigator !== "undefined" && /Android|iPhone|iPod/i.test(navigator.userAgent);

function peerInfo(wc: WcProvider): WalletPrompt {
  const meta = wc.session?.peer.metadata;
  return { wallet: meta?.name || "your wallet", link: walletRedirectLink(meta?.redirect) };
}

/**
 * The WalletConnect provider with one addition: a request that needs the
 * person's approval raises the "Approve in <wallet>" prompt, and on a phone
 * brings the wallet app to the front (the request is already on its way, so the
 * wallet shows it when it opens).
 */
function withApprovalPrompt(wc: WcProvider): EIP1193Provider {
  const request = async (args: { method: string; params?: unknown }) => {
    if (!needsWalletApproval(args.method)) return wc.request(args as never);
    const info = peerInfo(wc);
    setPrompt(info);
    const pending = wc.request(args as never);
    const signing = args.method.startsWith("eth_sign") || args.method === "personal_sign";
    if (signing && info.link && isPhoneBrowser()) {
      const link = info.link;
      setTimeout(() => {
        if (prompt) window.location.href = link;
      }, 400);
    }
    try {
      return await pending;
    } finally {
      setPrompt(null);
    }
  };
  return {
    request,
    on: (event: string, fn: (...a: unknown[]) => void) => wc.on(event as never, fn as never),
    removeListener: (event: string, fn: (...a: unknown[]) => void) => wc.removeListener(event as never, fn as never),
  } as unknown as EIP1193Provider;
}

export interface WalletConnectSession {
  provider: EIP1193Provider;
  wallet: string;
}

/** Opens the WalletConnect picker. Resolves once the person approved in their wallet. */
export async function connectWalletConnect(): Promise<WalletConnectSession> {
  const wc = await getWalletConnect();
  if (!wc.session) await wc.connect({ optionalChains: [CELO_ID] });
  localStorage.setItem(SESSION_FLAG, "walletconnect");
  return { provider: withApprovalPrompt(wc), wallet: peerInfo(wc).wallet };
}

/** Restores the WalletConnect session after a reload, if the last connection used it. */
export async function restoreWalletConnect(): Promise<WalletConnectSession | null> {
  if (typeof localStorage === "undefined" || localStorage.getItem(SESSION_FLAG) !== "walletconnect") return null;
  try {
    const wc = await getWalletConnect();
    if (!wc.session) {
      localStorage.removeItem(SESSION_FLAG);
      return null;
    }
    return { provider: withApprovalPrompt(wc), wallet: peerInfo(wc).wallet };
  } catch {
    return null;
  }
}

export async function disconnectWalletConnect(): Promise<void> {
  localStorage.removeItem(SESSION_FLAG);
  setPrompt(null);
  if (!wcPromise) return;
  try {
    const wc = await wcPromise;
    if (wc.session) await wc.disconnect();
  } catch {
    // the session is gone either way
  }
}

/** True when the picker was closed without connecting (not an error worth showing). */
export function isPickerClosed(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err);
  return /modal closed|connection request reset|user closed|proposal expired/i.test(m);
}
