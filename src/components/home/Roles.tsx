"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type KeyboardEvent } from "react";

import { BuyerIllo, JudgeIllo, TesterIllo } from "@/components/illos/PocketIllos";
import { Illo } from "@/components/illos/Illo";

const ROLES = [
  {
    id: "buyer",
    label: "Buyer agent",
    title: "Commission one task on one release",
    href: "/order",
    cta: "Open the order console",
    body: "Your agent posts a release URL, one user task and a device profile, then pays over x402 in USD₮ from an Altana session with a spend cap. After you ship the fix, one click re-hires the same tester.",
    Art: BuyerIllo,
    art: "Isometric: a buyer agent sends a USD₮ coin to a phone on a stand.",
  },
  {
    id: "tester",
    label: "Mobile tester",
    title: "Record the run, get paid in your currency",
    href: "/tester",
    cta: "Open the tester desk",
    body: "Pick an open bounty, record your screen on a real phone (Android or iPhone) and mark where it broke. Self Agent ID proves you are one person, and the payout lands in USD₮ or a local stablecoin through Textile FX.",
    Art: TesterIllo,
    art: "Isometric: a phone records its screen and uploads, and a coin appears on the payout tray.",
  },
  {
    id: "judge",
    label: "Hackathon judge",
    title: "Audit every claim on one screen",
    href: "/verify",
    cta: "Open the judge verifier",
    body: "One wallet, its ERC-8004 identity, the Self gate's file:line, the Altana session and its revoke tx, and the Textile FX receipts. Paste any Celo tx hash to check its ERC-8021 tag, or copy the curl commands.",
    Art: JudgeIllo,
    art: "Isometric: a scanner reads a ledger sheet and a check mark appears.",
  },
];

export function Roles() {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  /**
   * Selects tab `i` and moves focus to it. Focus is set explicitly because
   * Safari and Firefox on macOS do not focus a <button> on mouse click: without
   * this, the arrow keys that follow a click reach <body> and never get here.
   */
  const select = (i: number) => {
    setActive(i);
    refs.current[i]?.focus();
  };

  /**
   * WAI-ARIA tabs pattern with automatic activation and roving tabIndex.
   * The tabs stack vertically on wide screens and sit in a row below 1024px,
   * so both arrow axes move focus. Home/End jump to the first/last tab.
   */
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const last = ROLES.length - 1;
    let next: number;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = i === last ? 0 : i + 1;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = i === 0 ? last : i - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    e.preventDefault();
    select(next);
  };

  return (
    <section className="chapter" id="roles">
      <div className="wrap chapter-grid">
        <header className="chapter-head">
          <p className="chapter-no">
            <span>04</span>Built for three roles
          </p>
          <h2>
            One bench, <span className="muted">three people who need it.</span>
          </h2>
          <div className="tablist" role="tablist" aria-label="Roles">
            {ROLES.map((r, i) => (
              <button
                key={r.id}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`tab-${r.id}`}
                aria-controls={`panel-${r.id}`}
                aria-selected={i === active}
                tabIndex={i === active ? 0 : -1}
                onClick={() => select(i)}
                onKeyDown={(e) => onKey(e, i)}
              >
                <span className="label">{r.label}</span>
                {r.title}
              </button>
            ))}
          </div>
        </header>
        <div className="chapter-body">
          {ROLES.map((r, i) => (
            <article key={r.id} className="panel" role="tabpanel" id={`panel-${r.id}`} aria-labelledby={`tab-${r.id}`} hidden={i !== active}>
              <div className="panel-art">
                <Illo label={r.art}>
                  <r.Art />
                </Illo>
              </div>
              <h3>{r.title}.</h3>
              <p>{r.body}</p>
              <div>
                <Link className="btn" href={r.href}>
                  {r.cta}
                  <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
                </Link>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
