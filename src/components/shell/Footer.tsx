import Link from "next/link";

import { REPO_URL } from "@/lib/repo-refs";

import { RegistrationMark } from "./RegistrationMark";

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot-grid">
        <div className="foot-brand">
          <Link className="brand" href="/">
            <RegistrationMark size={20} className="text-ink" />
            PocketLab
          </Link>
          <p>A real person tests your release on a real phone. Paid per task on Celo.</p>
        </div>
        <nav className="foot-cols" aria-label="Footer">
          <div>
            <h4>Product</h4>
            <Link href="/#how">How it works</Link>
            <Link href="/#bench">Bench</Link>
            <Link href="/#price">Prices</Link>
            <Link href="/verify#ledger">Public ledger</Link>
          </div>
          <div>
            <h4>Use it</h4>
            <Link href="/order">Order a test</Link>
            <Link href="/tester">Tester desk</Link>
            <Link href="/verify">Evidence</Link>
            <Link href="/verify#gate">Who tests</Link>
            <Link href="/verify#guardrails">Payment limits</Link>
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
        <span>PocketLab · Celo mainnet 42220 · Samples are labelled and carry no transaction.</span>
        <span>Design patterns adapted from the MIT-licensed Ferrow template. Illustrations are original.</span>
      </div>
    </footer>
  );
}
