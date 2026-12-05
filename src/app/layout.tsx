import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";

import { Footer } from "@/components/shell/Footer";
import { HideOnLab } from "@/components/shell/HideOnLab";
import { THEME_BOOT_SCRIPT } from "@/components/shell/theme-script";
import { MainFrame, ThumbNav } from "@/components/shell/ThumbNav";
import { TopBar } from "@/components/shell/TopBar";
import { StatusProvider } from "@/components/status/StatusProvider";

import "./globals.css";

const geist = Geist({
  variable: "--font-geist",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "PocketLab · Before you ship, your agent hires a real phone", template: "%s · PocketLab" },
  description:
    "Paid mobile QA on Celo: a developer agent commissions a real-phone test over x402, a Self-verified human records it, and the fix is retested side by side.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f5f0" },
    { media: "(prefers-color-scheme: dark)", color: "#12110f" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // data-theme is written by the boot script before paint; React never renders it.
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <StatusProvider>
          <HideOnLab>
            <TopBar />
          </HideOnLab>
          <MainFrame>{children}</MainFrame>
          <HideOnLab>
            <Footer />
            <ThumbNav />
          </HideOnLab>
        </StatusProvider>
      </body>
    </html>
  );
}
