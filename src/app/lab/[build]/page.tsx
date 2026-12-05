import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { LabCheckout } from "@/components/lab/LabCheckout";
import { isLabBuild, LAB_BUILDS } from "@/lib/lab-builds";

export const metadata: Metadata = { title: "Test fixture", robots: { index: false, follow: false } };

export function generateStaticParams() {
  return LAB_BUILDS.map((build) => ({ build }));
}

export default async function LabPage({ params }: PageProps<"/lab/[build]">) {
  const { build } = await params;
  if (!isLabBuild(build)) notFound();
  const commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local";
  return <LabCheckout build={build} commit={commit} />;
}
