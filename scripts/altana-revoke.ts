/**
 * One-tx revoke of the Altana session key, verified on Celo, then a blocked
 * payment attempt to capture the post-revoke refusal. OWNER-ONLY (local).
 *
 *   npm run altana:revoke                     # dry run: relay quote for the revoke
 *   npm run altana:revoke -- --send           # revoke on mainnet + post-revoke check
 *   npm run altana:revoke -- --send --sync    # …and push hash + proof to POCKETLAB_URL
 *
 * Checks after sending: receipt success, ERC-8021 `altana,celo_66e4368ef8c6`,
 * credited to the agent wallet, and the account no longer holds the key
 * (`accountHasKey` = false). The post-revoke payment is a relay simulation of a
 * 1 USD₮ self-transfer with the revoked key; it must be refused.
 */
import { hasFlag, requireEnv, run } from "./_env";
import { localDeps, printProof, syncRevokeToLive, syncToLive, txLine } from "./_owner";

import { CELO, formatQuoteLine } from "@altananetwork/sdk";
import type { Hex } from "viem";

import { getAltanaAdminClient, latestSessionState, recordVerifiedRevoke, runOverCapProbe } from "@/lib/altana";
import { verifyAttributionTx } from "@/lib/attribution";

run(async () => {
  const admin = getAltanaAdminClient(requireEnv("AGENT_PRIVATE_KEY"));
  const deps = localDeps();
  if (admin.wallet.address.toLowerCase() !== deps.wallet.toLowerCase()) throw new Error("AGENT_PRIVATE_KEY does not control AGENT_WALLET_ADDRESS");
  const state = latestSessionState(await deps.store.read(), deps.wallet);
  if (!state) throw new Error("No session in the local store. Run altana:setup first (or sync the store).");
  console.log(`Wallet     ${deps.wallet}`);
  console.log(`Session    keyId ${state.keyId} · status ${state.status} · expiry ${new Date(state.expiry * 1000).toISOString()}`);

  const publicKey = state.sessionPublicKey as Hex;
  let revokeTxHash = state.status === "revoked" ? (state.revokeTxHash as Hex | undefined) : undefined;

  if (!revokeTxHash) {
    try {
      const q = await admin.quoteRevokeSession(publicKey);
      console.log("Relay quote for the revoke");
      for (const line of q.lines) console.log(`  ${formatQuoteLine(line, CELO)}`);
    } catch (err) {
      console.log(`Relay quote unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!hasFlag("send")) {
      console.log("\nDry run: nothing was signed or sent. Re-run with --send to revoke this key on Celo mainnet.");
      return;
    }
    const res = await admin.revokeSession(publicKey, (s) => console.log(`  … ${s}`));
    if (!res.transactionHash) throw new Error("Revoke returned no Celo transaction; the account may not hold this key.");
    revokeTxHash = res.transactionHash;
    const rcpt = await deps.waitForReceipt(revokeTxHash);
    if (rcpt.status !== "success") throw new Error(`Revoke tx ${revokeTxHash} reverted`);
  } else {
    console.log(`Already revoked in ${revokeTxHash}; re-checking and capturing the post-revoke proof.`);
  }

  const tag = await verifyAttributionTx(revokeTxHash);
  if (!tag.ok) throw new Error(tag.message);
  const stillHasKey = await deps.hasKey(deps.wallet, state.keyHash as Hex);
  const saved = await recordVerifiedRevoke(revokeTxHash, deps);

  let proofText = "skipped (set ALTANA_SESSION_PRIVATE_KEY to run it)";
  let proof = null;
  if (process.env.ALTANA_SESSION_PRIVATE_KEY?.trim()) {
    proof = (await runOverCapProbe(deps, { force: true })).proof;
    printProof(proof);
    proofText = `${proof.code} · ${proof.altanaCode}${proof.revertName ? ` · ${proof.revertName}` : ""}${proof.selector ? ` (${proof.selector})` : ""} · ${proof.label}`;
  }

  console.log("\n================ Loops House evidence · Altana revoke ================");
  console.log(`Agent wallet       ${deps.wallet}`);
  console.log(`Session keyId      ${saved.keyId}`);
  console.log(txLine("Revoke tx", revokeTxHash));
  console.log(`ERC-8021           ${tag.codes.length ? `${tag.verdict} · ${tag.codes.join(",")}` : "none (Altana admin actions carry no tag)"}`);
  console.log(`Key on account     ${stillHasKey ? "STILL PRESENT (revoke not effective!)" : "gone (accountHasKey = false)"}`);
  console.log(`Post-revoke pay    ${proofText}`);
  console.log("======================================================================");
  if (stillHasKey) process.exitCode = 1;

  if (hasFlag("sync")) {
    await syncRevokeToLive(revokeTxHash);
    if (proof) await syncToLive({ altanaProofs: [proof] });
  }
});
