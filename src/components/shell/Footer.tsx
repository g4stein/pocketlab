import Link from "next/link";

import { REPO_URL } from "@/lib/repo-refs";

import { RegistrationMark } from "./RegistrationMark";

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot-grid">
        <div className="foot-brand">
          <Link className="brand" href="/">
            <RegistrationMark size={20} className="text-accent" />
            PocketLab
          </Link>
          <p>Real phones, real people, paid per task on Celo.</p>
        </div>
        <nav className="foot-cols" aria-label="Footer">
          <div>
            <h4>Bench</h4>
            <Link href="/#bench">Diff bench</Link>
            <Link href="/#ledger">Settlement ledger</Link>
            <Link href="/#gate">Sybil gate</Link>
            <Link href="/#guardrails">Guardrails</Link>
          </div>
          <div>
            <h4>Roles</h4>
            <Link href="/order">Order a test</Link>
            <Link href="/tester">Tester desk</Link>
            <Link href="/verify">Judge verifier</Link>
          </div>
          <div>
            <h4>Source</h4>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
              GitHub repo
            </a>
            <a href="https://celoscan.io" target="_blank" rel="noopener noreferrer">
              Celoscan
            </a>
            <a href="https://www.8004scan.io" target="_blank" rel="noopener noreferrer">
              8004scan
            </a>
          </div>
        </nav>
      </div>
      <div className="wrap legal">
        <span>PocketLab · Celo mainnet 42220 · Calibration preview data is labeled and never shown as onchain.</span>
        <span>Design patterns adapted from the MIT-licensed Ferrow template. Illustrations are original.</span>
      </div>
    </footer>
  );
}
