/**
 * Pure helpers for the buyer wallet on /order (no React, no window): links that
 * open PocketLab inside a wallet app's own browser, and the JSON-RPC methods
 * that need the person to approve something in their wallet.
 */

export interface WalletAppLink {
  id: "metamask" | "trust";
  name: string;
  href: string;
}

/**
 * Open `pageUrl` (https only) inside the MetaMask or Trust Wallet app browser.
 * There the wallet is injected, so connect and every signature happen in one app.
 *   MetaMask: https://metamask.app.link/dapp/<host><path><query>
 *   Trust:    https://link.trustwallet.com/open_url?coin_id=60&url=<encoded url>
 */
export function walletAppLinks(pageUrl: string): WalletAppLink[] {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return [];
  }
  if (u.protocol !== "https:") return [];
  const bare = `${u.host}${u.pathname}${u.search}`;
  return [
    { id: "metamask", name: "MetaMask", href: `https://metamask.app.link/dapp/${bare}` },
    { id: "trust", name: "Trust Wallet", href: `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(u.href)}` },
  ];
}

/** Requests the person must approve in the wallet app (they leave the browser tab for these). */
const APPROVAL_METHODS = new Set([
  "eth_signTypedData_v4",
  "eth_signTypedData",
  "personal_sign",
  "eth_sign",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
  "eth_sendTransaction",
]);

export const needsWalletApproval = (method: string) => APPROVAL_METHODS.has(method);

/**
 * The link that brings the connected wallet app to the front for an approval,
 * from the WalletConnect session's peer metadata. Native scheme first (opens the
 * app directly), universal link as a fallback. Only app schemes and https.
 */
export function walletRedirectLink(redirect: { native?: string; universal?: string } | undefined): string | null {
  const candidates = [redirect?.native, redirect?.universal].filter((x): x is string => typeof x === "string" && x.length > 0);
  for (const c of candidates) {
    try {
      const u = new URL(c);
      if (u.protocol === "javascript:" || u.protocol === "data:" || u.protocol === "http:" || u.protocol === "file:") continue;
      return c;
    } catch {
      // not a URL
    }
  }
  return null;
}
