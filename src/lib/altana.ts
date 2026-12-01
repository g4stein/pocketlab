/**
 * Altana smart agentic wallet on Celo mainnet (42220): admin and session
 * clients, scoped ERC-20 payouts, the over-cap / post-revoke probe, and
 * RPC-verified grant/revoke records.
 *
 * Server-only. Two keys, two places:
 *   - AGENT_PRIVATE_KEY (admin): local owner scripts only. `getAltanaAdminClient`
 *     refuses to run on Vercel. Never in env on a shared host, never in a bundle.
 *   - ALTANA_SESSION_PRIVATE_KEY (session): the server's key. The chain limits it
 *     (allowlist, per-token caps, expiry) and one tx revokes it.
 *
 * Every `execute` carries the ERC-8021 tag `altana,celo_66e4368ef8c6`. Session
 * calls are ERC-20 transfers/approvals or allowlisted contract calls with zero
 * value; plain native CELO is refused before the relay (it would go out untagged).
 *
 * Over-cap, off-allowlist, revoked and expired calls are refused by the relay's
 * simulation before anything is broadcast. That refusal is the evidence we store
 * ("relay simulation refused · no tx sent"); no tx hash is ever invented.
 */
import "server-only";

import {
  accountHasKey,
  attributionCodes,
  attributionTag,
  CELO,
  createClient,
  deserializeSession,
  keyHashForSessionOrKey,
  keyIdForSessionOrKey,
  signerFromPrivateKey,
  type CallsQuote,
  type Client,
  type ExecuteResult,
  type GrantSessionStatus,
  type RevokeSessionStatus,
  type SerializedSession,
  type Session,
  type Signer,
  type Wallet,
} from "@altananetwork/sdk";
import { isAddress, parseAbi, parseEventLogs, toFunctionSelector, type Address, type Hex, type Log, type PublicClient } from "viem";

import { encodeAttributionSuffix, getCeloPublicClient, type VerifyTagResult } from "@/lib/attribution";
import { assertAttributionTag, CELO_ATTRIBUTION_TAG, TOKENS } from "@/lib/celo-config";
import {
  assertSessionCalls,
  buildTokenTransferCall,
  classifyAltanaFailure,
  headroomFor,
  isSessionPayoutToken,
  PolicyError,
  SPEND_PERIODS,
  type AltanaRefusal,
  type SessionCall,
  type SessionPayoutToken,
  type SessionPolicy,
} from "@/lib/altana-policy";
import { spentInPeriod } from "@/lib/server/spend";
import { defaultTxValidationDeps, transferredAmount } from "@/lib/server/tx-validate";
import {
  getStore,
  newId,
  nowIso,
  RELAY_SIMULATION_LABEL,
  type AltanaProof,
  type AltanaSessionState,
  type Database,
  type ReceiptEvent,
  type Store,
} from "@/lib/store";

/* -------------------------------------------------------------------------- */
/* Attribution                                                                 */
/* -------------------------------------------------------------------------- */

/** ["altana", "celo_66e4368ef8c6"]: what Altana writes on every execute. */
export const ALTANA_CODES: readonly string[] = attributionCodes(assertAttributionTag(CELO_ATTRIBUTION_TAG));
/** "altana,celo_66e4368ef8c6". */
export const ALTANA_COMBINED_TAG = ALTANA_CODES.join(",");

// The suffix Altana sends must be byte-identical to @celo/attribution-tags' encoding (SDK_NOTES §2.1).
if (attributionTag(ALTANA_CODES).toLowerCase() !== encodeAttributionSuffix(ALTANA_CODES).toLowerCase()) {
  throw new Error("Altana attribution tag does not match toDataSuffix(['altana', CELO_ATTRIBUTION_TAG]); refusing to load");
}

/** Session-key relay fees are paid in USD₮ and count against the USD₮ cap. */
export const ALTANA_FEE_TOKEN: Address = TOKENS.USDT.address;

/**
 * Owner (admin-key) actions, grant and revoke, name no fee token, so the relay
 * charges whichever accepted token the wallet holds (CELO or a stablecoin).
 * Naming a token here would also make the SDK add a fee spend cap for it to the
 * SESSION's permissions (`permissionsWithFeeCaps`); leaving it out keeps the
 * granted permissions exactly the policy we built (USD₮ is already capped there).
 */
export const OWNER_FEE_TOKEN: undefined = undefined;

/* -------------------------------------------------------------------------- */
/* Errors                                                                      */
/* -------------------------------------------------------------------------- */

export class AltanaConfigError extends Error {
  constructor(
    message: string,
    readonly missing: string[] = [],
  ) {
    super(message);
    this.name = "AltanaConfigError";
  }
}

/** The session key was stopped (over cap, allowlist, revoked, expired). Nothing was broadcast. */
export class AltanaRefusalError extends Error {
  constructor(
    readonly refusal: AltanaRefusal,
    readonly proof: AltanaProof | null,
  ) {
    super(refusal.message);
    this.name = "AltanaRefusalError";
  }
}

/** The relay or chain failed in a way that is not a policy refusal. `txHash` set when funds may have moved. */
export class AltanaExecutionError extends Error {
  constructor(
    message: string,
    readonly details: { callsId?: Hex; txHash?: Hex; statusCode?: number; status?: string; refusal?: AltanaRefusal } = {},
  ) {
    super(message);
    this.name = "AltanaExecutionError";
  }
}

/* -------------------------------------------------------------------------- */
/* Clients                                                                     */
/* -------------------------------------------------------------------------- */

function agentIdentityRecord(env: NodeJS.ProcessEnv) {
  const base = env.POCKETLAB_PUBLIC_URL?.trim().replace(/\/+$/, "");
  return {
    name: "PocketLab",
    description: "Paid real-device QA for agents: x402 orders, Self-verified testers, Textile FX payouts in local stablecoins.",
    ...(base ? { endpoint: `${base}/api/agent-card.json` } : {}),
  };
}

/** Celo-mainnet Altana client tagging every execute with `altana,<CELO_ATTRIBUTION_TAG>`. No network at construction. */
export function createAltanaClient(env: NodeJS.ProcessEnv = process.env): Client {
  return createClient({ chains: [CELO], appCode: assertAttributionTag(CELO_ATTRIBUTION_TAG), agentIdentity: agentIdentityRecord(env) });
}

const PK = /^0x[0-9a-fA-F]{64}$/;

/**
 * OWNER-ONLY. For local CLI scripts (createWallet, grantSession, revokeSession).
 * Refuses to run on Vercel: the admin key never belongs on a shared host.
 */
export function getAltanaAdminClient(adminPrivateKey: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.VERCEL) throw new AltanaConfigError("The Altana admin client never runs on Vercel. Use the local owner scripts.");
  if (!PK.test(adminPrivateKey)) throw new AltanaConfigError("AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte key", ["AGENT_PRIVATE_KEY"]);
  const signer = signerFromPrivateKey(adminPrivateKey as Hex);
  const client = createAltanaClient(env);
  // EIP-7702: the smart-account address is the admin EOA address.
  const wallet: Wallet = { address: signer.address };
  const grantArgs = (policy: SessionPolicy, sessionSigner: Signer) => ({
    wallet,
    signer,
    permissions: policy.permissions,
    expiry: policy.expiry,
    sessionSigner,
    feeToken: OWNER_FEE_TOKEN,
  });
  return {
    client,
    signer,
    wallet,
    createWallet: () => client.createWallet({ signer }),
    quoteGrantSession: (policy: SessionPolicy, sessionSigner: Signer) => client.quoteGrantSession(grantArgs(policy, sessionSigner)),
    grantSession: (policy: SessionPolicy, sessionSigner: Signer, onStatus?: (s: GrantSessionStatus) => void) =>
      client.grantSession({ ...grantArgs(policy, sessionSigner), onStatus }),
    quoteRevokeSession: (publicKey: Hex) => client.quoteRevokeSession({ wallet, signer, session: publicKey, feeToken: OWNER_FEE_TOKEN }),
    revokeSession: (publicKey: Hex, onStatus?: (s: RevokeSessionStatus) => void) =>
      client.revokeSession({ wallet, signer, session: publicKey, feeToken: OWNER_FEE_TOKEN, onStatus }),
  };
}
export type AltanaAdminClient = ReturnType<typeof getAltanaAdminClient>;

/** Rebuilds the SDK's serialized session from our stored public state (no key material in either). */
export function sessionStateToSerialized(state: AltanaSessionState): SerializedSession {
  return {
    walletAddress: state.walletAddress as Address,
    publicKey: state.sessionPublicKey as Hex,
    expiry: state.expiry,
    permissions: {
      calls: state.permissions.calls.map((c) => {
        if (c.to && c.signature) return { to: c.to as Address, signature: c.signature };
        if (c.to) return { to: c.to as Address };
        if (c.signature) return { signature: c.signature };
        throw new Error("Stored call permission has neither to nor signature");
      }),
      spend: state.permissions.spend.map((s) => ({ limit: s.limit, period: s.period, ...(s.token ? { token: s.token as Address } : {}) })),
    },
  };
}

/** What the runtime needs from a session: quote (relay simulation) and execute. */
export interface SessionExecutor {
  walletAddress: Address;
  keyId: Hex;
  quote(calls: readonly SessionCall[]): Promise<CallsQuote>;
  execute(calls: readonly SessionCall[]): Promise<ExecuteResult>;
}

/**
 * Server/agent execution with the scoped session key. `state` is the stored
 * public half of the session (permissions + expiry); the SDK refuses a key that
 * does not match its public key.
 */
export function getAltanaSessionClient(
  sessionPrivateKey: string,
  walletAddress: string,
  state: AltanaSessionState,
  env: NodeJS.ProcessEnv = process.env,
): SessionExecutor & { client: Client; session: Session } {
  if (!PK.test(sessionPrivateKey)) throw new AltanaConfigError("ALTANA_SESSION_PRIVATE_KEY must be a 0x-prefixed 32-byte key", ["ALTANA_SESSION_PRIVATE_KEY"]);
  if (!isAddress(walletAddress)) throw new AltanaConfigError("AGENT_WALLET_ADDRESS is not an address", ["AGENT_WALLET_ADDRESS"]);
  if (state.walletAddress.toLowerCase() !== walletAddress.toLowerCase()) throw new AltanaConfigError("Stored session belongs to another wallet");
  const session = deserializeSession(sessionStateToSerialized(state), signerFromPrivateKey(sessionPrivateKey as Hex));
  const client = createAltanaClient(env);
  return {
    client,
    session,
    walletAddress: session.walletAddress,
    keyId: keyIdForSessionOrKey(session),
    quote: (calls) => client.quoteExecute({ session, calls: [...calls], feeToken: ALTANA_FEE_TOKEN }),
    execute: (calls) => client.execute({ session, calls: [...calls], feeToken: ALTANA_FEE_TOKEN }),
  };
}

/** Builds AltanaSessionState from a fresh grant (public data only). */
export function sessionStateFromGrant(args: {
  session: Session;
  keyId: Hex;
  keyHash: Hex;
  policy: SessionPolicy;
  grantTxHash?: Hex;
  nowIso?: string;
}): AltanaSessionState {
  const at = args.nowIso ?? nowIso();
  // Store what was actually granted (the SDK may add fee caps), so later executes
  // rebuild a session whose permissions match the chain exactly.
  const granted = args.session.permissions;
  const perms = { calls: granted?.calls ?? args.policy.permissions.calls, spend: granted?.spend ?? args.policy.permissions.spend };
  return {
    id: newId("altana_session"),
    walletAddress: args.session.walletAddress,
    sessionPublicKey: args.session.publicKey,
    keyId: args.keyId,
    keyHash: args.keyHash,
    expiry: args.policy.expiry,
    permissions: {
      calls: perms.calls.map((c) => ({ ...("to" in c ? { to: c.to } : {}), ...("signature" in c ? { signature: c.signature } : {}) })),
      spend: perms.spend.map((s) => ({ ...(s.token ? { token: s.token } : {}), limit: s.limit.toString(), period: s.period })),
    },
    status: "active",
    ...(args.grantTxHash ? { grantTxHash: args.grantTxHash } : {}),
    createdAt: at,
    updatedAt: at,
  };
}

/* -------------------------------------------------------------------------- */
/* Store helpers                                                               */
/* -------------------------------------------------------------------------- */

export function latestSessionState(db: Database, wallet: string): AltanaSessionState | null {
  return [...db.altanaSessions].filter((s) => s.walletAddress.toLowerCase() === wallet.toLowerCase()).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1) ?? null;
}

export function effectiveSessionStatus(s: AltanaSessionState, nowMs: number): "active" | "revoked" | "expired" {
  if (s.status === "revoked") return "revoked";
  if (s.status === "expired" || s.expiry * 1000 <= nowMs) return "expired";
  return "active";
}

const PROOF_KIND: Record<AltanaRefusal["code"], AltanaProof["kind"] | null> = {
  OVER_CAP_REVERT: "over_cap",
  ALLOWLIST_REVERT: "allowlist",
  SESSION_REVOKED: "post_revoke",
  SESSION_EXPIRED: "expired",
  RELAY_ERROR: null,
};

export function buildProof(args: {
  refusal: AltanaRefusal;
  state: AltanaSessionState;
  token: SessionPayoutToken;
  to: string;
  attemptedAmount: bigint;
  headroom: bigint | null;
  source: AltanaProof["source"];
  nowIso?: string;
}): AltanaProof | null {
  const kind = PROOF_KIND[args.refusal.code];
  if (!kind) return null;
  return {
    id: newId("altana_proof"),
    createdAt: args.nowIso ?? nowIso(),
    kind,
    code: args.refusal.code,
    label: RELAY_SIMULATION_LABEL,
    altanaCode: args.refusal.altanaCode.slice(0, 64),
    selector: args.refusal.selector,
    revertName: args.refusal.revertName,
    relayMessage: args.refusal.relayMessage,
    walletAddress: args.state.walletAddress,
    sessionKeyId: args.state.keyId,
    token: args.token,
    to: args.to,
    attemptedAmount: args.attemptedAmount.toString(),
    headroom: args.headroom === null ? null : args.headroom.toString(),
    source: args.source,
  };
}

/* -------------------------------------------------------------------------- */
/* Runtime                                                                     */
/* -------------------------------------------------------------------------- */

export interface AltanaRuntimeDeps {
  store: Store;
  /** Builds the executor for the stored session (default: env session key). */
  executorFor(state: AltanaSessionState): SessionExecutor;
  waitForReceipt(hash: Hex): Promise<{ status: "success" | "reverted"; logs: readonly Pick<Log, "address" | "topics" | "data">[] }>;
  verifyTag(hash: Hex): Promise<VerifyTagResult>;
  /** Does the account hold this key hash on Celo? */
  hasKey(wallet: Address, keyHash: Hex): Promise<boolean>;
  wallet: Address;
  nowMs(): number;
  source: AltanaProof["source"];
}

export function defaultAltanaDeps(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AltanaRuntimeDeps> = {}): AltanaRuntimeDeps {
  const wallet = env.AGENT_WALLET_ADDRESS?.trim();
  if (!wallet || !isAddress(wallet)) throw new AltanaConfigError("AGENT_WALLET_ADDRESS is not set", ["AGENT_WALLET_ADDRESS"]);
  const client = getCeloPublicClient();
  const tx = defaultTxValidationDeps(client);
  return {
    store: getStore(),
    executorFor: (state) => {
      const key = env.ALTANA_SESSION_PRIVATE_KEY?.trim();
      if (!key) throw new AltanaConfigError("ALTANA_SESSION_PRIVATE_KEY is not set", ["ALTANA_SESSION_PRIVATE_KEY"]);
      return getAltanaSessionClient(key, wallet, state, env);
    },
    waitForReceipt: async (hash) => {
      const r = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
      return { status: r.status, logs: r.logs };
    },
    verifyTag: tx.verifyTag,
    hasKey: (w, keyHash) => accountHasKey(client as unknown as PublicClient, w, keyHash),
    wallet: wallet as Address,
    nowMs: () => Date.now(),
    source: env.VERCEL ? "server" : "local-script",
    ...overrides,
  };
}

async function requireSession(deps: AltanaRuntimeDeps): Promise<{ db: Database; state: AltanaSessionState }> {
  const db = await deps.store.read();
  const state = latestSessionState(db, deps.wallet);
  if (!state) throw new AltanaConfigError("No Altana session is stored yet. Run `npm run altana:setup -- --send` first.");
  return { db, state };
}

async function storeProof(deps: AltanaRuntimeDeps, proof: AltanaProof | null) {
  if (!proof) return;
  await deps.store.update((db) => {
    db.altanaProofs.push(proof);
  });
}

export interface ScopedExecution {
  txHash: Hex;
  callsId: Hex;
  logs: readonly Pick<Log, "address" | "topics" | "data">[];
  tag: Extract<VerifyTagResult, { ok: true }>;
}

/**
 * Runs allowlisted calls with the session key: local guard, relay simulation
 * (`quoteExecute`), `execute`, receipt, ERC-8021 check. A refusal is stored as
 * evidence and thrown as AltanaRefusalError; nothing was broadcast in that case.
 */
export async function runScopedCalls(
  calls: readonly SessionCall[],
  ctx: { token: SessionPayoutToken; to: string; amount: bigint },
  deps: AltanaRuntimeDeps,
): Promise<ScopedExecution> {
  const { db, state } = await requireSession(deps);
  const status = effectiveSessionStatus(state, deps.nowMs());
  const period = state.permissions.spend[0]?.period ?? "day";
  const room = headroomFor(state.permissions.spend, TOKENS[ctx.token].address, spentInPeriod(db, deps.wallet, ctx.token, period, deps.nowMs()));

  const refuse = async (refusal: AltanaRefusal): Promise<never> => {
    const proof = buildProof({ refusal, state, token: ctx.token, to: ctx.to, attemptedAmount: ctx.amount, headroom: room?.headroom ?? null, source: deps.source });
    await storeProof(deps, proof);
    throw new AltanaRefusalError(refusal, proof);
  };

  try {
    assertSessionCalls(calls, state.permissions.calls);
  } catch (err) {
    if (err instanceof PolicyError) return refuse(classifyAltanaFailure(err));
    throw err;
  }
  if (status !== "active") {
    // Known locally: do not spend a relay round trip on a dead key.
    return refuse({
      code: status === "revoked" ? "SESSION_REVOKED" : "SESSION_EXPIRED",
      altanaCode: status === "revoked" ? "local:revoked" : "session_expired",
      selector: null,
      revertName: null,
      relayMessage: null,
      message: status === "revoked" ? `Session key was revoked (${state.revokeTxHash ?? "tx pending"}).` : "Session key has expired.",
    });
  }

  const executor = deps.executorFor(state);
  let result: ExecuteResult;
  try {
    await executor.quote(calls);
    result = await executor.execute(calls);
  } catch (err) {
    const refusal = classifyAltanaFailure(err, { sessionStatus: status });
    if (refusal.code === "RELAY_ERROR") throw new AltanaExecutionError(refusal.message, { refusal });
    return refuse(refusal);
  }
  if (result.status !== "CONFIRMED" || !result.transactionHash) {
    throw new AltanaExecutionError(`Altana relay reported ${result.status}${result.statusCode ? ` (status ${result.statusCode})` : ""}; reconcile before retrying.`, {
      callsId: result.callsId,
      txHash: result.transactionHash,
      statusCode: result.statusCode,
      status: result.status,
    });
  }
  const hash = result.transactionHash;
  const receipt = await deps.waitForReceipt(hash);
  if (receipt.status !== "success") throw new AltanaExecutionError(`Tx ${hash} reverted on Celo.`, { txHash: hash, callsId: result.callsId });
  const tag = await deps.verifyTag(hash);
  if (!tag.ok) throw new AltanaExecutionError(`Tx ${hash} landed but could not be re-read: ${tag.message}`, { txHash: hash, callsId: result.callsId });
  return { txHash: hash, callsId: result.callsId, logs: receipt.logs, tag };
}

export interface ScopedPayoutInput {
  token: SessionPayoutToken;
  to: string;
  /** Atomic units in the token's own decimals. */
  amountAtomic: bigint | string;
  caseId?: string;
  runId?: string;
  meta?: Record<string, string>;
}

export interface ScopedPayoutResult {
  txHash: Hex;
  callsId: Hex;
  receipt: ReceiptEvent;
  /** Spent in the current cap period for this token, including this payout (excludes relay fees). */
  spentInPeriod: string;
  attribution: { codes: string[]; verdict: string; combinedAltana: boolean };
}

/**
 * ERC-20 payout through the Altana session key. Verifies the receipt and the
 * Transfer log, records the real hash and the updated spend total.
 */
export async function executeScopedTokenPayout(input: ScopedPayoutInput, deps: AltanaRuntimeDeps = defaultAltanaDeps()): Promise<ScopedPayoutResult> {
  if (!isSessionPayoutToken(input.token)) throw new PolicyError("INVALID_CALL", `Token ${String(input.token)} is not a session payout token`);
  const amount = BigInt(input.amountAtomic);
  if (input.to.toLowerCase() === deps.wallet.toLowerCase()) throw new PolicyError("INVALID_CALL", "Payout recipient is the agent wallet itself");
  const call = buildTokenTransferCall(input.token, input.to, amount);
  const exec = await runScopedCalls([call], { token: input.token, to: input.to, amount }, deps);

  const moved = transferredAmount(exec.logs, input.token, { from: deps.wallet, to: input.to });
  if (moved !== amount) {
    throw new AltanaExecutionError(`Tx ${exec.txHash} landed, but its Transfer log shows ${moved} instead of ${amount}.`, { txHash: exec.txHash, callsId: exec.callsId });
  }

  const receipt: ReceiptEvent = {
    id: newId("rcpt"),
    createdAt: new Date(deps.nowMs()).toISOString(),
    kind: "payout_transfer",
    chainId: 42220,
    txHash: exec.txHash,
    callsId: exec.callsId,
    from: deps.wallet,
    to: input.to,
    token: input.token,
    amount: amount.toString(),
    attributionCodes: exec.tag.codes,
    attributionVerified: exec.tag.verdict === "match" && exec.tag.credited,
    ...(input.caseId ? { caseId: input.caseId } : {}),
    ...(input.runId ? { runId: input.runId } : {}),
    meta: { ...(input.meta ?? {}) },
  };
  const spent = await deps.store.update((db) => {
    const state = latestSessionState(db, deps.wallet);
    const period = state?.permissions.spend[0]?.period ?? "day";
    db.receipts.push(receipt);
    const total = spentInPeriod(db, deps.wallet, input.token, period, deps.nowMs());
    receipt.meta = { ...receipt.meta, spentInPeriod: total.toString(), period };
    if (state) state.updatedAt = nowIso();
    return total;
  });
  return {
    txHash: exec.txHash,
    callsId: exec.callsId,
    receipt,
    spentInPeriod: spent.toString(),
    attribution: { codes: exec.tag.codes, verdict: exec.tag.verdict, combinedAltana: exec.tag.combinedAltana },
  };
}

/* -------------------------------------------------------------------------- */
/* Over-cap / post-revoke probe                                                */
/* -------------------------------------------------------------------------- */

/** One relay simulation per kind per minute; the stored proof is served in between. */
export const PROBE_COOLDOWN_MS = 60_000;

export class GuardNotTriggeredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardNotTriggeredError";
  }
}

/**
 * Asks the relay to simulate a USD₮ transfer the session must not be able to
 * make, from the wallet TO ITSELF (so even a broken guard would move nothing out):
 *   - active session: cap + 1 USD₮ (over the cap whatever was spent) → OVER_CAP_REVERT;
 *   - revoked/expired session: 1 USD₮ → SESSION_REVOKED / SESSION_EXPIRED.
 * `live: true` (local `--send` only) calls `execute` instead of `quoteExecute`;
 * the relay still refuses before broadcasting.
 */
export async function runOverCapProbe(deps: AltanaRuntimeDeps, opts: { live?: boolean; force?: boolean } = {}): Promise<{ freshness: "fresh" | "cached"; proof: AltanaProof }> {
  const { db, state } = await requireSession(deps);
  const now = deps.nowMs();
  const status = effectiveSessionStatus(state, now);
  const wanted: AltanaProof["kind"] = status === "revoked" ? "post_revoke" : status === "expired" ? "expired" : "over_cap";

  if (!opts.force) {
    const cached = [...db.altanaProofs]
      .filter((p) => p.sessionKeyId === state.keyId && p.kind === wanted)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .at(-1);
    if (cached && now - Date.parse(cached.createdAt) < PROBE_COOLDOWN_MS) return { freshness: "cached", proof: cached };
  }

  const usdt = TOKENS.USDT.address;
  const period = state.permissions.spend.find((s) => s.token?.toLowerCase() === usdt.toLowerCase())?.period ?? "day";
  const room = headroomFor(state.permissions.spend, usdt, spentInPeriod(db, deps.wallet, "USDT", period, now));
  const amount = wanted === "over_cap" ? (room?.cap ?? BigInt(0)) + BigInt(1_000_000) : BigInt(1_000_000);
  const call = buildTokenTransferCall("USDT", deps.wallet, amount);
  assertSessionCalls([call], state.permissions.calls);

  let refusal: AltanaRefusal;
  try {
    const executor = deps.executorFor(state);
    if (opts.live) await executor.execute([call]);
    else await executor.quote([call]);
    throw new GuardNotTriggeredError(
      wanted === "over_cap"
        ? `The relay accepted a ${amount} USD₮ transfer above the cap. Check the session's spend permissions.`
        : "The relay accepted a call from a session that should be dead. Check the revoke on-chain.",
    );
  } catch (err) {
    if (err instanceof GuardNotTriggeredError || err instanceof AltanaConfigError) throw err;
    refusal = classifyAltanaFailure(err, { sessionStatus: status });
  }
  if (refusal.code === "RELAY_ERROR") throw new AltanaExecutionError(`The relay did not give a policy answer: ${refusal.message}`, { refusal });
  const proof = buildProof({ refusal, state, token: "USDT", to: deps.wallet, attemptedAmount: amount, headroom: room?.headroom ?? null, source: deps.source, nowIso: new Date(now).toISOString() })!;
  await storeProof(deps, proof);
  return { freshness: "fresh", proof };
}

/* -------------------------------------------------------------------------- */
/* Grant / revoke records (RPC-verified)                                       */
/* -------------------------------------------------------------------------- */

type VerifyDeps = Pick<AltanaRuntimeDeps, "store" | "verifyTag" | "hasKey" | "wallet" | "nowMs"> & Partial<Pick<AltanaRuntimeDeps, "waitForReceipt">>;

export class TxCheckError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: "TX_NOT_FOUND" | "RPC_ERROR" | "TX_INVALID",
  ) {
    super(message);
    this.name = "TxCheckError";
  }
}

type OwnerTxCheck = { codes: string[]; attributionVerified: boolean };

/**
 * Checks an owner (admin-key) Altana tx: grant or revoke.
 *
 * The Altana SDK tags only `execute` calls, so grants and revokes carry no
 * ERC-8021 tag, and the relay's executor is the outer `from`. The tx is ours
 * when it succeeded on Celo and either verifyTx credits the agent wallet or the
 * receipt holds an event emitted by the agent wallet's own account code. The
 * caller then checks the key state on-chain (`hasKey`), which only this
 * wallet's admin key can change.
 */
async function validateOwnerTx(hash: Hex, deps: VerifyDeps): Promise<OwnerTxCheck> {
  const tag = await deps.verifyTag(hash);
  if (!tag.ok) throw new TxCheckError(tag.message, tag.status, tag.code);
  if (tag.receiptStatus !== "success") throw new TxCheckError(`Tx ${hash} is ${tag.receiptStatus}, not a successful mainnet tx.`, 409, "TX_INVALID");
  const wallet = deps.wallet.toLowerCase();
  let ours = (tag.sender ?? "").toLowerCase() === wallet;
  if (!ours && deps.waitForReceipt) {
    const rcpt = await deps.waitForReceipt(hash);
    ours = rcpt.status === "success" && rcpt.logs.some((l) => l.address.toLowerCase() === wallet);
  }
  if (!ours) throw new TxCheckError(`Tx ${hash} is credited to ${tag.sender ?? tag.from}, not the agent wallet ${deps.wallet}.`, 422, "TX_INVALID");
  return { codes: tag.codes, attributionVerified: tag.verdict === "match" && tag.credited };
}

/**
 * Persists a granted session after checking on Celo that the grant tx
 * succeeded and belongs to the agent wallet (validateOwnerTx), and that the
 * account now holds the key. The tag is recorded as found (grants are untagged).
 */
export async function recordVerifiedGrant(state: AltanaSessionState, deps: VerifyDeps): Promise<AltanaSessionState> {
  if (state.walletAddress.toLowerCase() !== deps.wallet.toLowerCase()) throw new TxCheckError("Session wallet is not AGENT_WALLET_ADDRESS", 422, "TX_INVALID");
  if (!state.grantTxHash) throw new TxCheckError("A session needs its grantTxHash", 422, "TX_INVALID");
  const v = await validateOwnerTx(state.grantTxHash as Hex, deps);
  if (state.keyHash !== keyHashForSessionOrKey(state.sessionPublicKey as Hex)) throw new TxCheckError("keyHash does not match the session public key", 422, "TX_INVALID");
  if (state.keyId !== keyIdForSessionOrKey(state.sessionPublicKey as Hex)) throw new TxCheckError("keyId does not match the session public key", 422, "TX_INVALID");
  if (state.status === "active" && !(await deps.hasKey(deps.wallet, state.keyHash as Hex))) {
    throw new TxCheckError("The account does not hold this session key on Celo", 409, "TX_INVALID");
  }
  if (state.status === "revoked") {
    if (!state.revokeTxHash) throw new TxCheckError("A revoked session needs its revokeTxHash", 422, "TX_INVALID");
    await validateOwnerTx(state.revokeTxHash as Hex, deps);
    if (await deps.hasKey(deps.wallet, state.keyHash as Hex)) throw new TxCheckError("The account still holds this key; the revoke did not take", 409, "TX_INVALID");
  }
  return deps.store.update((db) => {
    const existing = db.altanaSessions.find((s) => s.id === state.id || s.keyId === state.keyId);
    if (existing) Object.assign(existing, state, { id: existing.id, createdAt: existing.createdAt, updatedAt: nowIso() });
    else db.altanaSessions.push(state);
    if (!db.receipts.some((r) => r.kind === "altana_session_granted" && r.txHash === state.grantTxHash)) {
      db.receipts.push({
        id: newId("rcpt"),
        createdAt: state.createdAt,
        kind: "altana_session_granted",
        chainId: 42220,
        txHash: state.grantTxHash,
        from: deps.wallet,
        attributionCodes: v.codes,
        attributionVerified: v.attributionVerified,
        meta: { keyId: state.keyId, ...(v.codes.length ? {} : { detail: "Altana admin action · no ERC-8021 tag (the SDK tags session executes only)" }) },
      });
    }
    return existing ?? state;
  });
}

/**
 * Records a revoke after checking the tx on Celo (success, belongs to the
 * agent wallet) and that the account no longer holds the key.
 */
export async function recordVerifiedRevoke(revokeTxHash: Hex, deps: VerifyDeps): Promise<AltanaSessionState> {
  const db = await deps.store.read();
  const state = latestSessionState(db, deps.wallet);
  if (!state) throw new TxCheckError("No stored Altana session to mark revoked", 404, "TX_INVALID");
  if (state.revokeTxHash && state.revokeTxHash.toLowerCase() === revokeTxHash.toLowerCase()) return state;
  const v = await validateOwnerTx(revokeTxHash, deps);
  if (await deps.hasKey(deps.wallet, state.keyHash as Hex)) {
    throw new TxCheckError("The account still holds the session key after this tx; it is not the revoke", 409, "TX_INVALID");
  }
  return deps.store.update((draft) => {
    const s = draft.altanaSessions.find((x) => x.id === state.id)!;
    s.status = "revoked";
    s.revokeTxHash = revokeTxHash;
    s.updatedAt = new Date(deps.nowMs()).toISOString();
    if (!draft.receipts.some((r) => r.kind === "altana_session_revoked" && r.txHash === revokeTxHash)) {
      draft.receipts.push({
        id: newId("rcpt"),
        createdAt: s.updatedAt,
        kind: "altana_session_revoked",
        chainId: 42220,
        txHash: revokeTxHash,
        from: deps.wallet,
        attributionCodes: v.codes,
        attributionVerified: v.attributionVerified,
        meta: { keyId: s.keyId, ...(v.codes.length ? {} : { detail: "Altana admin action · no ERC-8021 tag (the SDK tags session executes only)" }) },
      });
    }
    return { ...s };
  });
}

/** Local dev only: revoke with the admin key, then record it through the same RPC checks. */
export async function revokeWithAdminKey(admin: AltanaAdminClient, deps: VerifyDeps & Pick<AltanaRuntimeDeps, "waitForReceipt">): Promise<{ state: AltanaSessionState; txHash: Hex }> {
  const db = await deps.store.read();
  const state = latestSessionState(db, deps.wallet);
  if (!state) throw new AltanaConfigError("No stored Altana session to revoke");
  if (admin.wallet.address.toLowerCase() !== deps.wallet.toLowerCase()) throw new AltanaConfigError("AGENT_PRIVATE_KEY does not control AGENT_WALLET_ADDRESS");
  const res = await admin.revokeSession(state.sessionPublicKey as Hex);
  if (!res.transactionHash) throw new AltanaExecutionError("Revoke returned no Celo transaction (the account did not hold the key?)");
  const rcpt = await deps.waitForReceipt(res.transactionHash);
  if (rcpt.status !== "success") throw new AltanaExecutionError(`Revoke tx ${res.transactionHash} reverted`, { txHash: res.transactionHash });
  return { state: await recordVerifiedRevoke(res.transactionHash, deps), txHash: res.transactionHash };
}

/* -------------------------------------------------------------------------- */
/* Rebuild a granted session from the grant tx's own events                    */
/* -------------------------------------------------------------------------- */

const ACCOUNT_EVENTS = parseAbi([
  "event Authorized(bytes32 indexed keyHash, (uint40 expiry, uint8 keyType, bool isSuperAdmin, bytes publicKey) key)",
  "event CanExecuteSet(bytes32 keyHash, address target, bytes4 fnSel, bool can)",
  "event SpendLimitSet(bytes32 keyHash, address token, uint8 period, uint256 limit)",
]);

/** The account's "any function" selector. */
const ANY_FN_SEL = "0x32323232";

/** Selectors our policy uses, back to the signatures the stored state carries. */
const KNOWN_SELECTORS: Record<string, string> = Object.fromEntries(
  ["transfer(address,uint256)", "approve(address,uint256)", "approve(address,address,uint160,uint48)"].map((sig) => [toFunctionSelector(`function ${sig}`), sig]),
);

/**
 * Rebuilds AltanaSessionState for `sessionPublicKey` from the account events a
 * grant tx emitted (Authorized, CanExecuteSet, SpendLimitSet). The chain is the
 * source of truth: the result holds exactly what the account enforces. Throws
 * when the tx did not authorize this key on `wallet`.
 */
export function sessionStateFromGrantLogs(args: {
  wallet: Address;
  sessionPublicKey: Hex;
  grantTxHash: Hex;
  logs: readonly Pick<Log, "address" | "topics" | "data">[];
  nowIso?: string;
}): AltanaSessionState {
  const keyHash = keyHashForSessionOrKey(args.sessionPublicKey).toLowerCase();
  const own = args.logs.filter((l) => l.address.toLowerCase() === args.wallet.toLowerCase());
  const events = parseEventLogs({ abi: ACCOUNT_EVENTS, logs: own.map((l) => ({ ...l, blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false })) as Log[], strict: false });
  const forKey = events.filter((e) => typeof e.args.keyHash === "string" && e.args.keyHash.toLowerCase() === keyHash);

  const auth = forKey.find((e) => e.eventName === "Authorized");
  if (!auth || auth.eventName !== "Authorized" || !auth.args.key) throw new TxCheckError(`Tx ${args.grantTxHash} did not authorize this session key on ${args.wallet}`, 422, "TX_INVALID");

  const calls: AltanaSessionState["permissions"]["calls"] = [];
  const spend: AltanaSessionState["permissions"]["spend"] = [];
  for (const e of forKey) {
    if (e.eventName === "CanExecuteSet" && e.args.can && e.args.target && e.args.fnSel) {
      const sel = e.args.fnSel.toLowerCase();
      if (sel === ANY_FN_SEL) calls.push({ to: e.args.target });
      else calls.push({ to: e.args.target, signature: KNOWN_SELECTORS[sel] ?? sel });
    }
    if (e.eventName === "SpendLimitSet" && e.args.token !== undefined && e.args.limit !== undefined && e.args.period !== undefined) {
      const period = SPEND_PERIODS[Number(e.args.period)];
      if (!period) throw new TxCheckError(`Unknown spend period ${e.args.period} in ${args.grantTxHash}`, 422, "TX_INVALID");
      const token = e.args.token.toLowerCase() === "0x0000000000000000000000000000000000000000" ? undefined : e.args.token;
      spend.push({ ...(token ? { token } : {}), limit: e.args.limit.toString(), period });
    }
  }
  if (!calls.length || !spend.length) throw new TxCheckError(`Tx ${args.grantTxHash} set no call or spend permissions for this key`, 422, "TX_INVALID");

  const at = args.nowIso ?? nowIso();
  return {
    id: newId("altana_session"),
    walletAddress: args.wallet,
    sessionPublicKey: args.sessionPublicKey,
    keyId: keyIdForSessionOrKey(args.sessionPublicKey),
    keyHash: keyHashForSessionOrKey(args.sessionPublicKey),
    expiry: Number(auth.args.key.expiry),
    permissions: { calls, spend },
    status: "active",
    grantTxHash: args.grantTxHash,
    createdAt: at,
    updatedAt: at,
  };
}
