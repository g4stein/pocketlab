import type { Metadata } from "next";

import { TesterDesk } from "@/components/tester/TesterDesk";

export const metadata: Metadata = { title: "Tester desk" };

export default function TesterPage() {
  return <TesterDesk />;
}
