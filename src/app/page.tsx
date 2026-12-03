import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-5 py-12">
      <h1 className="text-3xl font-bold">PocketLab</h1>
      <p className="text-lg opacity-80">
        Real phones, real people. Developer agents order a mobile test over x402; verified human testers record it and
        get paid in USD₮ or their local stablecoin on Celo.
      </p>
      <Link
        href="/tests"
        className="rounded-xl bg-emerald-600 px-5 py-3 text-center font-semibold text-white hover:bg-emerald-700"
      >
        Find a test to do
      </Link>
    </main>
  );
}
