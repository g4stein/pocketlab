import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <section className="section">
      <div className="wrap grid max-w-xl gap-4">
        <h1>Page not found</h1>
        <p className="text-ink-2">This address is not part of PocketLab. The evidence for judges is on the Evidence page.</p>
        <div className="flex flex-wrap gap-3">
          <Link className="btn" href="/verify">
            Open the evidence
          </Link>
          <Link className="btn ghost" href="/">
            Home
          </Link>
        </div>
      </div>
    </section>
  );
}
