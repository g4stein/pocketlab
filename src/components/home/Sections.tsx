"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";

import { runName } from "@/components/bench/Slate";
import { BuyerIllo, HeroBenchIllo, TesterIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";
import { PriceReceipt } from "@/components/order/PriceReceipt";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { Chip, CopyButton, Hash, when } from "@/components/ui";
import type { BenchCase } from "@/lib/bench-model";
import { useNow } from "@/lib/client/use-clock";
import { formatToken, formatUnits, txUrl } from "@/lib/format";
import { ORIGIN_TEXT, publicLedger } from "@/lib/release-verdict";

const STEPS = [
  {
    title: "You order one task",
    body: "Paste your release URL and one task, pick a phone size, and pay from your wallet. Your agent can do the same over x402. The payment funds the order; the tester is paid only after you accept the run.",
    Art: BuyerIllo,
    art: "Isometric: a buyer agent funds the order, a coin moves from the agent to a phone on a stand.",
    captions: ["Order funded over x402", "One task on one release", "A real Android phone"],
  },
  {
    title: "A verified person runs it",
    body: "A Self-verified tester runs the task on a real phone and records the screen. If something breaks, they mark the exact second. A pass is reported as a pass.",
    Art: TesterIllo,
    art: "Isometric: a phone records its screen and uploads the clip, and the tester marks the second it broke.",
    captions: ["Screen recording", "The second it broke, marked"],
  },
  {
    title: "You watch, accept, and the tester is paid",
    body: "Unlock the recording for a small fee, then accept the run: PocketLab's agent pays the tester under an on-chain spend cap. After a fix you can order an optional retest from the same person.",
    Art: HeroBenchIllo,
    art: "Illustrated example, not live data: the first run is blocked by the keyboard at 8.4 seconds, the optional retest passes, and the tester is paid with a receipt.",
    captions: ["Illustrated example", "Unlock, accept, tester paid", "Optional retest by the same person"],
  },
];

export function HowItWorks() {
  return (
    <section className="section" id="how" aria-labelledby="how-title">
      <div className="wrap">
        <div className="section-head">
          <h2 id="how-title">How it works</h2>
        </div>
        <ol className="how">
          {STEPS.map((s) => (
            <li key={s.title}>
              <div className="art">
                <Illo label={s.art} captions={s.captions}>
                  <s.Art />
                </Illo>
              </div>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function Price() {
  const { status, loading, error } = useSystemStatus();
  const order = status?.x402.orderPriceAtomic && status.x402.orderPriceAtomic !== "0" ? status.x402.orderPriceAtomic : null;
  const unlock = status?.x402.unlockPriceAtomic && status.x402.unlockPriceAtomic !== "0" ? status.x402.unlockPriceAtomic : null;
  const others = (status?.x402.assets ?? []).filter((a) => a !== "USD₮");
  return (
    <section className="section" id="price" aria-labelledby="price-title">
      <div className="wrap grid min-w-0 gap-8 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="section-head mb-0!">
          <h2 id="price-title">What it costs</h2>
          <p>
            Live prices from this deployment.{others.length ? ` ${others.join(" and ")} cost the same as USD₮.` : ""} The test price is the tester&apos;s reward, paid when you accept the run.
          </p>
          <div>
            <Link className="btn ghost" href="/order">
              Order a test
              <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
            </Link>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            {!status && !loading && error ? <p className="text-[14px] text-ink-2">The live prices could not be loaded: {error}</p> : <PriceReceipt orderAtomic={order} unlockAtomic={unlock} symbol="USD₮" />}
          </div>
        </div>
      </div>
    </section>
  );
}

export function Proof({ cases, loading, error, readAt }: { cases: BenchCase[]; loading: boolean; error: string | null; readAt: number | null }) {
  const now = useNow();
  const rows = useMemo(() => publicLedger(cases.filter((c) => c.source === "store")).slice(0, 3), [cases]);
  return (
    <section className="section" id="ledger" aria-labelledby="ledger-title">
      <div className="wrap">
        <div className="section-head">
          <h2 id="ledger-title">Every payment has a Celo transaction</h2>
          <p>The latest three settled payments. Each one links to its transaction on Celoscan.</p>
        </div>
        <div className="card">
          <ul className="list card-body">
            {rows.length === 0 ? (
              <li className="text-[14px] text-ink-2">{loading ? "Loading…" : error ? `Could not load the cases: ${error}` : "No settled payments yet."}</li>
            ) : (
              rows.map((r) => (
                <li key={r.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2">
                  <div className="min-w-0">
                    <p className="text-[15px] text-ink">
                      {r.title}
                      {r.run ? <span className="text-ink-2"> · {runName(r.run)}</span> : null}
                    </p>
                    <p className="text-[13px] text-ink-2">
                      {when(now, r.createdAt) ?? r.createdAt?.slice(0, 10)} · {r.origin === "team" ? "PocketLab team wallet" : ORIGIN_TEXT[r.origin]}
                    </p>
                  </div>
                  <span className="amount text-[14px]">{r.amount ? formatToken(r.amount, r.token) : "No amount"}</span>
                  <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2">
                    <Chip kind="verified">Settled on Celo</Chip>
                    {r.txHash && <Hash value={r.txHash} href={txUrl(r.txHash)} />}
                    {r.txHash && <CopyButton value={r.txHash} />}
                  </div>
                </li>
              ))
            )}
          </ul>
          <div className="card-foot">
            <Link href="/verify#ledger" className="link text-ink">
              All evidence
            </Link>
            {readAt && <span className="ml-auto text-ink-3">Checked {when(now, readAt)}</span>}
          </div>
        </div>
      </div>
    </section>
  );
}

export function Safety() {
  const { status } = useSystemStatus();
  const cap = status?.altana?.spendCaps.find((c) => c.tokenLabel === "USD₮");
  return (
    <section className="section" aria-labelledby="safety-title">
      <div className="wrap grid min-w-0 gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="section-head mb-0!">
          <h2 id="safety-title">Who tests, and what the agent may spend</h2>
        </div>
        <div className="grid min-w-0 gap-6 text-ink-2">
          <p id="gate">
            <strong className="font-semibold text-ink">One person, one reward.</strong> Every tester proves with Self that they are a real, unique person. However many agents one
            person registers, they get one first-attempt reward per job, and only the person who ran Run #01 can take its retest.{" "}
            <Link href="/verify#gate" className="link text-ink">
              See the gate log
            </Link>
          </p>
          <p id="guardrails">
            <strong className="font-semibold text-ink">A spend cap the chain enforces.</strong> PocketLab&apos;s agent pays testers from an Altana smart wallet. Its session key can
            spend {cap ? <span className="amount text-ink">{formatUnits(cap.limit, 6)} USD₮</span> : "a fixed amount"} per {cap?.period ?? "day"}, only on allowlisted contracts. A
            payment over the cap is refused.{" "}
            <Link href="/verify#guardrails" className="link text-ink">
              See the limits and refusals
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}

export function ForAgents({ origin }: { origin: string }) {
  const snippet = `import { wrapFetchWithPayment } from "@x402/fetch";

// client: an x402Client with your Celo signer (@x402/evm)
const pay = wrapFetchWithPayment(fetch, client);
const res = await pay("${origin}/api/x402/orders", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    releaseUrl: "https://staging.example.app",
    task: "Add an item to the cart and check the total",
    targetDevice: { viewport: "360x800", network: "5g" },
  }),
});`;
  return (
    <section className="section" id="agents" aria-labelledby="agents-title">
      <div className="wrap grid min-w-0 gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="section-head mb-0!">
          <h2 id="agents-title">For agents</h2>
          <p>
            The order endpoint answers 402 with x402 terms. Any x402 client pays them from its own wallet; no API key, no account.{" "}
            <Link href="/verify#developers" className="link text-ink">
              More commands
            </Link>
          </p>
        </div>
        <div className="grid min-w-0 gap-2">
          <pre className="code curl-scroll" tabIndex={0} aria-label="x402 example">
            {snippet}
          </pre>
          <div className="flex flex-wrap items-center gap-3 text-[13px] text-ink-2">
            <CopyButton value={snippet} label="Copy snippet" />
            <a href="/api/agent-card.json" className="link">
              Agent card (JSON)
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
