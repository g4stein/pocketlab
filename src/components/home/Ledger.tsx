"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";

import { Status, TxRef } from "@/components/ui";
import type { BenchCase, BenchReceiptLine } from "@/lib/bench-model";
import { CELO_ATTRIBUTION_TAG } from "@/lib/celo-config";
import { useNow } from "@/lib/client/use-clock";
import { addressUrl, formatToken, truncateMiddle } from "@/lib/format";

const REREAD_MS = 20_000;

function ago(now: number, iso: string | null) {
  if (!now || !iso) return null;
  const s = Math.max(1, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function Row({ line, now }: { line: BenchReceiptLine; now: number }) {
  const settledAgo = line.txHash ? ago(now, line.createdAt) : null;
  const fresh = Boolean(line.txHash && now && line.createdAt && now - Date.parse(line.createdAt) < 6000);
  return (
    <tr>
      <th scope="row">
        <span className="file">
          <i aria-hidden />
          <span className="min-w-0">
            <span className="block text-ink">{line.step}</span>
            <span className="mt-0.5 block font-sans text-[13px] text-ink-2">{line.title}</span>
            {line.txHash && line.detail && <span className="mt-0.5 block font-sans text-[12px] text-ink-3">{line.detail}</span>}
            {line.txHash && line.to && (line.step.startsWith("PAYOUT") || line.step.startsWith("TEXTILE")) && (
              <a href={addressUrl(line.to) ?? undefined} target="_blank" rel="noopener noreferrer" className="mt-0.5 block font-mono text-[12px] text-ink-3 underline decoration-line-2 underline-offset-3">
                to {truncateMiddle(line.to, 6, 4)}
              </a>
            )}
            {line.rampUrl ? (
              <a href={line.rampUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 font-sans text-[13px] text-accent-ink underline underline-offset-3">
                Cash out with Ripio <ArrowUpRight size={12} aria-hidden />
              </a>
            ) : line.rampPending ? (
              <span className="mt-2 inline-flex rounded-full border border-dashed border-line-2 px-2 py-0.5 font-sans text-[12px] text-ink-3">Ramp · awaiting LatAm payout</span>
            ) : null}
          </span>
        </span>
      </th>
      <td>{line.amount ? formatToken(line.amount, line.token) : "—"}</td>
      <td className="is-live">
        <span className="grid gap-1.5">
          <TxRef hash={line.txHash} compact />
          {line.txHash && (
            <span className="flex flex-wrap items-center gap-2">
              {settledAgo && <span className={`tick ${fresh ? "fresh" : ""}`}>{settledAgo}</span>}
              {line.attributionVerified === true ? <Status tone="ok">tag OK</Status> : line.attributionVerified === false ? <Status tone="bad">untagged</Status> : <Status tone="idle">tag unchecked</Status>}
            </span>
          )}
        </span>
      </td>
    </tr>
  );
}

export function Ledger({ benchCase, readAt, refresh }: { benchCase: BenchCase; readAt: number | null; refresh: () => void }) {
  const now = useNow();
  const ref = useRef<HTMLDivElement>(null);
  const lines = benchCase.receipts;
  const settled = lines.filter((l) => l.txHash).length;
  const tagged = lines.filter((l) => l.attributionVerified === true).length;
  const isPreview = benchCase.source === "preview";

  // Re-read the store every 20 s, only while the ledger is on screen.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let visible = false;
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
    });
    io.observe(el);
    const id = setInterval(() => visible && refresh(), REREAD_MS);
    return () => {
      io.disconnect();
      clearInterval(id);
    };
  }, [refresh]);

  const lastRead = readAt && now ? Math.max(0, Math.round((now - readAt) / 1000)) : null;

  return (
    <div ref={ref} className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-2">
        <span className="flex items-center gap-2 font-mono">
          <span className="pulse" aria-hidden />
          GET /api/cases · read <span className={`tick ${lastRead !== null && lastRead < 2 ? "fresh" : ""}`}>{lastRead === null ? "…" : `${lastRead}s ago`}</span>
        </span>
        <button type="button" className="btn ghost btn-sm" onClick={refresh}>
          <RefreshCw size={14} aria-hidden /> Re-read
        </button>
      </div>
      <div className="compare">
        <table>
          <caption className="sr-only">Settlement steps for this case and their Celo mainnet transactions</caption>
          <thead>
            <tr>
              <th scope="col">Settlement step</th>
              <th scope="col">
                <span className="col-name">Amount</span>
                <span className="col-note">USD₮ unless a local corridor is chosen.</span>
              </th>
              <th scope="col" className="is-live">
                <span className="col-name">Celo mainnet</span>
                <span className="mt-2 inline-flex">
                  {settled === lines.length && lines.length > 0 ? <Status tone="ok">All settled</Status> : <Status tone="warn">{isPreview ? "Preview" : "Awaiting"}</Status>}
                </span>
                <span className="col-note">Celoscan link and ERC-8021 decode.</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? (
              <tr>
                <td colSpan={3} className="py-8! text-center">
                  No receipts recorded for this case yet.
                </td>
              </tr>
            ) : (
              lines.map((l) => <Row key={l.id} line={l} now={now} />)
            )}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Steps settled on mainnet</th>
              <td>
                <span className="score">
                  {settled}/{lines.length}
                </span>
                <span className="meter" aria-hidden>
                  <i style={{ ["--v" as string]: lines.length ? settled / lines.length : 0 }} />
                </span>
              </td>
              <td className="is-live">
                <span className="score">{tagged}</span>
                <span className="mt-1 block font-mono text-[12px] text-ink-3">tagged {CELO_ATTRIBUTION_TAG}</span>
                <span className="meter" aria-hidden>
                  <i style={{ ["--v" as string]: lines.length ? tagged / lines.length : 0 }} />
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
