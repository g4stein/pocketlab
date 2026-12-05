import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  poweredByHeader: false,
  /** Low-risk hardening only: no CSP or frame rules that could break wallets, the Self QR or embeds. */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  /** Standard agent-card discovery path, served by the same route handler as /api/agent-card.json. */
  async rewrites() {
    return [{ source: "/.well-known/agent-card.json", destination: "/api/agent-card.json" }];
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
