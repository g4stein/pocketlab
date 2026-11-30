import type { Metadata } from "next";

import { JudgeVerifier } from "@/components/verify/JudgeVerifier";

export const metadata: Metadata = { title: "Judge verifier" };

export default function VerifyPage() {
  return <JudgeVerifier />;
}
