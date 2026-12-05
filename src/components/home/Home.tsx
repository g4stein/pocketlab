"use client";

import { useCases } from "@/lib/client/use-cases";

import { BenchStory } from "./BenchStory";
import { Hero } from "./Hero";
import { ForAgents, HowItWorks, Price, Proof, Safety } from "./Sections";

/** Home: one read of GET /api/cases shared by the hero slate, the bench and the proof rows. */
export function Home({ origin }: { origin: string }) {
  const { cases, loading, error, readAt, refresh } = useCases();
  return (
    <>
      <Hero cases={cases} loading={loading} readAt={readAt} />
      <HowItWorks />
      <BenchStory cases={cases} loading={loading} error={error} refresh={refresh} />
      <Price />
      <Proof cases={cases} loading={loading} error={error} readAt={readAt} />
      <Safety />
      <ForAgents origin={origin} />
    </>
  );
}
