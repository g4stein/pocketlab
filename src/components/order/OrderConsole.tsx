"use client";

import { ChevronDown, Globe, TriangleAlert, Wallet } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { MyOrders } from "@/components/order/BuyerPanel";
import { PriceReceipt } from "@/components/order/PriceReceipt";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { ApiNotice, Chip, CopyButton, Hash, PageHead, Segmented, when } from "@/components/ui";
import type { ApiError, BenchCase, NetworkProfile, X402Terms } from "@/lib/bench-model";
import { X402_ASSETS } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { useNow } from "@/lib/client/use-clock";
import { useCases } from "@/lib/client/use-cases";
import { isUserRejection, paidError, payX402, stablecoinBalances, useBuyerWallet } from "@/lib/client/wallet";
import { WalletOptions, WalletPromptBar } from "@/components/order/WalletOptions";
import { addressUrl, formatUnits, isAddress, truncateMiddle, txUrl, usdToAtomic } from "@/lib/format";

const VIEWPORTS = [
  { value: "360x800", os: "Android", size: "360×800", w: 360, h: 800 },
  { value: "412x915", os: "Android", size: "412×915", w: 412, h: 915 },
  { value: "390x844", os: "iPhone", size: "390×844", w: 390, h: 844 },
] as const;

const NETWORKS: { value: NetworkProfile; label: string }[] = [
  { value: "5g", label: "5G" },
  { value: "4g", label: "4G" },
  { value: "wifi", label: "Wi-Fi" },
  { value: "3g", label: "3G" },
];

type Viewport = (typeof VIEWPORTS)[number]["value"];

/**
 * Where the payment is. Each state has one obvious next action. Nothing reads as
 * paid before a settlement tx hash exists.
 */
type Phase =
  | { k: "idle" }
  /** Waiting for the wallet to sign the authorization. */
  | { k: "signing" }
  /** Signed; the facilitator is settling on Celo. */
  | { k: "settling" }
  | { k: "rejected" }
  | { k: "failed"; error: ApiError }
  | { k: "unconfigured"; error: ApiError | null }
  /** Signed, but no hash came back: never offer a second payment, only "Check status". */
  | { k: "unconfirmed"; since: number; reason: string; caseId: string | null; checkedAt: number | null }
  | { k: "paid"; caseId: string; task: string; txHash: string };

function isHttpUrl(v: string) {
  try {
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".");
  } catch {
    return false;
  }
}

function Step({ n, title, children, id }: { n: number; title: string; children: ReactNode; id?: string }) {
  return (
    <fieldset className="card min-w-0" id={id}>
      <legend className="sr-only">
        Step {n}: {title}
      </legend>
      <div className="card-head">
        <h2 aria-hidden>
          <span className="mr-2 text-ink-3">{n}</span>
          {title}
        </h2>
      </div>
      <div className="card-body gap-5!">{children}</div>
    </fieldset>
  );
}

function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: string; error?: string | null; children: ReactNode; htmlFor: string }) {
  return (
    <div className="grid min-w-0 gap-2">
      <span className="flex justify-between gap-2">
        <label className="label" htmlFor={htmlFor}>
          {label}
        </label>
        {hint && <span className="text-[13px] text-ink-3">{hint}</span>}
      </span>
      {children}
      {error && (
        <span id={`${htmlFor}-err`} className="text-[13px] text-fail">
          {error}
        </span>
      )}
    </div>
  );
}

/** Three phones drawn at their true CSS aspect ratios and relative sizes. */
function PhonePicker({ value, onChange }: { value: Viewport; onChange: (v: Viewport) => void }) {
  const S = 0.125;
  return (
    <div role="radiogroup" aria-label="Phone" className="phones">
      {VIEWPORTS.map((v) => (
        <button key={v.value} type="button" role="radio" aria-checked={value === v.value} className="phone-opt" onClick={() => onChange(v.value)}>
          <svg width={v.w * S} height={v.h * S} viewBox={`0 0 ${v.w * S} ${v.h * S}`} aria-hidden>
            <rect className="outline" x={0.75} y={0.75} width={v.w * S - 1.5} height={v.h * S - 1.5} rx={7} />
          </svg>
          <span className="grid leading-tight">
            <span className="text-[14px] font-medium">{v.os}</span>
            <span className="font-mono text-[12px] text-ink-2">{v.size}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** The x402 terms from a 402 answer, for an agent. */
function TermsView({ terms, retestOf }: { terms: X402Terms; retestOf?: string }) {
  const amount = terms.accepts[0]?.amount ?? "0";
  const cmd = retestOf ? `npm run x402:buy -- --retest ${retestOf} --pay` : 'npm run x402:buy -- --release-url <url> --task "<task>" --pay';
  return (
    <div role="status" className="well swap grid gap-3">
      <p className="font-medium">
        402 Payment Required · x402 v{terms.x402Version} · {terms.network}
      </p>
      <dl className="rows">
        <div>
          <dt>Price</dt>
          <dd className="val">
            <span className="amount">{formatUnits(amount, 6)}</span> in {terms.accepts.map((a) => a.symbol).join(", ")}
          </dd>
          <span aria-hidden />
        </div>
        <div>
          <dt>PayTo</dt>
          <dd className="val">
            <Hash value={terms.payTo} href={addressUrl(terms.payTo)} />
          </dd>
          <CopyButton value={terms.payTo} />
        </div>
        {terms.accepts.map((a) => (
          <div key={a.asset}>
            <dt>{a.symbol}</dt>
            <dd className="val">
              <Hash value={a.asset} href={addressUrl(a.asset)} /> · {a.extra.name} v{a.extra.version}
            </dd>
            <CopyButton value={a.asset} />
          </div>
        ))}
      </dl>
      <p className="text-[13px] text-ink-2">Nothing was paid. An agent pays these terms with any x402 client (Altana fetchWithX402, @x402/fetch) or:</p>
      <code className="code curl-scroll" tabIndex={0}>
        {cmd}
      </code>
    </div>
  );
}

export function OrderConsole() {
  const { status, loading, error: statusError, refresh: refreshStatus } = useSystemStatus();
  const { cases, refresh, readAt } = useCases();
  const wallet = useBuyerWallet();
  const now = useNow();
  const [asset, setAssetState] = useState("USDT");
  const setAsset = useCallback((a: string) => setAssetState(a), []);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [balances, setBalances] = useState<Record<string, bigint> | null>(null);
  const connected = wallet.state.status === "connected" ? wallet.state.address : null;
  const buyer = connected && wallet.onCelo ? connected : null;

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
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    void Promise.resolve().then(() => setOrigin(window.location.origin));
  }, []);
  const [devBusy, setDevBusy] = useState(false);
  const [notice, setNotice] = useState<ApiError | null>(null);
  const [devCreated, setDevCreated] = useState<{ id: string; task: string } | null>(null);
  const [retestNotice, setRetestNotice] = useState<Record<string, ApiError | "ok">>({});
  const [terms, setTerms] = useState<X402Terms | null>(null);
  const [termsRetestOf, setTermsRetestOf] = useState<string | undefined>(undefined);

  const errors = {
    requester: isAddress(requester) ? null : "Expected a 0x-prefixed 20-byte address",
    releaseUrl: isHttpUrl(releaseUrl) ? null : "Enter a public http(s) URL",
    task: task.trim().length > 0 && task.length <= 500 ? null : "Describe one task (1–500 characters)",
  };
  const devMode = status?.orderMode === "unpaid-dev";
  // Paid orders take the requester from the x402 payer, so the wallet field is dev-only.
  const valid = (!devMode || !errors.requester) && !errors.releaseUrl && !errors.task;
  const show = (k: keyof typeof errors) => (touched ? errors[k] : null);

  const altana = status?.altana;
  const capRow = altana?.spendCaps.find((c) => c.tokenLabel === "USD₮");
  const headroom = capRow ? BigInt(capRow.limit) - BigInt(altana?.spentTodayUsdt ?? "0") : null;
  // Never show or sign a guessed price: until the live price loads there is none. Dev mode keeps a 2 USD₮ default.
  const configuredPrice = status?.x402.orderPriceAtomic;
  const livePrice = configuredPrice && configuredPrice !== "0" ? configuredPrice : null;
  const unlockPrice = status?.x402.unlockPriceAtomic && status.x402.unlockPriceAtomic !== "0" ? status.x402.unlockPriceAtomic : null;
  const rewardAtomic = livePrice ?? (devMode ? usdToAtomic(2) : "0");
  const priceReady = Boolean(livePrice) || devMode;
  const x402Ready = Boolean(status?.x402.configured);
  const assetCfg = X402_ASSETS.find((a) => a.symbol === asset) ?? X402_ASSETS[0];
  const symbol = assetCfg.displaySymbol;
  const priceText = livePrice ? `${formatUnits(livePrice, 6)} ${symbol}` : null;

  // Balances of the connected wallet; pick a stablecoin that covers the price.
  useEffect(() => {
    if (!buyer) return;
    let alive = true;
    stablecoinBalances(buyer).then((b) => {
      if (!alive) return;
      setBalances(b);
      if (!livePrice) return;
      const enough = X402_ASSETS.find((a) => (b[a.symbol] ?? BigInt(0)) >= BigInt(livePrice));
      if (enough) setAsset(enough.symbol);
    });
    return () => {
      alive = false;
    };
  }, [buyer, livePrice, setAsset]);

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

  const formRef = useRef<HTMLFormElement>(null);
  function focusFirstInvalid() {
    const first = errors.releaseUrl ? "order-url" : errors.task ? "order-task" : devMode && errors.requester ? "order-requester" : null;
    if (first) document.getElementById(first)?.focus();
  }

  const inFlight = phase.k === "signing" || phase.k === "settling" || devBusy;

  async function pay() {
    if (inFlight || !buyer || !livePrice) return;
    setNotice(null);
    setTerms(null);
    setPhase({ k: "signing" });
    const since = Date.now();
    let signed = false;
    try {
      // The connected wallet signs one authorization; the facilitator settles it.
      const r = await payX402<{ ok: boolean; case?: { id: string; task: string } } & Partial<ApiError>>({
        url: "/api/x402/orders",
        body: orderBody(),
        address: buyer,
        assetSymbol: asset,
        maxAtomic: rewardAtomic,
        onSigned: () => {
          signed = true;
          setPhase({ k: "settling" });
        },
      });
      if (r.ok && r.body?.case) {
        refresh();
        if (r.txHash) setPhase({ k: "paid", caseId: r.body.case.id, task: r.body.case.task, txHash: r.txHash });
        else setPhase({ k: "unconfirmed", since, caseId: r.body.case.id, reason: "The order was stored, but the settlement hash has not come back yet.", checkedAt: null });
      } else if (r.status === 503) {
        setPhase({ k: "unconfigured", error: paidError(r.status, r.body) as ApiError });
      } else if (signed && (r.status >= 500 || r.status === 0)) {
        setPhase({ k: "unconfirmed", since, caseId: null, reason: `The server answered HTTP ${r.status} after you signed.`, checkedAt: null });
      } else {
        setPhase({ k: "failed", error: paidError(r.status, r.body) as ApiError });
      }
    } catch (err) {
      if (isUserRejection(err)) setPhase({ k: "rejected" });
      else if (signed) setPhase({ k: "unconfirmed", since, caseId: null, reason: err instanceof Error ? err.message : String(err), checkedAt: null });
      else setPhase({ k: "failed", error: { ok: false, code: "PAYMENT_FAILED", message: err instanceof Error ? err.message : String(err) } });
    }
  }

  async function storeDevCase() {
    setDevBusy(true);
    setNotice(null);
    setDevCreated(null);
    const r = await postJson<{ ok: true; case: { id: string; task: string } }>("/api/cases", { ...orderBody(), requesterAgentAddress: requester, rewardUsdt: rewardAtomic });
    setDevBusy(false);
    if (r.ok) {
      setDevCreated(r.data.case);
      refresh();
    } else setNotice(r.error);
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setTouched(true);
    if (!valid) {
      focusFirstInvalid();
      return;
    }
    if (devMode) return void storeDevCase();
    void pay();
  }

  // "Check status": re-read the cases and look for this wallet's order since the payment started.
  const [checkSince, setCheckSince] = useState<number | null>(null);
  const checking = checkSince !== null;
  function checkStatus() {
    setCheckSince(Date.now());
    refresh();
  }
  useEffect(() => {
    if (checkSince === null || readAt === null || readAt < checkSince) return;
    void Promise.resolve().then(() => {
      setCheckSince(null);
      setPhase((p) => {
        if (p.k !== "unconfirmed" || !buyer) return p;
        const mine = (c: BenchCase) => c.requesterAgentAddress?.toLowerCase() === buyer.toLowerCase();
        const found = cases.find((c) => (p.caseId ? c.id === p.caseId : mine(c) && Boolean(c.createdAt) && Date.parse(c.createdAt!) >= p.since - 60_000));
        const hash = found?.receipts.find((r) => r.kind === "x402_payment_received" && r.txHash)?.txHash;
        if (found && hash) return { k: "paid", caseId: found.id, task: found.task, txHash: hash };
        return { ...p, caseId: found?.id ?? p.caseId, checkedAt: Date.now() };
      });
    });
  }, [checkSince, readAt, cases, buyer]);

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

  const retestable = cases.filter((c) => c.source === "store" && c.before && !c.after);

  /* ---------------------------------------------------------------------- */
  /* Step 4: the one obvious next action for the current state                */
  /* ---------------------------------------------------------------------- */
  const sellerDown = !devMode && status !== null && !x402Ready;
  type Action = { label: string; onClick?: () => void; disabled?: boolean; submit?: boolean };
  let action: Action;
  let explain: ReactNode = null;
  if (loading) {
    action = { label: "Loading the price…", disabled: true };
  } else if (!status) {
    action = { label: "Try again", onClick: refreshStatus };
    explain = `The live price could not be loaded${statusError ? ` (${statusError})` : ""}. Nothing was charged. Check your connection and try again.`;
  } else if (devMode) {
    action = { label: devBusy ? "Storing…" : "Store an unfunded dev case", submit: true, disabled: devBusy };
  } else if (sellerDown || phase.k === "unconfigured") {
    action = { label: "Check again", onClick: () => { setPhase({ k: "idle" }); refreshStatus(); } };
    explain = "Payments are switched off on this deployment right now (the x402 seller is not configured). Nothing can be paid here until it is.";
  } else if (phase.k === "paid") {
    action = { label: "Order another test", onClick: () => setPhase({ k: "idle" }) };
  } else if (phase.k === "unconfirmed") {
    action = { label: checking ? "Checking…" : "Check status", onClick: checkStatus, disabled: checking };
  } else if (phase.k === "signing") {
    action = { label: wallet.walletName ? `Approve in ${wallet.walletName}…` : "Confirm in your wallet…", disabled: true };
    if (wallet.kind === "walletconnect") explain = `Approve the payment in ${wallet.walletName ?? "your wallet app"}, then come back to this tab. Nothing is charged until you approve.`;
  } else if (phase.k === "settling") {
    action = { label: "Waiting for Celo…", disabled: true };
  } else if (wallet.state.status === "disconnected") {
    // In a wallet app's browser or with an extension, connect it directly; otherwise open the WalletConnect picker.
    action = { label: "Connect wallet", onClick: () => void (wallet.hasInjected ? wallet.connect() : wallet.connectWalletConnect()) };
  } else if (wallet.state.status === "connecting") {
    action = { label: "Connecting…", disabled: true };
    explain = wallet.hasInjected ? "Approve the connection in your wallet." : "Pick your wallet. On a phone it opens the wallet app: approve there, then come back to this tab.";
  } else if (!wallet.onCelo) {
    action = { label: "Switch to Celo", onClick: () => void wallet.switchToCelo() };
    explain = "Your wallet is on another network. PocketLab takes payment on Celo mainnet (chain 42220).";
  } else if (!priceReady) {
    action = { label: "Loading the price…", disabled: true };
  } else {
    action = { label: phase.k === "failed" || phase.k === "rejected" ? `Try again: pay ${priceText}` : `Pay ${priceText}`, submit: true };
  }

  const actionButton = (className: string) => (
    <button
      type={action.submit ? "submit" : "button"}
      form="order-form"
      className={`btn ${className}`}
      onClick={action.submit ? undefined : action.onClick}
      disabled={action.disabled}
      aria-disabled={action.disabled}
    >
      {action.submit && !devMode && <Wallet className="ic" aria-hidden strokeWidth={1.6} />}
      {action.label}
    </button>
  );

  // The sticky bar (under 640px) mirrors step 4 while step 4 is off screen.
  const step4 = useRef<HTMLDivElement>(null);
  const [step4Visible, setStep4Visible] = useState(true);
  useEffect(() => {
    const el = step4.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setStep4Visible(e.isIntersecting), { rootMargin: "0px 0px -40px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const showBar = !step4Visible && phase.k !== "paid";

  const settled = phase.k === "paid";
  const waiting = phase.k === "settling";
  const lineChip = (i: number) =>
    settled ? (
      <Chip kind="verified" className="chip-settle" style={{ ["--i" as string]: i }}>
        Verified on Celo
      </Chip>
    ) : waiting ? (
      <Chip kind="pending">Waiting for Celo…</Chip>
    ) : phase.k === "unconfirmed" ? (
      <Chip kind="pending">Not confirmed yet</Chip>
    ) : null;

  return (
    <div className="wrap pb-16">
      <PageHead
        title="Order a real-phone test"
        sub="One release URL, one task, one real phone. A Self-verified person runs it, records the screen and marks the second it breaks."
        aside={devMode ? <Chip kind="pending" standalone>Dev mode · unpaid orders</Chip> : undefined}
      />

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)] lg:items-start">
        <form id="order-form" ref={formRef} onSubmit={submit} noValidate className="grid min-w-0 gap-6">
          <Step n={1} title="Release URL and task">
            <div className="notice">
              <Globe aria-hidden />
              <p className="text-ink">The release URL and task are shown publicly on the ledger. Don&apos;t enter private URLs, passwords or personal data.</p>
            </div>
            <Field label="Release URL" error={show("releaseUrl")} htmlFor="order-url">
              <input
                id="order-url"
                className="field field-mono"
                type="url"
                inputMode="url"
                value={releaseUrl}
                onChange={(e) => setReleaseUrl(e.target.value.trim())}
                placeholder="https://staging.example.app/checkout"
                aria-invalid={Boolean(show("releaseUrl"))}
                aria-describedby={show("releaseUrl") ? "order-url-err" : undefined}
              />
            </Field>
            <Field label="One task" hint={`${task.length}/500`} error={show("task")} htmlFor="order-task">
              <textarea
                id="order-task"
                className="field min-h-24 resize-y"
                value={task}
                maxLength={500}
                onChange={(e) => setTask(e.target.value)}
                placeholder="Add the sample product to the cart and check that the total updates."
                aria-invalid={Boolean(show("task"))}
                aria-describedby={show("task") ? "order-task-err" : undefined}
              />
            </Field>
            <Field label="Name on the ledger (optional)" hint="shown publicly" htmlFor="order-team">
              <input id="order-team" className="field" value={requesterName} maxLength={80} onChange={(e) => setRequesterName(e.target.value)} placeholder="Your app or company name" />
            </Field>
          </Step>

          <Step n={2} title="Phone">
            <PhonePicker value={viewport} onChange={setViewport} />
            <div className="grid gap-2">
              <span className="label">Network</span>
              <Segmented size="sm" label="Network" value={network} onChange={setNetwork} options={NETWORKS} />
            </div>
          </Step>

          <Step n={3} title="Price">
            <PriceReceipt orderAtomic={livePrice} unlockAtomic={unlockPrice} symbol={symbol} payNow status={{ order: lineChip(0) }} />
            {!devMode && (
              <div className="grid gap-2">
                <span className="label">Pay in</span>
                <div role="radiogroup" aria-label="Pay in" className="radios">
                  {X402_ASSETS.map((a) => {
                    const bal = balances?.[a.symbol];
                    const short = bal !== undefined && livePrice !== null && bal < BigInt(livePrice);
                    return (
                      <button key={a.symbol} type="button" role="radio" aria-checked={asset === a.symbol} className="radio" onClick={() => setAsset(a.symbol)} disabled={inFlight}>
                        <span className="mark" aria-hidden />
                        <span>{a.displaySymbol}</span>
                        <span className={`amount text-[13px] ${short ? "text-fail" : "text-ink-2"}`}>{buyer ? (bal === undefined ? "…" : `${formatUnits(bal, 6)} held${short ? ", not enough" : ""}`) : ""}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </Step>

          <div ref={step4} className="min-w-0">
            <Step n={4} title="Pay" id="pay">
              {devMode ? (
                <div className="well well-dashed grid gap-3">
                  <p>
                    <span className="font-semibold">Dev mode: unpaid orders.</span> This deployment stores the case unfunded and takes no payment. It never shows as paid.
                  </p>
                  <Field label="Requester agent wallet (dev orders only)" error={show("requester")} htmlFor="order-requester">
                    <input
                      id="order-requester"
                      className="field field-mono"
                      value={requester}
                      onChange={(e) => setRequester(e.target.value.trim())}
                      placeholder="0x…"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={Boolean(show("requester"))}
                    />
                  </Field>
                </div>
              ) : (
                <dl className="rows">
                  <div>
                    <dt>Pays</dt>
                    <dd className="val">
                      {connected ? (
                        <>
                          Your connected wallet <Hash value={connected} href={addressUrl(connected)} />
                          {wallet.walletName && <span className="text-ink-2"> · {wallet.walletName} via WalletConnect</span>}
                          {!wallet.onCelo && <span className="text-fail"> · not on Celo</span>}
                          {phase.k !== "signing" && phase.k !== "settling" && (
                            <>
                              {" · "}
                              <button type="button" className="link" onClick={() => void wallet.disconnect()}>
                                Disconnect
                              </button>
                            </>
                          )}
                        </>
                      ) : (
                        "Your wallet, once connected. It signs one payment authorization; the Celo x402 facilitator settles it and pays the gas, so you need no CELO."
                      )}
                    </dd>
                    <span aria-hidden />
                  </div>
                  <div>
                    <dt>Pays the tester</dt>
                    <dd className="val">PocketLab&apos;s Altana session, when you accept the run. You don&apos;t need an Altana session.</dd>
                    <span aria-hidden />
                  </div>
                </dl>
              )}

              {explain && <p className="text-[14px] text-ink-2">{explain}</p>}
              {!devMode && (wallet.state.status === "disconnected" || wallet.state.status === "connecting") && (
                <WalletOptions hasInjected={wallet.hasInjected} onWalletConnect={() => void wallet.connectWalletConnect()} busy={wallet.state.status === "connecting"} />
              )}
              {phase.k === "rejected" && (
                <div role="status" className="notice is-warn">
                  <Wallet aria-hidden />
                  <p>You declined the signature in your wallet. Nothing was paid.</p>
                </div>
              )}
              {phase.k === "failed" && <ApiNotice error={phase.error} />}
              {phase.k === "unconfigured" && phase.error && <ApiNotice error={phase.error} />}
              {wallet.error && phase.k === "idle" && (
                <div role="status" className="notice is-warn">
                  <TriangleAlert aria-hidden />
                  <p>{wallet.error}</p>
                </div>
              )}

              {(phase.k === "settling" || phase.k === "paid" || phase.k === "unconfirmed") && (
                <div className="well grid gap-3" role="status" aria-live="polite">
                  <p className="font-semibold">{phase.k === "paid" ? "Paid. Your test is open for testers." : phase.k === "settling" ? "Waiting for Celo…" : "Payment not confirmed yet"}</p>
                  <div className="receipt">
                    <div>
                      <span>
                        Test run · <span className="amount">{priceText}</span>
                      </span>
                      {lineChip(0)}
                    </div>
                    <div>
                      <span className="min-w-0">From your wallet {buyer && <Hash value={buyer} />}</span>
                      {lineChip(1)}
                    </div>
                    <div>
                      <span className="min-w-0">To PocketLab {status?.payTo && <Hash value={status.payTo} />}</span>
                      {lineChip(2)}
                    </div>
                  </div>
                  {phase.k === "paid" && (
                    <div className="chip-settle flex min-w-0 flex-wrap items-center gap-2 text-[13px]" style={{ ["--i" as string]: 3 }}>
                      <span className="text-ink-2">Celo transaction</span>
                      <Hash value={phase.txHash} href={txUrl(phase.txHash)} />
                      <CopyButton value={phase.txHash} />
                      {readAt && <span className="ml-auto text-ink-3">Checked {when(now, readAt)}</span>}
                    </div>
                  )}
                  {phase.k === "paid" && (
                    <p className="text-[14px] text-ink-2">
                      Case <span className="font-mono" title={phase.caseId}>{truncateMiddle(phase.caseId, 10, 4)}</span> is stored. When a tester submits a run, it shows under{" "}
                      <a href="#my-orders" className="link text-ink">
                        My orders
                      </a>{" "}
                      and on the{" "}
                      <Link href="/#bench" className="link text-ink">
                        bench
                      </Link>
                      .
                    </p>
                  )}
                  {phase.k === "settling" && <p className="text-[14px] text-ink-2">Your wallet signed. The facilitator is settling the payment on Celo; this usually takes a few seconds. Keep this page open.</p>}
                  {phase.k === "unconfirmed" && (
                    <p className="text-[14px] text-ink-2">
                      {phase.reason} The payment may still be settling on Celo, so don&apos;t pay again: check the status instead.
                      {phase.checkedAt ? ` Checked ${when(now, phase.checkedAt)}: not found yet.` : ""}
                    </p>
                  )}
                </div>
              )}

              {devCreated && (
                <div role="status" className="well swap grid gap-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <Chip kind="missing">Unfunded · no mainnet tx</Chip>
                    <span className="font-mono text-[13px]" title={devCreated.id}>
                      {truncateMiddle(devCreated.id, 10, 4)}
                    </span>
                  </p>
                  <p className="text-[14px] text-ink-2">{devCreated.task}</p>
                </div>
              )}
              {notice && <ApiNotice error={notice} />}

              {actionButton("wide")}
            </Step>
          </div>

          <details className="disclosure" id="agent">
            <summary>
              <span>Pay with an agent (x402)</span>
              <ChevronDown aria-hidden />
            </summary>
            <div className="card-body">
              <p className="text-[14px] text-ink-2">
                An agent pays from its own wallet: it POSTs the order to <span className="font-mono text-[13px]">/api/x402/orders</span>, gets a 402 with the terms, and pays them with
                any x402 client. The paying wallet is the requester on the ledger.
              </p>
              <dl className="rows">
                <div>
                  <dt>Requester wallet</dt>
                  <dd className="val">The x402 payer</dd>
                  <span aria-hidden />
                </div>
                <div>
                  <dt>PayTo</dt>
                  <dd className="val">{status?.payTo ? <Hash value={status.payTo} href={addressUrl(status.payTo)} /> : loading ? "Loading…" : "Not configured"}</dd>
                  {status?.payTo ? <CopyButton value={status.payTo} /> : <span aria-hidden />}
                </div>
                <div>
                  <dt>Assets</dt>
                  <dd className="val">{status?.x402.assets.join(", ") ?? "Loading…"}</dd>
                  <span aria-hidden />
                </div>
                <div>
                  <dt>Price per run</dt>
                  <dd className="val">{livePrice ? <span className="amount">{formatUnits(livePrice, 6)}</span> : loading ? "Loading…" : "Not configured"}</dd>
                  <span aria-hidden />
                </div>
                <div>
                  <dt>Payout session headroom</dt>
                  <dd className="val">{loading ? "Loading…" : headroom !== null ? <span className="amount">{formatUnits(headroom < BigInt(0) ? BigInt(0) : headroom, 6)} USD₮ today</span> : "No session"}</dd>
                  <span aria-hidden />
                </div>
              </dl>
              <pre className="code curl-scroll" tabIndex={0} aria-label="curl example">{`curl -si -X POST ${origin}/api/x402/orders \\
  -H 'content-type: application/json' \\
  -d '{"releaseUrl":"https://example.com","task":"Open the home page","targetDevice":{"viewport":"360x800","network":"5g"}}'`}</pre>
              <pre className="code curl-scroll" tabIndex={0} aria-label="@x402/fetch example">{`import { wrapFetchWithPayment } from "@x402/fetch";
const pay = wrapFetchWithPayment(fetch, client); // x402Client with your Celo signer
await pay("/api/x402/orders", { method: "POST", body: JSON.stringify(order) });`}</pre>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn ghost btn-sm"
                  disabled={!valid}
                  onClick={() => {
                    setTerms(null);
                    setNotice(null);
                    void requestTerms(orderBody(), setNotice);
                  }}
                >
                  Show the x402 terms for this order
                </button>
                {!valid && <span className="text-[13px] text-ink-2">Fill in step 1 first.</span>}
              </div>
              {terms && <TermsView terms={terms} retestOf={termsRetestOf} />}

              <h3 className="mt-2">Retest terms</h3>
              <p className="text-[14px] text-ink-2">A retest re-hires the person who ran Run #01 on the same phone profile, at the order price. Only the wallet that paid for the original test can pay for its retest.</p>
              <ul className="list">
                {retestable.length === 0 && <li className="text-[14px] text-ink-2">No live case has a Run #01 yet.</li>}
                {retestable.map((c) => {
                  const n = retestNotice[c.id];
                  return (
                    <li key={c.id} className="grid gap-2">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 basis-48">
                          <div className="truncate font-medium">{c.title}</div>
                          <div className="text-[13px] text-ink-2">{c.before?.verdict ? `Run #01 ${c.before.verdict}` : "Run #01 in review"}</div>
                        </div>
                        <button type="button" className="btn ghost btn-sm" disabled={n === "ok"} onClick={() => orderRetest(c.id)}>
                          {n === "ok" ? "Ordered" : devMode ? "Order a dev retest" : "Show retest terms"}
                        </button>
                      </div>
                      {n && n !== "ok" && <ApiNotice error={n} />}
                    </li>
                  );
                })}
              </ul>
            </div>
          </details>
        </form>

        <div className="grid min-w-0 gap-6 lg:sticky lg:top-20">
          <section id="my-orders" className="min-w-0" aria-label="My orders">
            {buyer && status ? (
              <MyOrders cases={cases} address={buyer} unlockPriceAtomic={status.x402.unlockPriceAtomic} orderPriceAtomic={rewardAtomic} asset={asset} onChanged={refresh} />
            ) : (
              <div className="card">
                <div className="card-head">
                  <h2>My orders</h2>
                </div>
                <p className="card-body text-[14px] text-ink-2">
                  {devMode ? "Dev mode orders are unfunded and have no buyer wallet." : "Connect your wallet on Celo to see the orders it paid for, unlock recordings and accept runs."}
                </p>
              </div>
            )}
          </section>
        </div>
      </div>

      {!settled && (
        <div className="paybar" data-show={showBar ? "true" : "false"} inert={!showBar}>
          <div className="min-w-0">
            <p className="text-[12px] text-ink-2">You pay now</p>
            <p className="amount text-[16px] font-semibold">{devMode ? "Nothing (dev)" : (priceText ?? "Loading…")}</p>
          </div>
          {actionButton("btn-sm min-h-12! max-w-[62%] truncate")}
        </div>
      )}
      <WalletPromptBar />
      <span className="sr-only" aria-live="polite">
        {phase.k === "paid" ? "Payment verified on Celo." : phase.k === "settling" ? "Waiting for Celo." : ""}
      </span>
    </div>
  );
}
