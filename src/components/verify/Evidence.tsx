"use client";

import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";

import { AuditIllo, GuardrailIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";
import { useSystemStatus } from "@/components/status/StatusProvider";
import { ApiNotice, CardHead, Chip, CopyButton, Hash, PageHead, Row, TxRef, when } from "@/components/ui";
import { Guardrails } from "@/components/verify/Guardrails";
import { PublicLedger, ReleaseVerdictCard } from "@/components/verify/ReleaseVerdict";
import { SybilGate } from "@/components/verify/SybilGate";
import { useCases } from "@/lib/client/use-cases";
import type { ApiError, BenchReceiptLine, VerifyTagResponse } from "@/lib/bench-model";
import { CELO_ATTRIBUTION_TAG, CELO_CHAIN_ID, CONTRACTS, PAYOUT_LOCAL_TOKENS, selfAgentInfoUrl, SERVICES, TOKENS } from "@/lib/celo-config";
import { postJson } from "@/lib/client/api";
import { useNow } from "@/lib/client/use-clock";
import { addressUrl, erc8004ScanUrl, formatToken, isTxHash } from "@/lib/format";
import { repoBlobUrl, SELF_GATE_REF } from "@/lib/repo-refs";

function ExtLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <span className="text-ink-3">{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="link">
      {children}
      <ArrowUpRight size={12} aria-hidden className="ml-0.5 inline" />
    </a>
  );
}

const NOT_SET = <span className="text-ink-3">Not set</span>;
const LOADING = <span className="text-ink-3">Loading…</span>;
const CHAIN_LABEL = `Celo ${CELO_CHAIN_ID}`;

function ReceiptSummary({ line }: { line: BenchReceiptLine | null }) {
  if (!line) return <TxRef hash={null} />;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {line.amount && <span className="amount">{formatToken(line.amount, line.token)}</span>}
      <TxRef hash={line.txHash} attributionVerified={line.attributionVerified} />
      {line.to && (
        <span className="text-ink-2">
          to <Hash value={line.to} href={addressUrl(line.to)} />
        </span>
      )}
      {line.rampUrl && (
        <a href={line.rampUrl} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1">
          Cash out with Ripio
          <ArrowUpRight size={12} aria-hidden />
        </a>
      )}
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

  return (
    <form
      className="grid min-w-0 gap-3"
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
        Check any Celo mainnet transaction for the tag
      </label>
      <div className="flex min-w-0 gap-2">
        <input
          id="tag-hash"
          className="field field-mono min-w-0"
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
        <button type="submit" className="btn ghost shrink-0" disabled={!valid || busy}>
          {busy ? "Checking…" : "Check"}
        </button>
      </div>
      {res && (
        <dl className="rows well">
          <Row k="Result">
            {res.verdict === "match" ? <Chip kind={res.credited ? "verified" : "pending"}>{res.credited ? "Tag present" : "Tag present · not credited"}</Chip> : <Chip kind="missing">{VERDICT_TEXT[res.verdict]}</Chip>}
            {res.combinedAltana ? <span className="ml-2 text-ink-2">Altana tag merged</span> : null}
          </Row>
          <Row k="Decoded">{res.codes.length ? <span className="font-mono [overflow-wrap:anywhere]">{res.codes.join(", ")}</span> : "None"}</Row>
          <Row k="Read via">
            {res.method} · schema {res.schemaId ?? "none"} · tx {res.receiptStatus}
          </Row>
          {res.sender && (
            <Row k="Sender" copy={res.sender}>
              <Hash value={res.sender} />
            </Row>
          )}
          <Row k="Explorer">
            <ExtLink href={res.celoscanUrl}>Celoscan</ExtLink>
          </Row>
        </dl>
      )}
      {error && <ApiNotice error={error} />}
    </form>
  );
}

function Section({ id, title, sub, children, aside }: { id: string; title: string; sub?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section id={id} className="section" aria-labelledby={`${id}-title`}>
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_280px] lg:items-end">
        <div className="section-head mb-0!">
          <h2 id={`${id}-title`}>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        {aside}
      </div>
      <div className="mt-6 min-w-0">{children}</div>
    </section>
  );
}

/** `publicUrl` comes from POCKETLAB_PUBLIC_URL on the server (fallback: the production deployment). */
export function Evidence({ publicUrl }: { publicUrl: string }) {
  const { status, loading, error } = useSystemStatus();
  const cases = useCases();
  const now = useNow();
  const origin = publicUrl;
  const blank = loading ? LOADING : NOT_SET;
  const s = status;
  const altana = s?.altana ?? null;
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

  const strip = [
    CHAIN_LABEL,
    `ERC-8021 tag ${s?.attributionTag ?? CELO_ATTRIBUTION_TAG}`,
    loading ? "ERC-8004 …" : s?.erc8004AgentId ? `ERC-8004 agent #${s.erc8004AgentId}` : "ERC-8004 not registered",
    loading ? "Altana …" : altana ? `Altana session ${altana.status}` : "No Altana session",
    loading ? "x402 …" : s?.x402.configured ? `x402 in ${s.x402.assets.join(", ")}` : "x402 seller not configured",
  ];

  return (
    <div className="wrap pb-16">
      <PageHead
        title="Evidence"
        sub="Every claim on this site with the transaction or value behind it, read live from this deployment's public API and Celo mainnet. Anything not configured says Not set."
        aside={<span className="text-[13px] text-ink-2">{loading ? "Reading…" : error ? `Could not read the status: ${error}` : `Checked ${when(now, s?.generatedAt) ?? "just now"}`}</span>}
      />
      <p className="-mt-2 mb-2 font-mono text-[13px] text-ink-2">{strip.join(" · ")}</p>

      <section id="verdict" className="section pt-6!" aria-label="Release verdict">
        <ReleaseVerdictCard cases={cases.cases} loading={cases.loading} error={cases.error} refresh={cases.refresh} readAt={cases.readAt} clipStorage={status?.clipStorage ?? null} />
      </section>

      <Section id="ledger" title="Public ledger" sub="Every settled payment across cases, newest first, with who paid or got paid.">
        <PublicLedger cases={cases.cases} loading={cases.loading} error={cases.error} />
      </Section>

      <Section
        id="guardrails"
        title="Payment limits"
        sub="PocketLab's agent pays testers from an Altana smart wallet. Its session key may spend a fixed amount per day, only on allowlisted contracts, until it expires. A payment over the cap is refused."
        aside={
          <div className="how hidden lg:block">
            <div className="art">
              <Illo label="Isometric guardrails: a spend cap gauge, two allowlisted contracts and a revoke switch under a lifting guard." captions={["Spend cap per day", "Allowlist", "Guarded revoke"]}>
                <GuardrailIllo />
              </Illo>
            </div>
          </div>
        }
      >
        <Guardrails mode="live" session={altana} />
      </Section>

      <Section id="gate" title="Who tests" sub="Self Agent ID checks a fresh human proof before PocketLab serves, pays or limits a tester agent. One person gets one first-attempt reward per job.">
        <SybilGate mode="live" sybilLimit={s?.sybilLimit ?? 5} />
      </Section>

      <Section id="identity" title="Identity and contracts" sub="The wallet, registrations and contracts the evidence above points to.">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-2">
          <section className="card" aria-labelledby="j1">
            <CardHead id="j1" title="One agent wallet" level={3} chip={s?.agentWallet || loading ? undefined : <Chip kind="missing">Not set</Chip>} />
            <dl className="rows card-body">
              <Row k="Address" copy={s?.agentWallet}>
                {s?.agentWallet ? <Hash value={s.agentWallet} href={addressUrl(s.agentWallet)} /> : blank}
              </Row>
              <Row k="Chain">{CHAIN_LABEL}</Row>
              <Row k="Roles">Altana smart wallet · Keystore XP · ERC-8004 owner · x402 PayTo</Row>
              <Row k="x402 PayTo" copy={s?.payTo}>
                {s?.payTo ? (
                  <>
                    <Hash value={s.payTo} href={addressUrl(s.payTo)} />{" "}
                    <span className={payToMatches ? "text-ink-2" : "text-fail"}>{payToMatches ? "· same as the agent wallet" : "· differs from the agent wallet"}</span>
                  </>
                ) : (
                  blank
                )}
              </Row>
            </dl>
          </section>

          <section className="card" aria-labelledby="j2">
            <CardHead id="j2" title="ERC-8004 identity" level={3} chip={s?.erc8004AgentId || loading ? undefined : <Chip kind="pending">Not registered yet</Chip>} />
            <dl className="rows card-body">
              <Row k="Agent ID" copy={s?.erc8004AgentId}>
                {s?.erc8004AgentId ? <ExtLink href={erc8004ScanUrl(s.erc8004AgentId)}>#{s.erc8004AgentId} on 8004scan</ExtLink> : blank}
              </Row>
              <Row k="Registry" copy={CONTRACTS.erc8004IdentityRegistry}>
                <Hash value={CONTRACTS.erc8004IdentityRegistry} href={addressUrl(CONTRACTS.erc8004IdentityRegistry)} />
              </Row>
            </dl>
          </section>

          <section className="card" aria-labelledby="j4">
            <CardHead id="j4" title="Self Agent ID" level={3} chip={s?.selfAgentId || loading ? undefined : <Chip kind="pending">Not registered yet</Chip>} />
            <dl className="rows card-body">
              <Row k="Agent ID" copy={s?.selfAgentId}>
                {s?.selfAgentId ? <ExtLink href={selfAgentInfoUrl(s.selfAgentId)}>{s.selfAgentId} on agent-api.self.xyz</ExtLink> : blank}
              </Row>
              <Row k="Sybil limit">{s?.sybilLimit ?? 5} agents per person · one first-attempt reward per person</Row>
              <Row k="Network">{s?.selfNetwork ?? "mainnet"}</Row>
              <Row k="Gate code" copy={`${SELF_GATE_REF.path}:${SELF_GATE_REF.line}`}>
                <ExtLink href={repoBlobUrl(SELF_GATE_REF)}>
                  <span className="font-mono text-[13px]">
                    {SELF_GATE_REF.path}:{SELF_GATE_REF.line}
                  </span>
                </ExtLink>
                {SELF_GATE_REF.state === "stub" && <span className="text-warn"> · stub</span>}
              </Row>
            </dl>
          </section>

          <section className="card" aria-labelledby="j6">
            <CardHead id="j6" title="Textile FX corridor" level={3} chip={s?.latestTextileSwap?.txHash ? <Chip kind="verified">Settled on Celo</Chip> : loading ? undefined : <Chip kind="pending">No swap yet</Chip>} />
            <dl className="rows card-body">
              <Row k="Corridors">USD₮ to and from {PAYOUT_LOCAL_TOKENS.map((t) => TOKENS[t].displaySymbol).join(" · ")}</Row>
              <Row k="Reactor" copy={CONTRACTS.textileLimitOrderReactor}>
                LimitOrderReactor <Hash value={CONTRACTS.textileLimitOrderReactor} href={addressUrl(CONTRACTS.textileLimitOrderReactor)} />
              </Row>
              <Row k="Vault executor" copy={CONTRACTS.textileVaultOrderExecutor}>
                VaultOrderExecutor <Hash value={CONTRACTS.textileVaultOrderExecutor} href={addressUrl(CONTRACTS.textileVaultOrderExecutor)} />
              </Row>
              <Row k="Latest swap" copy={s?.latestTextileSwap?.txHash}>
                <ReceiptSummary line={s?.latestTextileSwap ?? null} />
              </Row>
              <Row k="External payout" copy={s?.latestExternalPayout?.txHash}>
                <ReceiptSummary line={s?.latestExternalPayout ?? null} />
              </Row>
              <Row k="RFQ API">
                <span className="[overflow-wrap:anywhere]">{SERVICES.textileApiV2Url}</span>
              </Row>
            </dl>
          </section>

          <section className="card md:col-span-2" aria-labelledby="j3">
            <CardHead id="j3" title="ERC-8021 attribution tag" level={3} />
            <div className="card-body">
              <dl className="rows">
                <Row k="Tag" copy={CELO_ATTRIBUTION_TAG}>
                  <span className="font-mono">{CELO_ATTRIBUTION_TAG}</span>
                </Row>
                <Row k="Chain">{CHAIN_LABEL}</Row>
              </dl>
              <TagVerifier />
            </div>
          </section>
        </div>
      </Section>

      <section className="section" aria-label="For developers">
        <details id="developers" className="disclosure">
          <summary>
            <span>For developers: test the endpoints yourself</span>
            <ChevronDown aria-hidden />
          </summary>
          <div className="card-body">
            <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div className="grid min-w-0 gap-2">
                <p className="text-[14px] text-ink-2">Copy a command. A 402 asks for x402 payment; a 403 or 429 is a Self gate refusal.</p>
                <ul className="grid min-w-0 gap-2">
                  {curls.map((c) => (
                    <li key={c} className="flex min-w-0 items-center gap-2 rounded-[8px] bg-well p-1.5 pl-0">
                      {/* Long commands scroll inside their own box. */}
                      <div className="curl-scroll min-w-0 flex-1 overflow-x-auto overscroll-x-contain" tabIndex={0} role="region" aria-label="Command">
                        <code className="block w-max py-1.5 pr-8 pl-3 font-mono text-[13px] leading-6 whitespace-pre">
                          <span className="text-ink-3 select-none">$ </span>
                          {c}
                        </code>
                      </div>
                      <CopyButton value={c} />
                    </li>
                  ))}
                </ul>
              </div>
              <div className="how hidden lg:block">
                <div className="art">
                  <Illo label="Isometric: a scanner reads a ledger sheet and a check mark appears." captions={["Celoscan · ERC-8021 decode", "One-screen audit"]}>
                    <AuditIllo />
                  </Illo>
                </div>
              </div>
            </div>
          </div>
        </details>
      </section>
    </div>
  );
}
