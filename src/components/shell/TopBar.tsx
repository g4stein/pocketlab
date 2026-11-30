"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { RegistrationMark } from "./RegistrationMark";
import { setTheme, useTheme } from "./theme";

const LINKS = [
  { href: "/#bench", label: "Diff bench" },
  { href: "/#ledger", label: "Ledger" },
  { href: "/#gate", label: "Sybil gate" },
  { href: "/#guardrails", label: "Guardrails" },
  { href: "/order", label: "Order" },
  { href: "/tester", label: "Tester" },
  { href: "/verify", label: "Verify" },
];

export function ThemeButton() {
  const theme = useTheme();
  const dark = theme === "dark";
  return (
    <button
      type="button"
      className="icon-btn theme-btn"
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      <svg className="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M21.5 14.08A8.6 8.6 0 0 1 9.92 2.5 9.6 9.6 0 1 0 21.5 14.08Z" />
      </svg>
      <svg className="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
        <circle cx="12" cy="12" r="5" />
        <path d="M12 2v1.5M12 20.5V22M19.07 19.07l-1.06-1.06M5.99 5.99 4.93 4.93M22 12h-1.5M3.5 12H2M19.07 4.93l-1.06 1.06M5.99 18.01l-1.06 1.06" />
      </svg>
    </button>
  );
}

export function TopBar() {
  const pathname = usePathname();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    const raf = requestAnimationFrame(onScroll);
    addEventListener("scroll", onScroll, { passive: true });
    const mq = matchMedia("(min-width: 901px)");
    const onMq = () => setOpen(false);
    mq.addEventListener("change", onMq);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen((o) => {
          if (o) btnRef.current?.focus();
          return false;
        });
      }
    };
    addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", onScroll);
      mq.removeEventListener("change", onMq);
      removeEventListener("keydown", onKey);
    };
  }, []);

  const current = (href: string) => (!href.includes("#") && pathname === href ? "page" : undefined);

  return (
    <header className={`topbar ${scrolled ? "is-scrolled" : ""}`}>
      <div className="wrap bar">
        <Link className="brand" href="/" aria-label="PocketLab home">
          <RegistrationMark size={20} className="text-accent" />
          PocketLab
        </Link>
        <nav className={`links ${open ? "open" : ""}`} id="menu" aria-label="Main" onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}>
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={current(l.href)}>
              {l.label}
            </Link>
          ))}
          <Link className="btn links-cta" href="/order">
            Order a test
          </Link>
        </nav>
        <div className="actions">
          <ThemeButton />
          <Link className="btn btn-sm bar-cta" href="/order">
            Order a test
          </Link>
          <button
            ref={btnRef}
            type="button"
            className="icon-btn menu-btn"
            aria-expanded={open}
            aria-controls="menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
          >
            <svg className="open" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
              <path d="M4 8h16M4 16h16" />
            </svg>
            <svg className="close" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
              <path d="M18 6 6 18M18 18 6 6" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
