/**
 * Rebuild the Altana session from its grant tx on Celo, store it locally and
 * (with --sync) on the live deployment. Sends no transaction.
 *
 *   npm run altana:recover -- --grant-tx 0x…            # rebuild + store locally
 *   npm run altana:recover -- --grant-tx 0x… --sync     # …and push to POCKETLAB_URL
 *
 * For a grant that succeeded on-chain but whose session state was not saved.
 * Needs ALTANA_SESSION_PRIVATE_KEY (the key that grant authorized) in .env.local:
 * only its PUBLIC key is used, to find the key's events. Permissions and expiry
 * are read from the grant's own Authorized / CanExecuteSet / SpendLimitSet events,
 * so the stored state is exactly what the account enforces.
 */
import { argValue, hasFlag, requireEnv, run } from "./_env";
import { localDeps, requireDurableStore, syncToLive, txLine } from "./_owner";

import { signerFromPrivateKey } from "@altananetwork/sdk";
import type { Hex } from "viem";

import { recordVerifiedGrant, sessionStateFromGrantLogs } from "@/lib/altana";
import { getCeloPublicClient } from "@/lib/attribution";
import { labelFor } from "@/lib/server/status";

run(async () => {
  const grantTx = argValue("grant-tx");
  if (!grantTx || !/^0x[0-9a-fA-F]{64}$/.test(grantTx)) throw new Error("Pass --grant-tx 0x<64 hex> (the grant tx hash).");
  const key = requireEnv("ALTANA_SESSION_PRIVATE_KEY");
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("ALTANA_SESSION_PRIVATE_KEY must be 0x followed by 64 hex characters");
  requireDurableStore();

  const deps = localDeps();
  const signer = signerFromPrivateKey(key as Hex);
  const receipt = await getCeloPublicClient().getTransactionReceipt({ hash: grantTx as Hex });
  if (receipt.status !== "success") throw new Error(`Grant tx ${grantTx} is ${receipt.status}`);

  const state = sessionStateFromGrantLogs({ wallet: deps.wallet, sessionPublicKey: signer.publicKey, grantTxHash: grantTx as Hex, logs: receipt.logs });
  console.log(txLine("Grant tx", grantTx));
  console.log(`Session    ${signer.address} · keyId ${state.keyId}`);
  console.log(`Expiry     ${new Date(state.expiry * 1000).toISOString()}`);
  console.log("Spend caps (from SpendLimitSet events)");
  for (const s of state.permissions.spend) console.log(`  ${labelFor(s.token).padEnd(8)} ${s.limit.padStart(28)} per ${s.period}`);
  console.log("Allowlist (from CanExecuteSet events)");
  for (const c of state.permissions.calls) console.log(`  ${labelFor(c.to).padEnd(20)} ${c.to}  ${c.signature ?? "(any function)"}`);

  const saved = await recordVerifiedGrant(state, deps);
  console.log(`Stored     session ${saved.id} in ${deps.store.description} (RPC-verified: tx succeeded, agent wallet, key held on-chain)`);
  if (hasFlag("sync")) await syncToLive({ altanaSession: saved });
});
