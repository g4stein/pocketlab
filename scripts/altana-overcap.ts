/**
 * Over-cap attempt against the active Altana session key (or, once revoked,
 * a post-revoke attempt). Uses the SESSION key; never the admin key.
 *
 *   npm run altana:overcap                    # relay simulation (quoteExecute)
 *   npm run altana:overcap -- --send          # real execute(); the relay refuses before broadcasting
 *   npm run altana:overcap -- --sync          # push the proof to POCKETLAB_URL
 *
 * The attempt is a USD₮ transfer from the wallet TO ITSELF of cap + 1 USD₮, so
 * even a broken guard could not move funds out. The refusal (AltanaError code,
 * revert selector, relay message, amount, headroom, time) is stored as
 * "relay simulation refused · no tx sent". No tx hash exists and none is invented.
 */
import { hasFlag, requireEnv, run } from "./_env";
import { localDeps, printProof, syncToLive } from "./_owner";

import { runOverCapProbe } from "@/lib/altana";

run(async () => {
  requireEnv("ALTANA_SESSION_PRIVATE_KEY");
  const deps = localDeps();
  const live = hasFlag("send");
  console.log(`Wallet     ${deps.wallet}`);
  console.log(`Mode       ${live ? "execute() — relay must refuse before broadcasting" : "quoteExecute() — relay simulation"}`);
  const { proof } = await runOverCapProbe(deps, { live, force: true });
  printProof(proof);
  if (hasFlag("sync")) await syncToLive({ altanaProofs: [proof] });
});
