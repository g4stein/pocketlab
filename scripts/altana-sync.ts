/**
 * Push the Altana session already saved in the LOCAL store to the live
 * deployment, without granting again. Sends no transaction.
 *
 *   npm run altana:sync
 *
 * Needs AGENT_WALLET_ADDRESS, POCKETLAB_URL and POCKETLAB_ADMIN_TOKEN in
 * .env.local. The live POST /api/admin/sync re-checks the grant on Celo
 * (tx succeeded, belongs to the agent wallet, key held on-chain) before saving.
 * Also pushes any relay-simulation proofs (over-cap / post-revoke) for that key.
 */
import { requireEnv, run } from "./_env";
import { liveBase, requireDurableStore, syncToLive } from "./_owner";

import { latestSessionState } from "@/lib/altana";
import { getStore } from "@/lib/store";

run(async () => {
  const wallet = requireEnv("AGENT_WALLET_ADDRESS");
  requireDurableStore();
  const db = await getStore().read();
  const session = latestSessionState(db, wallet);
  if (!session) throw new Error(`No Altana session for ${wallet} in the local store (${getStore().description}). Nothing to sync.`);
  const proofs = db.altanaProofs.filter((p) => p.sessionKeyId === session.keyId).slice(-10);

  console.log(`Local store  ${getStore().description}`);
  console.log(`Session      ${session.id} · ${session.status} · expires ${new Date(session.expiry * 1000).toISOString()}`);
  console.log(`Grant tx     ${session.grantTxHash ?? "none"}`);
  console.log(`Proofs       ${proofs.length}`);
  console.log(`Target       ${liveBase()}/api/admin/sync`);
  await syncToLive({ altanaSession: session, altanaProofs: proofs });
});
