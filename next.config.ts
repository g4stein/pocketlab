import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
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
