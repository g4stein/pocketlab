"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

import { MyOrders, WalletCard } from "@/components/order/BuyerPanel";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { ApiNotice, CardHead, KeyValue, PageHead, Segmented, SourceBadge, Status, TxRef } from "@/components/ui";
import type { ApiError, NetworkProfile, X402Terms } from "@/lib/bench-model";
import { TOKENS } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { useCases } from "@/lib/client/use-cases";
import { paidError, payX402, useInjectedWallet } from "@/lib/client/wallet";
import { formatToken, formatUnits, isAddress, truncateMiddle, usdToAtomic } from "@/lib/format";

/** For builders in the same hackathon: their live demo is exactly what PocketLab tests. */
function HackathonNote() {
  return (
    <section className="mb-6 grid gap-2 rounded-2xl border border-line-2 bg-bg p-4 sm:p-5" aria-labelledby="hackathon-note">
      <h2 id="hackathon-note" className="text-[17px]! leading-tight! tracking-[-0.015em]!">
        Building for a hackathon? Check your demo on a real phone before the judges do.
      </h2>
      <ol className="grid list-decimal gap-1 pl-5 text-[14px] text-ink-2">
        <li>Paste your live URL and one thing a judge would try, for example &ldquo;Connect a wallet and place an order&rdquo;.</li>
        <li>Pay from your own wallet on Celo (USD₮, USDC or USA₮). No CELO is needed for gas.</li>
        <li>A Self-verified person runs it on an Android phone, records the screen and marks the second it breaks. Unlock the clip, fix, and order a retest from the same person.</li>
      </ol>
      <p className="text-[13px] text-ink-3">
        Share a pre-filled link: <span className="font-mono break-all">/order?url=https://your.app&amp;task=…&amp;team=…</span>
      </p>
    </section>
  );
}

const VIEWPORTS = [
  { value: "360x800", os: "Android", size: "360×800" },
  { value: "412x915", os: "Android", size: "412×915" },
  { value: "390x844", os: "iOS", size: "390×844" },
] as const;

const NETWORKS: { value: NetworkProfile; label: string }[] = [
  { value: "5g", label: "5G" },
  { value: "4g", label: "4G" },
  { value: "wifi", label: "Wi-Fi" },
  { value: "3g", label: "3G" },
];

type Viewport = (typeof VIEWPORTS)[number]["value"];

const LOADING = <span className="text-ink-3">Loading…</span>;

function isHttpUrl(v: string) {
  try {
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".");
  } catch {
    return false;
  }
}

function Part({ no, title, children, aside }: { no: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <fieldset className="card min-w-0">
      <legend className="sr-only">{title}</legend>
      <CardHead no={no} title={title} aside={aside} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 p-5 sm:p-6">{children}</div>
    </fieldset>
  );
}

/** The 402 answer from /api/x402/orders: what an agent must pay, and how to pay it. */
function TermsCard({ terms, retestOf }: { terms: X402Terms; retestOf?: string }) {
  const amount = terms.accepts[0]?.amount ?? "0";
  const cmd = retestOf ? `npm run x402:buy -- --retest ${retestOf} --pay` : "npm run x402:buy -- --release-url <url> --task \"<task>\" --pay";
  return (
    <div role="status" className="src-card swap max-w-none! grid gap-2">
      <span className="src-path">402 Payment Required · x402 v{terms.x402Version} · {terms.network}</span>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-[13px]">
        <dt className="text-ink-3">Price</dt>
        <dd>
          {formatUnits(amount, 6)} in {terms.accepts.map((a) => a.symbol).join(" · ")}
        </dd>
        <dt className="text-ink-3">PayTo</dt>
        <dd title={terms.payTo}>{truncateMiddle(terms.payTo, 6, 4)}</dd>
        {terms.accepts.map((a) => (
          <div key={a.asset} className="contents">
            <dt className="text-ink-3">{a.symbol}</dt>
            <dd title={a.asset}>
              {truncateMiddle(a.asset, 6, 4)} · {a.extra.name} v{a.extra.version}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px] text-ink-2">A browser has no agent wallet, so nothing was paid. An agent pays with x402 (Altana fetchWithX402, @x402/fetch) or:</p>
      <code className="block overflow-x-auto rounded-lg bg-bg-2 px-3 py-2 font-mono text-[12px] whitespace-pre">{cmd}</code>
    </div>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label className="grid gap-2">
      <span className="flex justify-between gap-2">
        <span className="label">{label}</span>
        {hint && <span className="text-[13px] text-ink-3">{hint}</span>}
      </span>
      {children}
      {error && <span className="text-[13px] text-fail">{error}</span>}
    </label>
  );
}

export function OrderConsole() {
  const { status, loading } = useSystemStatus();
  const { cases, refresh } = useCases();
  const wallet = useInjectedWallet();
  const [asset, setAssetState] = useState("USDT");
  const setAsset = useCallback((a: string) => setAssetState(a), []);
  const [paidTx, setPaidTx] = useState<string | null>(null);
  const buyer = wallet.state.status === "connected" && wallet.onCelo ? wallet.state.address : null;

  const [requester, setRequester] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [releaseUrl, setReleaseUrl] = useState("");
  const [task, setTask] = useState("");
  const [viewport, setViewport] = useState<Viewport>("360x800");
  const [network, setNetwork] = useState<NetworkProfile>("5g");
  const [touched, setTouched] = useState(false);

  // Shareable pre-filled order: /order?url=https://…&task=…&team=…
  useEffect(() => {
    void Promise.resolve().then(() => {
      const q = new URLSearchParams(window.location.search);
      const url = q.get("url")?.trim();
      const t = q.get("task")?.trim();
      const team = q.get("team")?.trim();
      if (url) setReleaseUrl(url.slice(0, 2048));
      if (t) setTask(t.slice(0, 500));
      if (team) setRequesterName(team.slice(0, 80));
    });
  }, []);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ApiError | null>(null);
  const [created, setCreated] = useState<{ id: string; task: string } | null>(null);
  const [retestNotice, setRetestNotice] = useState<Record<string, ApiError | "ok">>({});
  const [terms, setTerms] = useState<X402Terms | null>(null);
  const [termsRetestOf, setTermsRetestOf] = useState<string | undefined>(undefined);

  const errors = {
    requester: isAddress(requester) ? null : "Expected a 0x-prefixed 20-byte address",
    releaseUrl: isHttpUrl(releaseUrl) ? null : "Expected a public http(s) URL",
    task: task.trim().length > 0 && task.length <= 500 ? null : "Describe one task (1–500 characters)",
  };
  const devMode = status?.orderMode === "unpaid-dev";
  // Paid orders take the requester from the x402 payer, so the wallet field is dev-only.
  const valid = (!devMode || !errors.requester) && !errors.releaseUrl && !errors.task;
  const show = (k: keyof typeof errors) => (touched ? errors[k] : null);

  const altana = status?.altana;
  const capRow = altana?.spendCaps.find((c) => c.tokenLabel === "USD₮");
  const headroom = capRow ? BigInt(capRow.limit) - BigInt(altana?.spentTodayUsdt ?? "0") : null;
  // The tester reward is the order's x402 price (the settled amount), so there is no separate reward input.
  const configuredPrice = status?.x402.orderPriceAtomic;
  // Never show or sign a guessed price: until the live price loads there is none. Dev mode keeps a 2 USD₮ default.
  const livePrice = configuredPrice && configuredPrice !== "0" ? configuredPrice : null;
  const rewardAtomic = livePrice ?? (devMode ? usdToAtomic(2) : "0");
  const priceReady = Boolean(livePrice) || devMode;
  const x402Ready = Boolean(status?.x402.configured);

  /** POST the order to the x402 endpoint unpaid: a 402 carries the terms; 503 means the seller is not configured. */
  async function requestTerms(body: unknown, onError: (e: ApiError) => void, retestOf?: string) {
    const r = await postJson("/api/x402/orders", body);
    setTermsRetestOf(retestOf);
    if (!r.ok && r.status === 402 && r.error.payment) setTerms(r.error.payment);
    else if (!r.ok) onError(r.error);
  }

  const orderBody = () => ({
    requesterName: requesterName.trim() || undefined,
    releaseUrl,
    task: task.trim(),
    platform: viewport === "390x844" ? "ios" : "android",
    targetDevice: { viewport, network },
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    setCreated(null);
    setNotice(null);
    setTerms(null);
    setPaidTx(null);
    if (!valid) return;
    if (buyer && !priceReady) return;
    setBusy(true);
    if (!devMode && buyer && x402Ready) {
      // Pay the x402 order from the connected wallet (it signs; the facilitator settles).
      try {
        const r = await payX402<{ ok: boolean; case?: { id: string; task: string } } & Partial<ApiError>>({ url: "/api/x402/orders", body: orderBody(), address: buyer, assetSymbol: asset, maxAtomic: rewardAtomic });
        if (r.ok && r.body?.case) {
          setCreated(r.body.case);
          setPaidTx(r.txHash);
          refresh();
        } else setNotice(paidError(r.status, r.body) as ApiError);
      } catch (err) {
        setNotice({ ok: false, code: "PAYMENT_FAILED", message: err instanceof Error ? err.message : String(err) });
      }
      setBusy(false);
      return;
    }
    if (!devMode) {
      await requestTerms(orderBody(), setNotice);
      setBusy(false);
      return;
    }
    const r = await postJson<{ ok: true; case: { id: string; task: string } }>("/api/cases", {
      ...orderBody(),
      requesterAgentAddress: requester,
      rewardUsdt: rewardAtomic,
    });
    setBusy(false);
    if (r.ok) {
      setCreated(r.data.case);
      refresh();
    } else setNotice(r.error);
  }

  async function orderRetest(caseId: string) {
    if (!devMode) {
      setTerms(null);
      await requestTerms({ retestOfCaseId: caseId }, (e) => setRetestNotice((m) => ({ ...m, [caseId]: e })), caseId);
      return;
    }
    const r = await postJson("/api/cases", { retestOfCaseId: caseId });
    setRetestNotice((m) => ({ ...m, [caseId]: r.ok ? "ok" : r.error }));
    if (r.ok) refresh();
  }

  const retestable = cases.filter((c) => c.before && !c.after);

  return (
    <div className="wrap pb-16">
      <PageHead
        no="02"
        kicker="Order test · buyer agent"
        title="One release, one task,"
        muted="one real phone."
        sub="Your agent pays over x402 in USD₮ from its Altana session. A Self-verified tester runs the task on the device profile you pick and records the screen."
        aside={<Status tone={devMode ? "warn" : status ? "ok" : "idle"}>{devMode ? "Dev mode · unpaid orders" : status ? "x402 required" : "Reading status…"}</Status>}
      />

      <HackathonNote />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
          <div className="lg:col-span-2">
            <Part no="A" title="Release and task">
              <div className="grid gap-5 md:grid-cols-2">
                <Field label="Requester agent wallet" hint={devMode ? "dev orders only" : "the x402 payer"} error={devMode ? show("requester") : null}>
                  <input
                    className="field field-mono"
                    value={requester}
                    onChange={(e) => setRequester(e.target.value.trim())}
                    placeholder={devMode ? "0x…" : "Set by the paying agent"}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!devMode}
                    aria-invalid={devMode && Boolean(show("requester"))}
                  />
                </Field>
                <Field label="Your team or project" hint="optional · shown publicly">
                  <input className="field" value={requesterName} maxLength={80} onChange={(e) => setRequesterName(e.target.value)} placeholder="e.g. your hackathon project name" />
                </Field>
              </div>
              <Field label="Release URL" error={show("releaseUrl")}>
                <input
                  className="field field-mono"
                  type="url"
                  value={releaseUrl}
                  onChange={(e) => setReleaseUrl(e.target.value.trim())}
                  placeholder="https://staging.example.app/checkout"
                  aria-invalid={Boolean(show("releaseUrl"))}
                />
              </Field>
              <Field label="Single test task" hint={`${task.length}/500`} error={show("task")}>
                <textarea
                  className="field min-h-24 resize-y"
                  value={task}
                  maxLength={500}
                  onChange={(e) => setTask(e.target.value)}
                  placeholder="Enter a delivery address and phone number, then tap Place order."
                  aria-invalid={Boolean(show("task"))}
                />
              </Field>
              <div className="grid gap-5 md:grid-cols-2">
                <div className="grid gap-2">
                  <span className="label">Target device</span>
                  <Segmented
                    label="Target device"
                    value={viewport}
                    onChange={setViewport}
                    options={VIEWPORTS.map((v) => ({
                      value: v.value,
                      label: (
                        <span className="block leading-tight">
                          {v.os}
                          <span className="block font-mono text-[12px] opacity-70">{v.size}</span>
                        </span>
                      ),
                    }))}
                  />
                </div>
                <div className="grid gap-2">
                  <span className="label">Target network</span>
                  <Segmented label="Target network" value={network} onChange={setNetwork} options={NETWORKS} />
                </div>
              </div>
            </Part>
          </div>

          <div className="min-w-0 lg:col-span-2">
          <Part no="B" title="Price and session budget">
            <dl className="grid grid-cols-2 gap-4">
              <KeyValue k="x402 price · tester reward">{loading || !priceReady ? LOADING : formatToken(rewardAtomic)}</KeyValue>
              <KeyValue k="Session headroom">
                {loading ? LOADING : headroom !== null ? `${formatUnits(headroom < BigInt(0) ? BigInt(0) : headroom, 6)} USD₮` : "No session"}
              </KeyValue>
              <KeyValue k="x402 assets">{status?.x402.assets.join(" · ") ?? TOKENS.USDT.displaySymbol}</KeyValue>
              <KeyValue k="PayTo">{loading ? LOADING : (status?.payTo ?? "Not configured (PAYTO_ADDRESS)")}</KeyValue>
            </dl>
            <p className="text-[13px] text-ink-2">
              One fixed price per run, set by the deployment (X402_ORDER_PRICE_ATOMIC). The full settled amount is the tester&apos;s reward, paid when you accept the run.
            </p>
            <button type="submit" className="btn w-full" disabled={busy || (Boolean(buyer) && !priceReady)}>
              {busy ? (buyer && !devMode ? "Confirm in your wallet…" : "Commissioning…") : devMode ? "Store unfunded dev case" : buyer ? (priceReady ? `Pay ${formatUnits(rewardAtomic, 6)} and commission the test` : "Loading the price…") : "Show x402 terms (connect a wallet to pay)"}
              <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
            </button>
            <p className="text-[13px] text-ink-2">
              {loading
                ? "Reading the deployment's x402 settings…"
                : devMode
                  ? "Dev mode stores the case unfunded and takes no payment. Paid orders: POST /api/x402/orders."
                  : x402Ready
                    ? buyer
                      ? "Your wallet signs one payment authorization; the case is stored with the settled Celo tx hash."
                      : "Without a wallet this shows the x402 terms (402). An agent pays them with @x402/fetch or the command below."
                    : "The x402 seller is not configured on this deployment (X402_API_KEY, PAYTO_ADDRESS)."}
            </p>
            {devMode && (
              <button type="button" className="btn ghost w-full" disabled={busy || !valid} onClick={() => { setTerms(null); setNotice(null); void requestTerms(orderBody(), setNotice); }}>
                Show x402 terms for this order
              </button>
            )}
            {terms && <TermsCard terms={terms} retestOf={termsRetestOf} />}
            {notice && <ApiNotice error={notice} />}
            {created && (
              <div role="status" className="src-card swap max-w-none!">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="src-path">Case stored · {created.id}</span>
                  <SourceBadge source="store" fundedOnchain={Boolean(paidTx)} />
                </div>
                <p className="mt-2 text-[14px] text-ink-2">{created.task}</p>
                {paidTx && (
                  <p className="mt-1 text-[13px] text-ink-2">
                    Paid <TxRef hash={paidTx} compact />
                  </p>
                )}
                <Link href="/#bench" className="mt-2 inline-flex items-center gap-1 text-[14px] text-accent-ink underline underline-offset-3">
                  Open on the diff bench
                </Link>
              </div>
            )}
          </Part>
          </div>
        </form>

        <div className="grid h-fit min-w-0 gap-6">
        {!devMode && <WalletCard wallet={wallet} asset={asset} onAsset={setAsset} priceAtomic={rewardAtomic} />}
        {buyer && status && <MyOrders cases={cases} address={buyer} unlockPriceAtomic={status.x402.unlockPriceAtomic} orderPriceAtomic={rewardAtomic} asset={asset} onChanged={refresh} />}
        <aside className="card h-fit min-w-0">
          <CardHead no="R" title="Post-fix retest" />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5 sm:p-6">
            <p className="text-[15px] text-ink-2">Re-hire the same Self-verified tester on the same device profile after you ship the fix. One click per case with a Run #01.</p>
            <ul className="grid grid-cols-[minmax(0,1fr)] divide-y divide-line rounded-xl border border-line">
              {retestable.length === 0 && <li className="p-4 text-[14px] text-ink-3">No live case has a Run #01 capture yet.</li>}
              {retestable.map((c) => {
                const n = retestNotice[c.id];
                return (
                  <li key={c.id} className="grid gap-2 p-4">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 basis-48">
                        <div className="truncate font-medium">{c.title}</div>
                        <div className="text-[13px] text-ink-3">
                          {c.before?.label} · {c.before?.verdict ?? "in review"}
                        </div>
                      </div>
                      <button type="button" className="btn btn-sm" disabled={n === "ok"} onClick={() => orderRetest(c.id)}>
                        {n === "ok" ? "Ordered" : "Order post-fix retest"}
                      </button>
                    </div>
                    {n && n !== "ok" && <ApiNotice error={n} />}
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
        </div>
      </div>
    </div>
  );
}
