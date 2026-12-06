import type { Metadata, Viewport } from "next";
import { Archivo, Geist, Geist_Mono } from "next/font/google";

import { Footer } from "@/components/shell/Footer";
import { HideOnLab } from "@/components/shell/HideOnLab";
import { THEME_BOOT_SCRIPT } from "@/components/shell/theme-script";
import { MainFrame, ThumbNav } from "@/components/shell/ThumbNav";
import { TopBar } from "@/components/shell/TopBar";
import { StatusProvider } from "@/components/status/StatusProvider";
import { publicBaseUrl } from "@/lib/server/public-url";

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

/** Display face. Variable with the `wdth` axis (62–125), so headings can set font-stretch: 78%. */
const archivo = Archivo({
  variable: "--font-archivo",
  subsets: ["latin"],
  axes: ["wdth"],
  display: "swap",
});

const DESCRIPTION =
  "Paid mobile QA on Celo: you or your agent pay a few cents over x402, a Self-verified person runs one task on a real phone and marks the second it breaks, and the fix is retested by the same person.";

export const metadata: Metadata = {
  metadataBase: new URL(publicBaseUrl()),
  title: { default: "PocketLab · A real person tests your release on a real phone", template: "%s · PocketLab" },
  description: DESCRIPTION,
  openGraph: { type: "website", siteName: "PocketLab", title: "PocketLab · A real person tests your release on a real phone", description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: "PocketLab · A real person tests your release on a real phone", description: DESCRIPTION },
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
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${archivo.variable}`} suppressHydrationWarning>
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
