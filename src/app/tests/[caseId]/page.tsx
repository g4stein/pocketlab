import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ClaimPanel } from "@/components/ClaimPanel";
import { hostOf, platformLabel, usdt } from "@/lib/format";
import { getStore } from "@/lib/store";

export default function TestPage({ params }: PageProps<"/tests/[caseId]">) {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5 px-5 py-10">
      <Link href="/tests" className="text-sm opacity-60 hover:underline">
        ← Open tests
      </Link>
      <Suspense fallback={<p className="opacity-60">Loading test…</p>}>
        <TestDetail params={params} />
      </Suspense>
    </main>
  );
}

async function TestDetail({ params }: { params: Promise<{ caseId: string }> }) {
  await connection();
  const { caseId } = await params;
  const db = await getStore().read();
  const c = db.cases.find((x) => x.id === caseId);
  if (!c || !c.fundingReceiptId) notFound();

  const steps = [
    <>
      Open{" "}
      <a href={c.releaseUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-emerald-600 underline">
        {hostOf(c.releaseUrl)}
      </a>{" "}
      on your phone ({platformLabel(c.platform)}).
    </>,
    <>Start your phone&apos;s screen recorder.</>,
    <>
      Do this: <strong>{c.task}</strong>
    </>,
    <>Stop recording. Mark Pass if it worked, or Fail if something broke, with a one-line note.</>,
    <>Upload the clip. You are paid {usdt(c.rewardUsdt)} (or your local stablecoin).</>,
  ];

  return (
    <>
      <div>
        <p className="text-sm opacity-70">
          {platformLabel(c.platform)} · reward <span className="font-semibold text-emerald-600">{usdt(c.rewardUsdt)}</span>
        </p>
        <h1 className="mt-1 text-2xl font-bold">{c.task}</h1>
      </div>

      <section className="rounded-xl border border-black/10 p-5 dark:border-white/15">
        <h2 className="mb-3 font-semibold">How to do this test</h2>
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          {steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
        <p className="mt-4 text-sm opacity-60">
          One first attempt per verified person. Don&apos;t show passwords, card numbers or other people in the recording.
        </p>
      </section>

      <ClaimPanel caseId={c.id} claimable={c.status === "open"} />
      {c.status !== "open" && (
        <p className="text-sm opacity-60">This test is no longer open to new testers.</p>
      )}
    </>
  );
}
