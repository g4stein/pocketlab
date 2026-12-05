"use client";

import { BadgeCheck, Home, Smartphone, Zap } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/", label: "Bench", Icon: Home },
  { href: "/order", label: "Order", Icon: Zap },
  { href: "/tester", label: "Tester", Icon: Smartphone },
  { href: "/verify", label: "Verify", Icon: BadgeCheck },
];

/** Bottom thumb nav for sub-pages on phones (shown under 640px by CSS). */
export function ThumbNav() {
  const pathname = usePathname();
  if (pathname === "/") return null;
  return (
    <nav className="thumb-nav" aria-label="Sections">
      {ITEMS.map(({ href, label, Icon }) => (
        <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined}>
          <Icon aria-hidden strokeWidth={1.6} />
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** Adds bottom room for the thumb nav on sub-pages. */
export function MainFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <main id="main" className={pathname === "/" || pathname.startsWith("/lab/") ? "" : "has-thumb-nav"}>
      {children}
    </main>
  );
}
