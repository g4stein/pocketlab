import "server-only";

/** The production deployment, used when POCKETLAB_PUBLIC_URL is not set. */
export const DEFAULT_PUBLIC_URL = "https://pocketlab-eight.vercel.app";

/** Public base URL for copy-paste commands: POCKETLAB_PUBLIC_URL (http/https only), else the production deployment. */
export function publicBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.POCKETLAB_PUBLIC_URL?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" || u.protocol === "http:") return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
    } catch {
      // fall through to the default
    }
  }
  return DEFAULT_PUBLIC_URL;
}
