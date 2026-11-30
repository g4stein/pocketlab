import type { Metadata } from "next";

import { JudgeVerifier } from "@/components/verify/JudgeVerifier";
import { publicBaseUrl } from "@/lib/server/public-url";

export const metadata: Metadata = { title: "Judge verifier" };

export default function VerifyPage() {
  return <JudgeVerifier publicUrl={publicBaseUrl()} />;
}
