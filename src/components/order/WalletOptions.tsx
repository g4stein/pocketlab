"use client";

import { ExternalLink, QrCode, Wallet } from "lucide-react";
import { useEffect, useState } from "react";

import { useWalletPrompt } from "@/lib/client/wallet";
import { walletAppLinks, type WalletAppLink } from "@/lib/wallet-links";

/**
 * The other ways to connect, under the main "Connect wallet" button:
 *   - with a wallet in this browser: WalletConnect instead (a wallet on another device);
 *   - on a phone without one: open PocketLab inside the MetaMask or Trust Wallet app,
 *     where connect and every signature happen in the same app;
 *   - on a desktop without one: the button already shows a QR code for a phone wallet.
 * Agents pay over x402 and need none of this.
 */
export function WalletOptions({ hasInjected, onWalletConnect, busy }: { hasInjected: boolean; onWalletConnect: () => void; busy: boolean }) {
  const [env, setEnv] = useState<{ phone: boolean; links: WalletAppLink[] } | null>(null);
  useEffect(() => {
    void Promise.resolve().then(() => setEnv({ phone: /Android|iPhone|iPod/i.test(navigator.userAgent), links: walletAppLinks(window.location.href) }));
  }, []);
  if (!env) return null;

  if (hasInjected) {
    return (
      <p className="text-[13px] text-ink-2">
        Wallet on another device?{" "}
        <button type="button" className="link" disabled={busy} onClick={onWalletConnect}>
          Use WalletConnect
        </button>
      </p>
    );
  }
  if (!env.phone) {
    return (
      <p className="flex items-start gap-2 text-[13px] text-ink-2">
        <QrCode className="ic mt-0.5 shrink-0" aria-hidden strokeWidth={1.6} />
        <span>No wallet extension here: Connect wallet shows a QR code. Scan it with MetaMask or Trust Wallet on your phone and approve there. An agent can pay over x402 instead: see below.</span>
      </p>
    );
  }
  return (
    <div className="grid gap-2">
      <p className="text-[13px] text-ink-2">Connect wallet lists your wallet apps: pick one, approve in the app, then come back here. If that doesn&apos;t work, open PocketLab inside the wallet app:</p>
      <div className="flex flex-wrap gap-2">
        {env.links.map((l) => (
          <a key={l.id} className="btn ghost btn-sm" href={l.href} rel="noopener">
            <ExternalLink className="ic" aria-hidden strokeWidth={1.6} />
            Open in {l.name}
          </a>
        ))}
      </div>
    </div>
  );
}

/** Shown while a WalletConnect request waits in the wallet app (Order and My Orders alike). */
export function WalletPromptBar() {
  const prompt = useWalletPrompt();
  if (!prompt) return null;
  return (
    <div className="wallet-prompt" role="status" aria-live="polite">
      <Wallet className="ic shrink-0" aria-hidden strokeWidth={1.6} />
      <p className="min-w-0 flex-1 text-[14px]">Approve in {prompt.wallet}, then come back to this tab.</p>
      {prompt.link && (
        <a className="btn btn-sm" href={prompt.link}>
          Open {prompt.wallet}
        </a>
      )}
    </div>
  );
}
