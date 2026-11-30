"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";

import { useSystemStatus } from "@/components/status/StatusProvider";
import { ApiNotice, CardHead, KeyValue, PageHead, Segmented, SourceBadge, Status } from "@/components/ui";
import type { ApiError, NetworkProfile } from "@/lib/bench-model";
import { TOKENS } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { useCases } from "@/lib/client/use-cases";
import { formatToken, formatUnits, isAddress, truncateMiddle, usdToAtomic } from "@/lib/format";

const VIEWPORTS = [
  { value: "360x800", os: "Android", size: "360×800" },
  { value: "412x915", os: "Android", size: "412×915" },
  { value: "390x844", os: "iOS", size: "390×844" },
] as const;

const NETWORKS: { value: NetworkProfile; label: string }[] = [
  { value: "3g", label: "3G" },
  { value: "4g", label: "4G" },
  { value: "wifi", label: "Wi-Fi" },
];

type Viewport = (typeof VIEWPORTS)[number]["value"];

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
  const { status } = useSystemStatus();
  const { cases, refresh } = useCases();

  const [requester, setRequester] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [releaseUrl, setReleaseUrl] = useState("");
  const [task, setTask] = useState("");
  const [viewport, setViewport] = useState<Viewport>("360x800");
  const [network, setNetwork] = useState<NetworkProfile>("3g");
  const [reward, setReward] = useState(2);
  const [preflight, setPreflight] = useState(true);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ApiError | null>(null);
  const [created, setCreated] = useState<{ id: string; task: string } | null>(null);
  const [retestNotice, setRetestNotice] = useState<Record<string, ApiError | "ok">>({});

  const errors = {
    requester: isAddress(requester) ? null : "Expected a 0x-prefixed 20-byte address",
    releaseUrl: isHttpUrl(releaseUrl) ? null : "Expected a public http(s) URL",
    task: task.trim().length > 0 && task.length <= 500 ? null : "Describe one task (1–500 characters)",
  };
  const valid = !errors.requester && !errors.releaseUrl && !errors.task;
  const show = (k: keyof typeof errors) => (touched ? errors[k] : null);

  const altana = status?.altana;
  const capRow = altana?.spendCaps.find((c) => c.tokenLabel === "USD₮");
  const headroom = capRow ? BigInt(capRow.limit) - BigInt(altana?.spentTodayUsdt ?? "0") : null;
  const rewardAtomic = usdToAtomic(reward);
  const devMode = status?.orderMode === "unpaid-dev";

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    setCreated(null);
    setNotice(null);
    if (!valid) return;
    setBusy(true);
    const r = await postJson<{ ok: true; case: { id: string; task: string } }>("/api/cases", {
      requesterAgentAddress: requester,
      requesterName: requesterName.trim() || undefined,
      releaseUrl,
      task: task.trim(),
      platform: viewport === "390x844" ? "ios" : "android",
      targetDevice: { viewport, network },
      rewardUsdt: rewardAtomic,
    });
    setBusy(false);
    if (r.ok) {
      setCreated(r.data.case);
      refresh();
    } else setNotice(r.error);
  }

  async function orderRetest(caseId: string) {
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

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
          <div className="lg:col-span-2">
            <Part no="A" title="Release and task">
              <div className="grid gap-5 md:grid-cols-2">
                <Field label="Requester agent wallet" hint="pays over x402 in Task 3" error={show("requester")}>
                  <input
                    className="field field-mono"
                    value={requester}
                    onChange={(e) => setRequester(e.target.value.trim())}
                    placeholder="0x…"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={Boolean(show("requester"))}
                  />
                </Field>
                <Field label="Developer or team" hint="optional">
                  <input className="field" value={requesterName} maxLength={80} onChange={(e) => setRequesterName(e.target.value)} placeholder="Shown on the diff bench" />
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
                  <span className="label">Network profile</span>
                  <Segmented label="Network profile" value={network} onChange={setNetwork} options={NETWORKS} />
                </div>
              </div>
              <div className="grid gap-2">
                <span className="flex justify-between">
                  <span className="label">Tester reward</span>
                  <span className="text-[13px] text-ink-3">$1 – $10 USD₮</span>
                </span>
                <div className="flex items-center gap-4">
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={0.5}
                    value={reward}
                    onChange={(e) => setReward(Number(e.target.value))}
                    className="h-10 flex-1 accent-[var(--accent)]"
                    aria-label="Tester reward in USD₮"
                  />
                  <output className="score w-32 text-right">
                    {reward.toFixed(2)} <span className="text-[14px] text-ink-3">USD₮</span>
                  </output>
                </div>
              </div>
            </Part>
          </div>

          <Part no="B" title="Pre-flight check">
            <button
              type="button"
              role="switch"
              aria-checked={preflight}
              onClick={() => setPreflight((p) => !p)}
              className="flex w-full items-center justify-between gap-4 rounded-xl border border-line bg-bg p-4 text-left"
            >
              <span>
                <span className="block font-medium">usebuy.ai pre-flight</span>
                <span className="block text-[14px] text-ink-2">Probe the release URL before a tester is paid.</span>
              </span>
              <span className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${preflight ? "bg-accent" : "bg-line-2"}`}>
                <span className={`absolute top-1 h-5 w-5 rounded-full bg-card shadow transition-[left] ${preflight ? "left-6" : "left-1"}`} />
              </span>
            </button>
            <p className="text-[14px] text-ink-2">Paid from the Altana session at the price usebuy.ai quotes at call time. Wired in Task 3.</p>
          </Part>

          <Part no="C" title="Session budget">
            <dl className="grid grid-cols-2 gap-4">
              <KeyValue k="Reward">{formatToken(rewardAtomic)}</KeyValue>
              <KeyValue k="Pre-flight">{preflight ? "Quoted at call" : "Off"}</KeyValue>
              <KeyValue k="Session headroom">{headroom !== null ? `${formatUnits(headroom < BigInt(0) ? BigInt(0) : headroom, 6)} USD₮` : "No session"}</KeyValue>
              <KeyValue k="x402 asset">
                {TOKENS.USDT.displaySymbol} {truncateMiddle(TOKENS.USDT.address)}
              </KeyValue>
              <KeyValue k="PayTo" className="col-span-2">
                {status?.payTo ?? "Not configured (PAYTO_ADDRESS)"}
              </KeyValue>
            </dl>
            <button type="submit" className="btn w-full" disabled={busy}>
              {busy ? "Commissioning…" : "Commission test via x402"}
              <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
            </button>
            <p className="text-[13px] text-ink-2">
              {devMode ? "x402 is not wired yet. In dev mode the case is stored unfunded and no payment is taken." : "Production returns 501 until the x402 paywall lands in Task 3."}
            </p>
            {notice && <ApiNotice error={notice} />}
            {created && (
              <div role="status" className="src-card swap max-w-none!">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="src-path">Case stored · {created.id}</span>
                  <SourceBadge source="store" fundedOnchain={false} />
                </div>
                <p className="mt-2 text-[14px] text-ink-2">{created.task}</p>
                <Link href="/#bench" className="mt-2 inline-flex items-center gap-1 text-[14px] text-accent-ink underline underline-offset-3">
                  Open on the diff bench
                </Link>
              </div>
            )}
          </Part>
        </form>

        <aside className="card h-fit min-w-0">
          <CardHead no="R" title="Post-fix retest" />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5 sm:p-6">
            <p className="text-[15px] text-ink-2">Re-hire the same Self-verified tester on the same device profile after you ship the fix. One click per case with a Run #01.</p>
            <ul className="grid grid-cols-[minmax(0,1fr)] divide-y divide-line rounded-xl border border-line">
              <li className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <div className="truncate font-medium">Calibration preview</div>
                  <div className="text-[13px] text-ink-3">Scripted sample · cannot be ordered</div>
                </div>
                <button type="button" className="btn ghost btn-sm" disabled>
                  Preview only
                </button>
              </li>
              {retestable.length === 0 && <li className="p-4 text-[14px] text-ink-3">No live case has a Run #01 capture yet.</li>}
              {retestable.map((c) => {
                const n = retestNotice[c.id];
                return (
                  <li key={c.id} className="grid gap-2 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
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
  );
}
