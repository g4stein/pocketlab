"use client";

import { ArrowUpRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { JudgeIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { ApiNotice, CopyButton, PageHead, ProofNote, Status, TxRef } from "@/components/ui";
import { PublicLedger, ReleaseVerdictCard } from "@/components/verify/ReleaseVerdict";
import { useCases } from "@/lib/client/use-cases";
import type { AltanaProofPublic, ApiError, BenchReceiptLine, VerifyTagResponse } from "@/lib/bench-model";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN_ID, CONTRACTS, PAYOUT_LOCAL_TOKENS, selfAgentInfoUrl, SERVICES, TOKENS } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { useNow } from "@/lib/client/use-clock";
import { addressUrl, countdown, erc8004ScanUrl, formatToken, formatUnits, isTxHash, truncateMiddle } from "@/lib/format";
import { ALTANA_REVOKE_DEMO, repoBlobUrl, SELF_GATE_REF } from "@/lib/repo-refs";

type CellTone = "ok" | "warn" | "bad" | "idle";

function Cell({ code, title, tone, stateText, children }: { code: string; title: string; tone: CellTone; stateText: string; children: ReactNode }) {
  return (
    <section className="card flex min-w-0 flex-col">
      <div className="card-head">
        <h2 className="flex min-w-0 items-center gap-3 text-[17px]! leading-tight! tracking-[-0.015em]!">
          <span className="label rounded-md border border-line-2 px-1.5 py-0.5 text-accent-ink!">{code}</span>
          <span className="min-w-0">{title}</span>
        </h2>
        <Status tone={tone}>{stateText}</Status>
      </div>
      <div className="grid flex-1 content-start gap-3 p-5 sm:p-6">{children}</div>
    </section>
  );
}

function Row({ k, children, copy }: { k: string; children: ReactNode; copy?: string | null }) {
  return (
    <div className="grid grid-cols-[minmax(96px,32%)_minmax(0,1fr)_auto] items-start gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <span className="label pt-0.5">{k}</span>
      <span className="min-w-0 font-mono text-[13px] break-all">{children}</span>
      {copy ? <CopyButton value={copy} /> : <span />}
    </div>
  );
}

function ExtLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <span className="text-ink-3">{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline decoration-line-2 underline-offset-3 hover:decoration-ink">
      {children}
      <ArrowUpRight size={12} aria-hidden className="ml-0.5 inline" />
    </a>
  );
}

const NOT_SET = <span className="text-ink-3">Not set</span>;
const LOADING = <span className="text-ink-3">Loading…</span>;

/** One-line middle-truncated address (0x8004…a432). The full value is in the tooltip and the row's Copy button. */
function Addr({ value, prefix }: { value: string; prefix?: string }) {
  return (
    // The prefix may wrap onto its own line on narrow cards; the short address never splits.
    <span title={value}>
      {prefix && <span className="font-sans text-[14px] break-words">{prefix} </span>}
      <span className="whitespace-nowrap">{truncateMiddle(value, 6, 4)}</span>
    </span>
  );
}

const CHAIN_LABEL = `Celo ${CELO_CHAIN_ID}`;

function ReceiptSummary({ line }: { line: BenchReceiptLine | null }) {
  if (!line) return <TxRef hash={null} />;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {line.amount && <span>{formatToken(line.amount, line.token)}</span>}
      <TxRef hash={line.txHash} attributionVerified={line.attributionVerified} compact />
      {line.to && (
        <span className="text-ink-3">
          → <ExtLink href={addressUrl(line.to)}>{truncateMiddle(line.to, 6, 4)}</ExtLink>
        </span>
      )}
      {line.rampUrl && (
        <a href={line.rampUrl} target="_blank" rel="noopener noreferrer" className="btn ghost btn-sm font-sans">
          Cash out with Ripio
          <ArrowUpRight size={12} aria-hidden />
        </a>
      )}
    </span>
  );
}

/** The Altana revoke demo on a throwaway session key of the same wallet (src/lib/repo-refs.ts). */
function RevokeDemo() {
  const d = ALTANA_REVOKE_DEMO;
  return (
    <span className="grid gap-1 font-sans text-[14px]">
      <span className="text-ink-2">
        {d.date} · throwaway session ({d.policy}) ·{" "}
        <ExtLink href={repoBlobUrl({ path: d.script, line: 1 })}>{d.script}</ExtLink>
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>Grant <TxRef hash={d.grantTx} compact /></span>
        <span>Use <TxRef hash={d.useTx} compact /></span>
        <span>Revoke <TxRef hash={d.revokeTx} compact /></span>
      </span>
      <ul className="grid gap-0.5 text-[13px] text-ink-2">
        {d.refusals.map((r) => (
          <li key={r}>✕ {r}</li>
        ))}
      </ul>
    </span>
  );
}

function ProofRow({ proof, empty }: { proof: AltanaProofPublic | null; empty: string }) {
  if (!proof) return <span className="text-warn">{empty}</span>;
  return (
    <span className="block font-sans">
      <ProofNote proof={proof} />
    </span>
  );
}

const VERDICT_TEXT: Record<VerifyTagResponse["verdict"], string> = {
  match: "Tag present",
  other_tags: "Tagged, not with ours",
  untagged: "No ERC-8021 suffix",
};

function TagVerifier() {
  const [hash, setHash] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [res, setRes] = useState<VerifyTagResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const valid = isTxHash(hash);
  const tone = res ? (res.verdict === "match" ? (res.credited ? "text-accent-ink" : "text-warn") : "text-fail") : "text-ink-3";

  return (
    <form
      className="grid gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        setBusy(true);
        const r = await postJson<VerifyTagResponse>("/api/verify-tag", { hash });
        setBusy(false);
        setRes(r.ok ? r.data : null);
        setError(r.ok ? null : r.error);
      }}
    >
      <label className="label" htmlFor="tag-hash">
        Paste any Celo mainnet tx hash
      </label>
      <div className="flex gap-2">
        <input
          id="tag-hash"
          className="field field-mono"
          value={hash}
          onChange={(e) => {
            setHash(e.target.value.trim());
            setRes(null);
            setError(null);
          }}
          placeholder="0x… (64 hex characters)"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={hash.length > 0 && !valid}
        />
        <button type="submit" className="btn shrink-0" disabled={!valid || busy}>
          {busy ? "…" : "Verify"}
        </button>
      </div>
      <dl className="src-card grid max-w-none! grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-[13px]">
        <dt className="text-ink-3">Expect</dt>
        <dd>{CELO_ATTRIBUTION_TAG}</dd>
        <dt className="text-ink-3">Decoded</dt>
        <dd className={res?.codes.length ? "break-all" : "text-ink-3"}>{res ? (res.codes.length ? res.codes.join(",") : "none") : "—"}</dd>
        <dt className="text-ink-3">Match</dt>
        <dd className={tone}>
          {res
            ? `${VERDICT_TEXT[res.verdict]}${res.combinedAltana ? " · Altana merged" : ""}${res.verdict === "match" && !res.credited ? " · not credited" : ""}`
            : "—"}
        </dd>
        {res && (
          <>
            <dt className="text-ink-3">Read via</dt>
            <dd>
              {res.method} · schema {res.schemaId ?? "—"} · tx {res.receiptStatus}
            </dd>
            {res.sender && (
              <>
                <dt className="text-ink-3">Sender</dt>
                <dd title={res.sender}>{truncateMiddle(res.sender, 6, 4)}</dd>
              </>
            )}
            <dt className="text-ink-3">Explorer</dt>
            <dd>
              <ExtLink href={res.celoscanUrl}>Celoscan</ExtLink>
            </dd>
          </>
        )}
      </dl>
      {error && <ApiNotice error={error} />}
    </form>
  );
}

/** `publicUrl` comes from POCKETLAB_PUBLIC_URL on the server (fallback: the production deployment). */
export function JudgeVerifier({ publicUrl }: { publicUrl: string }) {
  const { status, loading, error } = useSystemStatus();
  const cases = useCases();
  const now = useNow();
  const origin = publicUrl;
  // While /api/system/status loads, show "Loading…" instead of flashing "Not set".
  const blank = loading ? LOADING : NOT_SET;
  const waiting = (text: string) => (loading ? "Loading" : text);
  const s = status;
  const altana = s?.altana ?? null;
  const usdtCap = altana?.spendCaps.find((c) => c.tokenLabel === "USD₮");
  const payToMatches = s?.agentWallet && s.payTo && s.agentWallet.toLowerCase() === s.payTo.toLowerCase();

  const curls = [
    `curl -s ${origin}/api/system/status`,
    `curl -s ${origin}/api/cases`,
    `curl -s ${origin}/api/agent-card.json`,
    `curl -si -X POST ${origin}/api/x402/orders -H 'content-type: application/json' -d '{"releaseUrl":"https://example.com","task":"Open the home page","targetDevice":{"viewport":"360x800","network":"5g"}}'`,
    `curl -s -X POST ${origin}/api/verify-tag -H 'content-type: application/json' -d '{"hash":"0x<celo-tx-hash>"}'`,
    `curl -s -X POST ${origin}/api/self/test-gate`,
    `curl -s ${origin}/api/self/test-gate`,
    `curl -s -X POST ${origin}/api/altana/overcap`,
    `curl -s -X POST ${origin}/api/textile/quote -H 'content-type: application/json' -d '{"to":"wBRL","amountUsdt":"2500000"}'`,
    ...(s?.selfAgentId ? [`curl -s ${selfAgentInfoUrl(s.selfAgentId)}`] : []),
  ];

  return (
    <div className="wrap pb-16">
      <PageHead
        no="04"
        kicker="Evidence · every claim with its proof"
        title="Every claim,"
        muted="with the value behind it."
        sub={
          <>
            Live values from <span className="font-mono text-[15px]">/api/system/status</span> and <span className="font-mono text-[15px]">src/lib/celo-config.ts</span>. Anything not configured says
            Not set, never a placeholder.
          </>
        }
        aside={<Status tone={error ? "bad" : s ? "ok" : loading ? "idle" : "warn"}>{loading ? "Reading…" : error ? `Error: ${error}` : `Read ${s?.generatedAt.slice(11, 19)} UTC`}</Status>}
      />

      <ReleaseVerdictCard cases={cases.cases} loading={cases.loading} error={cases.error} refresh={cases.refresh} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-2 2xl:grid-cols-3">
        <Cell code="J1" title="Single agent wallet" tone={s?.agentWallet ? "ok" : loading ? "idle" : "warn"} stateText={s?.agentWallet ? "Configured" : waiting("Not set")}>
          <Row k="Address" copy={s?.agentWallet}>
            {s?.agentWallet ? <ExtLink href={addressUrl(s.agentWallet)}>{s.agentWallet}</ExtLink> : blank}
          </Row>
          <Row k="Chain">{CHAIN_LABEL}</Row>
          <Row k="Roles">
            <span className="font-sans text-[14px]">Altana smart wallet · Keystore XP · ERC-8004 owner · x402 PayTo</span>
          </Row>
          <Row k="x402 PayTo">
            {s?.payTo ?? blank}
            {s?.payTo && <span className={payToMatches ? "text-accent-ink" : "text-fail"}>{payToMatches ? " · same as agent wallet" : " · differs from agent wallet"}</span>}
          </Row>
        </Cell>

        <Cell code="J2" title="ERC-8004 identity" tone={s?.erc8004AgentId ? "ok" : loading ? "idle" : "warn"} stateText={s?.erc8004AgentId ? "Registered" : waiting("Pending")}>
          <Row k="Agent ID" copy={s?.erc8004AgentId}>
            {s?.erc8004AgentId ? <ExtLink href={erc8004ScanUrl(s.erc8004AgentId)}>#{s.erc8004AgentId} on 8004scan</ExtLink> : blank}
          </Row>
          <Row k="Registry" copy={CONTRACTS.erc8004IdentityRegistry}>
            <ExtLink href={addressUrl(CONTRACTS.erc8004IdentityRegistry)}>
              <Addr value={CONTRACTS.erc8004IdentityRegistry} />
            </ExtLink>
          </Row>
        </Cell>

        <Cell code="J3" title="ERC-8021 tag verifier" tone="ok" stateText="Live · mainnet RPC">
          <Row k="Tag" copy={CELO_ATTRIBUTION_TAG}>
            {CELO_ATTRIBUTION_TAG}
          </Row>
          <Row k="Chain">{CHAIN_LABEL}</Row>
          <TagVerifier />
        </Cell>

        <Cell code="J4" title="Self Agent ID" tone={s?.selfAgentId ? "ok" : loading ? "idle" : "warn"} stateText={s?.selfAgentId ? "Registered" : waiting("Pending")}>
          <Row k="agentId" copy={s?.selfAgentId}>
            {s?.selfAgentId ? <ExtLink href={selfAgentInfoUrl(s.selfAgentId)}>{s.selfAgentId} · agent-api.self.xyz</ExtLink> : blank}
          </Row>
          <Row k="Sybil limit">{s?.sybilLimit ?? 5} agents per human · 1 first-attempt reward per nullifier</Row>
          <Row k="Network">{s?.selfNetwork ?? "mainnet"}</Row>
          <Row k="Gate code" copy={`${SELF_GATE_REF.path}:${SELF_GATE_REF.line}`}>
            <ExtLink href={repoBlobUrl(SELF_GATE_REF)}>
              {SELF_GATE_REF.path}:{SELF_GATE_REF.line}
            </ExtLink>
            {SELF_GATE_REF.state === "stub" && <span className="text-warn"> · stub</span>}
          </Row>
        </Cell>

        <Cell code="J5" title="Altana session" tone={altana?.status === "active" ? "ok" : altana ? "bad" : loading ? "idle" : "warn"} stateText={altana ? altana.status : waiting("No session")}>
          <Row k="Wallet" copy={altana?.walletAddress}>
            {altana ? <ExtLink href={addressUrl(altana.walletAddress)}><Addr value={altana.walletAddress} /></ExtLink> : blank}
          </Row>
          <Row k="Spend cap">
            {usdtCap ? `${formatUnits(usdtCap.limit, 6)} USD₮ / ${usdtCap.period} · spent ${formatUnits(altana?.spentTodayUsdt ?? "0", 6)}` : blank}
          </Row>
          <Row k="Local caps">
            {altana && altana.spendCaps.length > 1
              ? altana.spendCaps
                  .filter((c) => c !== usdtCap)
                  .map((c) => {
                    const t = Object.values(TOKENS).find((x) => x.address.toLowerCase() === c.token.toLowerCase());
                    return t ? formatToken(c.limit, t.symbol, 0) : c.tokenLabel;
                  })
                  .join(" · ")
              : blank}
          </Row>
          <Row k="Allowlist">{altana?.allowlist.length ? altana.allowlist.map((a) => a.label).join(" · ") : blank}</Row>
          <Row k="Expiry">
            {altana ? `${new Date(altana.expiry * 1000).toISOString().replace(".000", "")}${now ? ` · ${countdown(altana.expiry - now / 1000)} left` : ""}` : blank}
          </Row>
          <Row k="Grant tx">
            <TxRef hash={altana?.grantTxHash} compact />
          </Row>
          <Row k="Revoke tx">
            {altana?.revokeTxHash ? (
              <TxRef hash={altana.revokeTxHash} compact />
            ) : (
              <span className="text-ink-2">Live session stays armed for tester payouts · revoke shown on a demo key below</span>
            )}
          </Row>
          <Row k="Over-cap">
            <ProofRow proof={altana?.overCapProof ?? null} empty={waiting("No over-cap attempt recorded yet")} />
          </Row>
          {altana?.status === "revoked" && (
            <Row k="Post-revoke">
              <ProofRow proof={altana?.postRevokeProof ?? null} empty="Revoked · blocked-payment check not recorded yet" />
            </Row>
          )}
          <Row k="Revoke demo">
            <RevokeDemo />
          </Row>
        </Cell>

        <Cell code="J6" title="Textile FX corridor" tone={s?.latestTextileSwap ? "ok" : loading ? "idle" : "warn"} stateText={s?.latestTextileSwap ? "Settled" : waiting("Awaiting")}>
          <Row k="Corridors">USD₮ to and from {PAYOUT_LOCAL_TOKENS.map((t) => TOKENS[t].displaySymbol).join(" · ")}</Row>
          <Row k="Reactor" copy={CONTRACTS.textileLimitOrderReactor}>
            <ExtLink href={addressUrl(CONTRACTS.textileLimitOrderReactor)}>
              <Addr value={CONTRACTS.textileLimitOrderReactor} prefix="LimitOrderReactor" />
            </ExtLink>
          </Row>
          <Row k="Vault executor" copy={CONTRACTS.textileVaultOrderExecutor}>
            <ExtLink href={addressUrl(CONTRACTS.textileVaultOrderExecutor)}>
              <Addr value={CONTRACTS.textileVaultOrderExecutor} prefix="VaultOrderExecutor" />
            </ExtLink>
          </Row>
          <Row k="Latest swap">
            <ReceiptSummary line={s?.latestTextileSwap ?? null} />
          </Row>
          <Row k="External payout">
            <ReceiptSummary line={s?.latestExternalPayout ?? null} />
          </Row>
          <Row k="RFQ API">{SERVICES.textileApiV2Url}</Row>
        </Cell>
      </div>

      <PublicLedger cases={cases.cases} loading={cases.loading} error={cases.error} />

      <section className="band on-dark mt-12! rounded-3xl px-5 py-10! sm:px-10" aria-labelledby="curl-title">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-center">
          <div>
            <p className="chapter-no">
              <span>CLI</span>Test the endpoints yourself
            </p>
            <h2 id="curl-title" className="mt-4 text-[clamp(28px,3.2vw,40px)]!">
              Copy a command. <span className="muted">402 asks for x402 payment; 403 and 429 are Self gate refusals.</span>
            </h2>
            <div className="mt-6 hidden max-w-[420px] rounded-2xl border border-band-line p-3 lg:block">
              <Illo label="Isometric: a scanner reads a ledger sheet and a check mark appears.">
                <JudgeIllo />
              </Illo>
            </div>
          </div>
          <ul className="grid min-w-0 gap-2">
            {curls.map((c) => (
              <li key={c} className="flex min-w-0 items-center gap-2 rounded-xl border border-band-line bg-band-2 p-2 pl-1">
                {/* Long commands scroll horizontally inside their own box instead of clipping under Copy. */}
                <div className="curl-scroll min-w-0 flex-1 overflow-x-auto overscroll-x-contain" tabIndex={0} role="region" aria-label="Command">
                  <code className="block w-max py-2 pr-8 pl-3 font-mono text-[13px] leading-6 whitespace-pre text-band-ink">
                    <span className="text-band-ink-2 select-none">$ </span>
                    {c}
                  </code>
                </div>
                <CopyButton value={c} className="shrink-0 border-band-line! text-band-ink! hover:bg-band!" />
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
