"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { CheckoutReplay } from "@/components/bench/CheckoutReplay";
import { runName, Slate } from "@/components/bench/Slate";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { EvidenceFoot, when } from "@/components/ui";
import type { BenchCase } from "@/lib/bench-model";
import { benchStory } from "@/lib/bench-story";
import { useNow } from "@/lib/client/use-clock";
import { formatUnits } from "@/lib/format";
import { CALIBRATION_PREVIEW } from "@/lib/preview-fixture";
import { featuredCase } from "@/lib/release-verdict";

/** The funded case with the most on-chain evidence (see featuredCase). */
export const latestFunded = featuredCase;

function HeroSlate({ cases, loading, readAt }: { cases: BenchCase[]; loading: boolean; readAt: number | null }) {
  const now = useNow();
  const live = latestFunded(cases);
  if (loading && !live) {
    return (
      <div className="slate min-h-64 content-center text-[14px] text-ink-2" aria-busy>
        Loading the latest test…
      </div>
    );
  }
  if (!live) {
    // No paid case yet: the labelled sample, with its scripted replay.
    const s = benchStory(CALIBRATION_PREVIEW);
    const run = CALIBRATION_PREVIEW.before;
    return (
      <figure className="grid gap-2">
        <Slate run={run} name="Run #01" story={s.run1} isSample frame={<CheckoutReplay variant="fail" t={run?.failure?.atSec ?? 0} />} />
        <figcaption className="text-[13px] text-ink-2">Sample · a scripted replay, not a paid job.</figcaption>
      </figure>
    );
  }
  const story = benchStory(live);
  const others = cases.filter((c) => c.source === "store" && c.fundedOnchain && c.id !== live.id).length;
  const useAfter = Boolean(live.after?.verdict);
  const run = useAfter ? live.after : live.before;
  const label = useAfter ? "RUN #02" : "RUN #01";
  const order = live.receipts.find((r) => r.kind === "x402_payment_received" && r.run === label && r.txHash) ?? live.receipts.find((r) => r.kind === "x402_payment_received" && r.txHash);
  return (
    <figure className="grid gap-2">
      <div className="card overflow-hidden">
        <Slate run={run} name={runName(run?.label)} story={useAfter ? story.run2 : story.run1} isSample={false} animate className="rounded-none! border-0! bg-card!" />
        <EvidenceFoot hash={order?.txHash ?? null} checked={readAt ? when(now, readAt) : null}>
          {order?.txHash ? <span>Order paid on Celo</span> : null}
        </EvidenceFoot>
      </div>
      <figcaption className="text-[13px] text-ink-2">
        {others > 0 ? "Most complete paid test" : "Latest paid test"}: <span className="text-ink">{live.title}</span>
        {live.title.endsWith("…") ? " " : ". "}
        <Link href="/#bench" className="link">
          {others > 0 ? `Open it and ${others} other paid test${others === 1 ? "" : "s"} on the bench` : "Open it on the bench"}
        </Link>
      </figcaption>
    </figure>
  );
}

export function Hero({ cases, loading, readAt }: { cases: BenchCase[]; loading: boolean; readAt: number | null }) {
  const { status, loading: statusLoading } = useSystemStatus();
  const price = status?.x402.orderPriceAtomic && status.x402.orderPriceAtomic !== "0" ? status.x402.orderPriceAtomic : null;
  const list = status?.x402.assets ?? [];
  const assets = list.length > 1 ? `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}` : (list[0] ?? null);
  return (
    <section className="hero">
      <div className="wrap hero-grid">
        <div className="grid min-w-0 justify-items-start gap-6">
          <h1>A real person tests your release on a real phone.</h1>
          <p className="lede">You get the screen recording and the exact second it broke. After your fix, the same person runs it again.</p>
          <div className="btn-row justify-self-stretch min-[400px]:justify-self-start">
            <Link className="btn" href="/order">
              Order a test
              <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
            </Link>
            <Link className="btn ghost" href="/#how">
              How it works
            </Link>
          </div>
          <p className="hero-price">
            {price ? (
              <>
                One test run costs <span className="amount text-ink">{formatUnits(price, 6)}</span> in {assets ?? "USD₮"} on Celo, paid over x402.
              </>
            ) : statusLoading ? (
              "Loading the live price…"
            ) : (
              "The live price could not be loaded."
            )}
          </p>
        </div>
        <HeroSlate cases={cases} loading={loading} readAt={readAt} />
      </div>
    </section>
  );
}
