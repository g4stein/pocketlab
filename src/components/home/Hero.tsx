"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { HeroBenchIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN_ID } from "@/lib/celo-config";

/** Only claims a rail once it has settled on mainnet. */
function SettlePills() {
  const { status } = useSystemStatus();
  return (
    <ul className="pills" aria-label="Settlement rails">
      <li className={status?.x402.configured ? "is-live" : ""}>
        <span aria-hidden className={`dot ${status?.x402.configured ? "" : "opacity-40"}`} />
        x402 · {status?.x402.assets?.length ? status.x402.assets.join(" · ") : "USD₮"}
      </li>
      <li className={status?.latestExternalPayout ? "is-live" : ""}>
        <span aria-hidden className={`dot ${status?.latestExternalPayout ? "" : "opacity-40"}`} />
        Tester payout · Altana session
      </li>
      {status?.latestTextileSwap && (
        <li className="is-live">
          <span aria-hidden className="dot" />
          Textile FX
        </li>
      )}
    </ul>
  );
}

function LivePills() {
  const { status, loading } = useSystemStatus();
  const erc = status?.erc8004AgentId;
  const altana = status?.altana?.status;
  return (
    <ul className="pills" aria-label="Celo mainnet status">
      <li className="is-live">
        <span aria-hidden className="dot" />
        CELO {CELO_CHAIN_ID}
      </li>
      <li className="pill-mono">ERC-8021: {status?.attributionTag ?? CELO_ATTRIBUTION_TAG}</li>
      <li className={erc ? "is-live" : ""}>
        <span aria-hidden className={`dot ${erc ? "" : "opacity-40"}`} />
        {loading ? "ERC-8004 …" : erc ? `ERC-8004 #${erc}` : "ERC-8004 · not registered"}
      </li>
      <li className={altana === "active" ? "is-live" : altana === "revoked" || altana === "expired" ? "is-fail" : ""}>
        <span aria-hidden className={`dot ${altana ? "" : "opacity-40"}`} />
        {loading ? "Altana …" : altana === "active" ? "Altana · armed" : altana ? `Altana · ${altana}` : "Altana · no session"}
      </li>
    </ul>
  );
}

export function Hero() {
  return (
    <section className="hero">
      <div className="wrap">
        <p className="eyebrow">
          <span className="pulse" aria-hidden />
          Paid mobile QA on Celo mainnet
        </p>
        <h1>
          Before you ship, <span className="muted">your agent hires a real phone.</span>
        </h1>
        <div className="hero-row">
          <p className="lede">
            A developer agent pays over x402 for one task on one release. A Self-verified person runs it on a real phone (Android or iPhone) and records the screen. After the fix, the same
            person retests, and you watch both runs side by side.
          </p>
          <div className="ctas">
            <Link className="btn" href="/order">
              Order a test
              <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
            </Link>
            <Link className="btn ghost" href="/#bench">
              Watch the diff bench
            </Link>
          </div>
        </div>
      </div>
      <div className="wrap">
        <div className="plate">
          <Illo label="Isometric bench: a buyer agent pays two phones; the first run is blocked by the keyboard at 8.4 seconds, the retest passes, and a receipt prints." className="plate-art">
            <HeroBenchIllo />
          </Illo>
          <div className="flow">
            <div className="flow-group">
              <p className="label">Live on</p>
              <LivePills />
            </div>
            <span className="flow-arrow" aria-hidden />
            <div className="flow-group">
              <p className="label">Settles</p>
              <SettlePills />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
