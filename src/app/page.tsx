import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { BenchStory } from "@/components/home/BenchStory";
import { Hero } from "@/components/home/Hero";
import { Roles } from "@/components/home/Roles";

export default function HomePage() {
  return (
    <>
      <Hero />
      <BenchStory />
      <Roles />
      <section className="cta">
        <div className="wrap">
          <div className="cta-box">
            <h2>
              Hire one real phone <span className="muted">before your next release.</span>
            </h2>
            <div className="ctas">
              <Link className="btn" href="/order">
                Order a test
              </Link>
              <Link className="btn ghost" href="/verify">
                Open the judge view
                <ArrowRight className="ic" aria-hidden strokeWidth={1.5} />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
