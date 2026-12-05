import { connection } from "next/server";

import { serveClip, type ClipPlaybackDeps } from "@/lib/server/clip-playback";
import { privateClipToken, vercelPrivateClipReader } from "@/lib/server/clip-storage";
import { getStore } from "@/lib/store";

/**
 * Plays one PRIVATE clip through a short-lived signed link
 * (`?exp=<unix ms>&sig=<hex>`, minted only for the buyer who paid the unlock).
 * HTTP Range is supported so <video> seeking works. See src/lib/server/clip-playback.ts.
 */
function deps(): ClipPlaybackDeps {
  return {
    env: process.env,
    nowMs: () => Date.now(),
    findSubmission: async (id) => (await getStore().read()).submissions.find((s) => s.id === id) ?? null,
    reader: () => {
      const token = privateClipToken();
      return token ? vercelPrivateClipReader(token) : null;
    },
  };
}

export async function GET(req: Request, ctx: RouteContext<"/api/clips/[submissionId]">) {
  await connection();
  const { submissionId } = await ctx.params;
  return serveClip(req, submissionId, deps());
}

export async function HEAD(req: Request, ctx: RouteContext<"/api/clips/[submissionId]">) {
  await connection();
  const { submissionId } = await ctx.params;
  return serveClip(req, submissionId, deps(), true);
}
