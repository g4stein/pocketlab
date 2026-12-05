import type { Metadata } from "next";

import { Evidence } from "@/components/verify/Evidence";
import { publicBaseUrl } from "@/lib/server/public-url";

export const metadata: Metadata = { title: "Evidence" };

export default function VerifyPage() {
  return <Evidence publicUrl={publicBaseUrl()} />;
}
