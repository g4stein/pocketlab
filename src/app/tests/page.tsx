import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Smartphone } from "lucide-react";
import { hostOf, platformLabel, usdt } from "@/lib/format";
import { getStore } from "@/lib/store";

export default function TestsPage() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5 px-5 py-10">
      <div>
        <Link href="/" className="text-sm opacity-60 hover:underline">
          ← PocketLab
        </Link>
        <h1 className="mt-2 text-2xl font-bold">Open tests</h1>
        <p className="opacity-70">Pick one, do one task on your phone, record it, get paid.</p>
      </div>
      <Suspense fallback={<p className="opacity-60">Loading tests…</p>}>
        <OpenTests />
      </Suspense>
    </main>
  );
}

async function OpenTests() {
  await connection(); // always read the latest cases at request time
  const db = await getStore().read();
  const open = db.cases
    .filter((c) => c.status === "open" && c.fundingReceiptId && !c.retestOfCaseId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  if (open.length === 0) {
    return <p className="rounded-xl border border-black/10 p-5 opacity-70 dark:border-white/15">No open tests right now. Check back soon.</p>;
  }

  return (
    <ul className="flex flex-col gap-3">
      {open.map((c) => (
        <li key={c.id}>
          <Link
            href={`/tests/${c.id}`}
            className="block rounded-xl border border-black/10 p-4 hover:border-emerald-600 dark:border-white/15"
          >
            <div className="flex items-center justify-between text-sm opacity-70">
              <span className="flex items-center gap-1">
                <Smartphone size={16} /> {platformLabel(c.platform)} · {hostOf(c.releaseUrl)}
              </span>
              <span className="font-semibold text-emerald-600">{usdt(c.rewardUsdt)}</span>
            </div>
            <p className="mt-2 font-medium">{c.task}</p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
