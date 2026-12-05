/**
 * PocketLab data models and persistence.
 *
 * Storage drivers (env `POCKETLAB_STORE_DRIVER`; default "blob" when
 * `POCKETLAB_STATE_BLOB_TOKEN` is set, otherwise "file"):
 *   - "blob": one JSON document in a PRIVATE Vercel Blob store
 *       (`state/pocketlab.json`, token `POCKETLAB_STATE_BLOB_TOKEN`). Durable across
 *       cold starts and shared by every serverless instance. Reads bypass the CDN
 *       (`useCache: false`); writes are conditional on the ETag read (`ifMatch`),
 *       and `Store.update` re-runs the change on a conflict (up to 3 retries).
 *       This is deliberately NOT the public clip store (`BLOB_READ_WRITE_TOKEN`):
 *       the document holds full Self human nullifiers. Nor is it the private
 *       clip store (`CLIP_BLOB_PRIVATE_TOKEN`); `createAdapter` refuses equal tokens.
 *   - "file": one JSON document.
 *       Local:   <cwd>/.data/pocketlab.json
 *       Vercel:  <os.tmpdir()>/pocketlab/pocketlab.json  (the deploy FS is read-only;
 *                /tmp is writable but ephemeral and per-instance; fine for demos, not durable)
 *       Override with `POCKETLAB_DATA_DIR`.
 *   - "memory": in-process only (tests, or if no writable FS exists).
 *
 * If a file write fails with EROFS/EACCES/EPERM, the store logs once and keeps
 * serving from memory instead of crashing the request.
 *
 * Every read also merges the committed, read-only `data/verified-mainnet.json`
 * ledger (empty by default; see `mergeVerifiedLedger`).
 *
 * bigint values (token amounts, agent ids, nullifiers) are stored as base-10
 * strings so JSON round-trips without loss.
 *
 * Never store private keys, session signer keys or API secrets here.
 */
import "server-only";

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import verifiedMainnetLedger from "../../data/verified-mainnet.json";

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 0x-prefixed 20-byte address");
const TxHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected 0x-prefixed 32-byte hash");
const Hex = z.string().regex(/^0x[0-9a-fA-F]*$/);
/** Unsigned integer encoded as a base-10 string (atomic token units, ids, nullifiers). */
const UintString = z.string().regex(/^\d+$/, "expected base-10 unsigned integer string");
const IsoDate = z.iso.datetime();
const TokenSymbol = z.enum(["USDT", "USDC", "USAT", "cNGN", "IDRX", "wARS", "wBRL", "wMXN", "wCOP"]);
/** Currencies a tester can be paid in (USD₮ or a Textile FX local stablecoin). */
export const PayoutTokenSchema = z.enum(["USDT", "cNGN", "IDRX", "wARS", "wBRL", "wMXN", "wCOP"]);

export const TargetDeviceSchema = z.object({
  /** CSS viewport, `<width>x<height>`. */
  viewport: z.string().regex(/^\d{3,4}x\d{3,4}$/, "expected <width>x<height>, e.g. 360x800"),
  network: z.enum(["2g", "3g", "4g", "5g", "wifi"]),
});
export type TargetDevice = z.infer<typeof TargetDeviceSchema>;

/* -------------------------------------------------------------------------- */
/* Models                                                                      */
/* -------------------------------------------------------------------------- */

/** A paid QA job ordered by a developer's agent: one release URL + one user task. */
export const QACaseSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  /** Developer agent wallet that paid over x402. */
  requesterAgentAddress: Address,
  requesterErc8004AgentId: UintString.optional(),
  /** Named developer or team shown on the bench, e.g. "Ama Owusu · Mercado Nine". */
  requesterName: z.string().min(1).max(80).optional(),
  releaseUrl: z.url(),
  /** The single user task the tester performs, e.g. "Sign up and add an item to cart". */
  task: z.string().min(1).max(500),
  platform: z.enum(["ios", "android", "any"]).default("any"),
  /** Device profile the tester must match, e.g. { viewport: "360x800", network: "3g" }. */
  targetDevice: TargetDeviceSchema.optional(),
  /** Reward to the tester, in USD₮ atomic units (6 decimals). */
  rewardUsdt: UintString,
  status: z.enum(["open", "claimed", "submitted", "accepted", "paid", "cancelled"]),
  /** Set on a retest case: the original case it re-checks. */
  retestOfCaseId: z.string().optional(),
  /** Set on a retest case: the tester hired again. */
  retestTesterNullifier: UintString.optional(),
  /** ReceiptEvent id of the x402 payment that funded this case. */
  fundingReceiptId: z.string().optional(),
});
export type QACase = z.infer<typeof QACaseSchema>;

/** One tester's attempt at a case. */
export const TestRunSchema = z.object({
  id: z.string(),
  caseId: z.string(),
  kind: z.enum(["first_attempt", "retest"]),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  testerAgentAddress: Address,
  selfAgentId: UintString,
  /** Self human nullifier: shared by every agent the same person registers. */
  humanNullifier: UintString,
  /** Where the tester wants to be paid (USD₮ or a local stablecoin via Textile FX). */
  payoutToken: PayoutTokenSchema.default("USDT"),
  payoutAddress: Address,
  status: z.enum(["claimed", "recording", "submitted", "accepted", "rejected", "paid", "expired"]),
  /** For a retest: the earlier run whose clip forms the "Before" side. */
  beforeRunId: z.string().optional(),
});
export type TestRun = z.infer<typeof TestRunSchema>;

/** The screen clip and verdict a tester uploads for a run. */
export const SubmissionSchema = z.object({
  id: z.string(),
  runId: z.string(),
  caseId: z.string(),
  createdAt: IsoDate,
  /**
   * https URL (Vercel Blob) or a same-origin local upload path (/api/uploads/<id>).
   * With `clipStorage: "blob-private"` this is an internal reference into the
   * PRIVATE clip store (not playable without the server token); buyers get a
   * short-lived signed /api/clips/<submissionId> link instead.
   */
  clipUrl: z.union([z.url({ protocol: /^https$/ }), z.string().regex(/^\/api\/uploads\/[a-f0-9]{32}$/)]),
  /** Where the clip lives. Absent on older records: public Blob URL or local path, as before. */
  clipStorage: z.enum(["blob", "local", "blob-private"]).optional(),
  /** Size and type from the signed manifest (used to answer HTTP Range requests). Absent on older records. */
  clipBytes: z.number().int().positive().optional(),
  clipMime: z.enum(["video/mp4", "video/webm"]).optional(),
  clipSha256: z.string().regex(/^[0-9a-f]{64}$/),
  clipDurationSec: z.number().positive().max(600),
  device: z.object({
    platform: z.enum(["ios", "android"]),
    model: z.string().max(100).optional(),
    osVersion: z.string().max(50).optional(),
    browser: z.string().max(100).optional(),
  }),
  verdict: z.enum(["pass", "fail", "blocked"]),
  /** Where in the clip the task broke. Required by the UI for fail/blocked verdicts. */
  failure: z
    .object({
      atSec: z.number().nonnegative().max(600),
      label: z.string().min(1).max(120),
    })
    .optional(),
  notes: z.string().max(2000).optional(),
});
export type Submission = z.infer<typeof SubmissionSchema>;

/** Any on-chain or x402 event worth showing as a receipt. */
export const ReceiptEventSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  kind: z.enum([
    "x402_payment_received",
    /** Buyer paid to unlock a completed run's clip + report. */
    "x402_unlock_received",
    "x402_payment_sent",
    "payout_transfer",
    "textile_swap",
    "erc8004_register",
    "altana_wallet_created",
    "altana_session_granted",
    "altana_session_revoked",
    "altana_execute",
    "buy_call",
  ]),
  chainId: z.literal(42220),
  txHash: TxHash.optional(),
  /** Altana relay bundle id when the tx hash is not known yet. */
  callsId: Hex.optional(),
  from: Address.optional(),
  to: Address.optional(),
  token: TokenSymbol.optional(),
  amount: UintString.optional(),
  /** Codes decoded from the tx (verifyTx / parseAttribution). Empty for untagged. */
  attributionCodes: z.array(z.string()).default([]),
  /** null = not checked yet; x402 settlements are currently untagged by the facilitator. */
  attributionVerified: z.boolean().nullable().default(null),
  caseId: z.string().optional(),
  runId: z.string().optional(),
  meta: z.record(z.string(), z.string()).optional(),
});
export type ReceiptEvent = z.infer<typeof ReceiptEventSchema>;

/** Audit log of every Self Agent ID gate decision (evidence for the Self track). */
export const SybilCheckLogSchema = z.object({
  id: z.string(),
  at: IsoDate,
  agentAddress: Address.optional(),
  selfAgentId: UintString.optional(),
  /** Legacy field. New entries store only `nullifierPrefix`; the full value lives in JobClaim/TestRun. */
  humanNullifier: UintString.optional(),
  /** First 10 digits of the human nullifier, for display. */
  nullifierPrefix: z.string().max(16).optional(),
  agentCountForHuman: UintString.optional(),
  caseId: z.string().optional(),
  /** Job (case id or demo job) the agent asked for. */
  jobId: z.string().optional(),
  isRetest: z.boolean().optional(),
  /** For a shared-human rejection: the agent that already holds the slot. */
  priorAgentAddress: Address.optional(),
  priorSelfAgentId: UintString.optional(),
  httpStatus: z.number().int().optional(),
  decision: z.enum([
    "allowed",
    "rejected_invalid_signature",
    "rejected_not_verified",
    "rejected_proof_expired",
    /** Shared per-human limit: another agent of the same nullifier took this job's first attempt. */
    "rejected_first_attempt_already_rewarded",
    "rejected_rate_limited",
    "rejected_agent_limit",
    "rejected_not_retest_tester",
    /** Registry read failed; nothing was allowed. */
    "error_rpc",
  ]),
  reason: z.string().optional(),
  /** `file:line` of the gate that made the decision. */
  codeRef: z.string(),
});
export type SybilCheckLog = z.infer<typeof SybilCheckLogSchema>;

/**
 * A human's hold on a job: written by the Self gate in the same store update
 * that checks it, so two agents of one human cannot both take a first attempt.
 */
export const JobClaimSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  jobId: z.string(),
  kind: z.enum(["first_attempt", "retest"]),
  humanNullifier: UintString,
  agentAddress: Address,
  selfAgentId: UintString,
});
export type JobClaim = z.infer<typeof JobClaimSchema>;

/** Public view of the agent's Altana session key. The session signer key stays in env/secret store. */
export const AltanaSessionStateSchema = z.object({
  id: z.string(),
  walletAddress: Address,
  sessionPublicKey: Hex,
  /** KeyStore id: keccak(publicKey). */
  keyId: Hex,
  /** Account key hash (what the account contract and getKey use). */
  keyHash: Hex,
  /** Unix seconds. */
  expiry: z.number().int().positive(),
  permissions: z.object({
    calls: z.array(z.object({ to: Address.optional(), signature: z.string().optional() })),
    spend: z.array(
      z.object({
        token: Address.optional(),
        limit: UintString,
        period: z.enum(["minute", "hour", "day", "week", "month", "year"]),
      }),
    ),
  }),
  status: z.enum(["active", "revoked", "expired"]),
  grantTxHash: TxHash.optional(),
  revokeTxHash: TxHash.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type AltanaSessionState = z.infer<typeof AltanaSessionStateSchema>;

/** Label every relay-simulation proof carries in the UI and API. */
export const RELAY_SIMULATION_LABEL = "relay simulation refused · no tx sent";

/**
 * Evidence that the Altana session key was stopped: an over-cap payment, a
 * payment after revoke, after expiry, or to a contract off the allowlist.
 * The Altana relay simulates every intent and refuses these before anything
 * is broadcast, so there is never a tx hash here, only the refusal.
 */
export const AltanaProofSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  kind: z.enum(["over_cap", "post_revoke", "expired", "allowlist"]),
  code: z.enum(["OVER_CAP_REVERT", "ALLOWLIST_REVERT", "SESSION_REVOKED", "SESSION_EXPIRED", "RELAY_ERROR"]),
  label: z.literal(RELAY_SIMULATION_LABEL),
  /** AltanaError.code from @altananetwork/sdk (e.g. spend_limit_exceeded). */
  altanaCode: z.string().max(64),
  /** 4-byte revert selector found in the relay's answer (e.g. 0x9054c912 ExceededSpendLimit). */
  selector: z.string().regex(/^0x[0-9a-f]{8}$/).nullable(),
  /** Revert name found in the relay's answer (e.g. ExceededSpendLimit, KeyDoesNotExist). */
  revertName: z.string().max(64).nullable(),
  relayMessage: z.string().max(1000).nullable(),
  walletAddress: Address,
  sessionKeyId: Hex.optional(),
  token: TokenSymbol,
  to: Address,
  attemptedAmount: UintString,
  /** Cap minus spent in the current period, when known. */
  headroom: UintString.nullable(),
  source: z.enum(["server", "local-script"]),
});
export type AltanaProof = z.infer<typeof AltanaProofSchema>;

/** How long a pre-settlement reservation blocks a competing payment for the same order. */
export const PAYMENT_INTENT_TTL_MS = 3 * 60_000;

/**
 * A paid x402 request, written BEFORE settlement (after the facilitator verified
 * the signed payment), so that:
 *   - two concurrent payments for the same unlock or retest cannot both settle;
 *   - a settlement whose result could not be stored still leaves a record with
 *     the payer, amount and order input, which `POST /api/admin/reconcile` replays.
 */
export const PaymentIntentSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  kind: z.enum(["order", "retest", "unlock"]),
  /** What the reservation locks: the case id (unlock), the original case id (retest), or the intent id (new order). */
  key: z.string().max(100),
  payer: Address,
  payTo: Address,
  /** x402 asset contract the payer signed for. */
  asset: Address,
  amountAtomic: UintString,
  /** JSON of the validated order input, so a reconcile can apply it later. */
  input: z.string().max(8192),
  status: z.enum([
    /** Verified and reserved; settlement not finished. After `expiresAt` it is uncertain (the function died) and keeps blocking until reconciled or released. */
    "reserved",
    /** Settled and recorded. */
    "settled",
    /** Settlement failed or was never attempted. Nothing was charged. */
    "released",
    /** Settlement timed out: the payment may have landed. Reconcile with the tx hash. */
    "indeterminate",
    /** Settled on Celo, but the order/unlock could not be stored. Reconcile replays it. */
    "settled_unrecorded",
    /** Settled, but the order could not be applied (e.g. a lost retest race). Owed back to the payer. */
    "refund_owed",
  ]),
  expiresAt: IsoDate,
  txHash: TxHash.optional(),
  facilitatorTransaction: z.string().max(200).optional(),
  caseId: z.string().optional(),
  receiptId: z.string().optional(),
  note: z.string().max(500).optional(),
});
export type PaymentIntent = z.infer<typeof PaymentIntentSchema>;

/**
 * The tester payout for one accepted run, executed by the agent through the
 * Altana session key (USD₮ transfer, or Textile FX swap + local transfer).
 */
export const PayoutSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  caseId: z.string(),
  runId: z.string(),
  submissionId: z.string(),
  /** The address the tester signed into the Self-gated manifest. */
  recipient: Address,
  token: PayoutTokenSchema,
  /** USD₮ atomic units the payout is funded with (the order's settled x402 amount). */
  amountUsdt: UintString,
  status: z.enum([
    /** Running now. Blocks a second run until `leaseUntil`. */
    "processing",
    "paid",
    /** Textile swap landed, local-token transfer did not. A retry sends only the transfer. */
    "partial",
    /** Refused or failed before anything was broadcast. Safe to retry. */
    "failed",
    /** A tx may have been broadcast without a confirmed result. An operator checks Celoscan first. */
    "needs_review",
  ]),
  attempts: z.number().int().nonnegative(),
  leaseUntil: IsoDate.optional(),
  swapTxHash: TxHash.optional(),
  payoutTxHash: TxHash.optional(),
  /** Local-token atomic amount received from the swap and sent to the tester. */
  receivedAtomic: UintString.optional(),
  ripioUrl: z.url().optional(),
  error: z.object({ code: z.string().max(64), message: z.string().max(1000) }).optional(),
});
export type Payout = z.infer<typeof PayoutSchema>;

export const DatabaseSchema = z.object({
  version: z.literal(1),
  cases: z.array(QACaseSchema),
  runs: z.array(TestRunSchema),
  submissions: z.array(SubmissionSchema),
  receipts: z.array(ReceiptEventSchema),
  sybilLog: z.array(SybilCheckLogSchema),
  altanaSessions: z.array(AltanaSessionStateSchema),
  /** Added in Task 3; defaults keep older JSON files readable. */
  jobClaims: z.array(JobClaimSchema).default([]),
  /** Added in Task 4. */
  altanaProofs: z.array(AltanaProofSchema).default([]),
  /** Added with private unlocks and auto-payouts. */
  paymentIntents: z.array(PaymentIntentSchema).default([]),
  payouts: z.array(PayoutSchema).default([]),
});
export type Database = z.infer<typeof DatabaseSchema>;

export const emptyDatabase = (): Database => ({
  version: 1,
  cases: [],
  runs: [],
  submissions: [],
  receipts: [],
  sybilLog: [],
  altanaSessions: [],
  jobClaims: [],
  altanaProofs: [],
  paymentIntents: [],
  payouts: [],
});

/* -------------------------------------------------------------------------- */
/* Committed verified-mainnet ledger                                           */
/* -------------------------------------------------------------------------- */

/**
 * `data/verified-mainnet.json`: an optional, read-only, committed ledger of
 * verified mainnet state. Empty by default. Only real, RPC-verified entries
 * belong here (the admin sync endpoint applies the same checks).
 */
export const VerifiedLedgerSchema = z.object({
  version: z.literal(1),
  receipts: z.array(ReceiptEventSchema).default([]),
  altanaSessions: z.array(AltanaSessionStateSchema).default([]),
  altanaProofs: z.array(AltanaProofSchema).default([]),
});
export type VerifiedLedger = z.infer<typeof VerifiedLedgerSchema>;

const receiptKey = (r: ReceiptEvent) => (r.txHash ? `tx:${r.kind}:${r.txHash.toLowerCase()}` : `id:${r.id}`);

/**
 * Merges the committed ledger into `db` in place. Stored entries win; ledger
 * entries are added only when their id (or, for receipts, kind + tx hash) is new.
 */
export function mergeVerifiedLedger(db: Database, ledger: VerifiedLedger | null | undefined): Database {
  if (!ledger) return db;
  const receiptKeys = new Set(db.receipts.flatMap((r) => [receiptKey(r), `id:${r.id}`]));
  for (const r of ledger.receipts) {
    if (receiptKeys.has(receiptKey(r)) || receiptKeys.has(`id:${r.id}`)) continue;
    db.receipts.push(r);
    receiptKeys.add(receiptKey(r));
  }
  const sessionIds = new Set(db.altanaSessions.map((s) => s.id));
  for (const s of ledger.altanaSessions) if (!sessionIds.has(s.id)) db.altanaSessions.push(s);
  const proofIds = new Set(db.altanaProofs.map((p) => p.id));
  for (const p of ledger.altanaProofs) if (!proofIds.has(p.id)) db.altanaProofs.push(p);
  return db;
}

/* -------------------------------------------------------------------------- */
/* Adapters                                                                    */
/* -------------------------------------------------------------------------- */

export interface StoreAdapter {
  readonly description: string;
  load(): Promise<Database>;
  save(db: Database): Promise<void>;
}

export class MemoryAdapter implements StoreAdapter {
  readonly description = "memory";
  private db: Database;
  constructor(initial?: Database) {
    this.db = structuredClone(initial ?? emptyDatabase());
  }
  async load() {
    return structuredClone(this.db);
  }
  async save(db: Database) {
    this.db = structuredClone(db);
  }
}

const READ_ONLY_FS_CODES = new Set(["EROFS", "EACCES", "EPERM"]);

export class JsonFileAdapter implements StoreAdapter {
  readonly description: string;
  private readonly file: string;
  private fallback: MemoryAdapter | null = null;

  constructor(dir: string) {
    this.file = path.join(dir, "pocketlab.json");
    this.description = `file:${this.file}`;
  }

  async load(): Promise<Database> {
    if (this.fallback) return this.fallback.load();
    try {
      const raw = await fs.readFile(this.file, "utf8");
      return DatabaseSchema.parse(JSON.parse(raw));
    } catch (err) {
      if (isErrno(err, "ENOENT")) return emptyDatabase();
      throw err;
    }
  }

  async save(db: Database): Promise<void> {
    if (this.fallback) return this.fallback.save(db);
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(db, null, 2), { encoding: "utf8", mode: 0o600 });
      await fs.rename(tmp, this.file); // atomic on the same filesystem
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      if (err instanceof Error && "code" in err && READ_ONLY_FS_CODES.has(String(err.code))) {
        console.warn(
          `[store] ${this.file} is not writable (${String(err.code)}); falling back to in-memory store`,
        );
        this.fallback = new MemoryAdapter(db);
        return;
      }
      throw err;
    }
  }
}

function isErrno(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.POCKETLAB_DATA_DIR?.trim()) return path.resolve(env.POCKETLAB_DATA_DIR.trim());
  if (env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME) return path.join(os.tmpdir(), "pocketlab");
  return path.join(process.cwd(), ".data");
}

/* -------------------------------------------------------------------------- */
/* Private Vercel Blob adapter (durable, shared across instances)               */
/* -------------------------------------------------------------------------- */

/** Thrown by a versioned save when another writer got there first. */
export class StoreConflictError extends Error {
  constructor(message = "The stored document changed since it was read") {
    super(message);
    this.name = "StoreConflictError";
  }
}

/** An adapter whose saves are conditional on the version that was loaded. */
export interface VersionedStoreAdapter extends StoreAdapter {
  loadVersioned(): Promise<{ db: Database; version: string | null }>;
  /** `version: null` means "create; fail if it exists". Throws StoreConflictError on a lost race. */
  saveIfVersion(db: Database, version: string | null): Promise<void>;
}

function isVersioned(a: StoreAdapter): a is VersionedStoreAdapter {
  return typeof (a as Partial<VersionedStoreAdapter>).saveIfVersion === "function";
}

/** The two Blob operations the adapter needs. Injected in tests; `vercelBlobStateIO` in production. */
export interface BlobStateIO {
  /** Latest content from origin storage, or null when the blob does not exist. */
  get(pathname: string): Promise<{ text: string; etag: string } | null>;
  /** `ifMatch: null` = create only. Must throw StoreConflictError when the precondition fails. */
  put(pathname: string, body: string, ifMatch: string | null): Promise<{ etag: string }>;
}

export const STATE_BLOB_PATHNAME = "state/pocketlab.json";

export class BlobAdapter implements VersionedStoreAdapter {
  readonly description: string;

  constructor(
    private readonly io: BlobStateIO,
    private readonly pathname: string = STATE_BLOB_PATHNAME,
  ) {
    this.description = `blob(private):${pathname}`;
  }

  async loadVersioned(): Promise<{ db: Database; version: string | null }> {
    const got = await this.io.get(this.pathname);
    if (!got) return { db: emptyDatabase(), version: null };
    return { db: DatabaseSchema.parse(JSON.parse(got.text)), version: got.etag };
  }

  async saveIfVersion(db: Database, version: string | null): Promise<void> {
    await this.io.put(this.pathname, JSON.stringify(db), version);
  }

  async load(): Promise<Database> {
    return (await this.loadVersioned()).db;
  }

  /** Unconditional save is not offered: every write goes through Store.update's versioned path. */
  async save(db: Database): Promise<void> {
    const { version } = await this.loadVersioned();
    await this.saveIfVersion(db, version);
  }
}

/** The @vercel/blob calls the state store uses. Injected in tests. */
export interface BlobOps {
  /** Blob API metadata (authoritative ETag, the one `x-if-match` is checked against). Throws BlobNotFoundError-like when missing. */
  head(pathname: string): Promise<{ url: string; etag: string; uploadedAt: Date }>;
  /** Content download. `url` is the blob URL plus a unique cache-busting parameter. */
  download(url: string): Promise<{ status: number; text: string | null; etag: string; lastModified: string | null }>;
  put(pathname: string, body: string, ifMatch: string | null): Promise<{ etag: string }>;
  isNotFound(err: unknown): boolean;
  isPreconditionFailed(err: unknown): boolean;
}

/** Reads of the state document retry this many times when the blob changes while it is read. */
export const BLOB_READ_ATTEMPTS = 4;

/** Strips the weak prefix and quotes so ETags from the API and from HTTP headers compare equal. */
export const normalizeEtag = (e: string | null | undefined) => (e ?? "").trim().replace(/^W\//i, "").replace(/^"(.*)"$/, "$1");

/** Diagnostic context carried by a refused save (no secrets: pathnames and ETags only). */
export class BlobStateConflictError extends StoreConflictError {
  constructor(readonly detail: { pathname: string; ifMatch: string | null; currentEtag: string | null }) {
    super(`The stored document changed since it was read (sent if-match ${detail.ifMatch ?? "none"}, current ${detail.currentEtag ?? "unknown"})`);
    this.name = "StoreConflictError";
  }
}

/**
 * Blob I/O on top of `BlobOps`.
 *
 * Version = the ETag from the Blob API (`head`), never the HTTP `etag` header of
 * the download: the conditional put is checked by the API against its own ETag,
 * and the download header can lag behind it after an overwrite.
 *
 * A read is accepted when the API ETag is the same before and after the content
 * download, so nothing was written in between. The download's own headers are
 * NOT used to accept or reject a read (they can lag behind the API, which is the
 * bug this fixes); a mismatch is only logged as a diagnostic.
 */
export function blobStateIO(ops: BlobOps, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): BlobStateIO {
  const headOrNull = async (pathname: string) => {
    try {
      return await ops.head(pathname);
    } catch (err) {
      if (ops.isNotFound(err)) return null;
      throw err;
    }
  };

  return {
    async get(pathname) {
      for (let attempt = 1; attempt <= BLOB_READ_ATTEMPTS; attempt++) {
        const before = await headOrNull(pathname);
        if (!before) return null;
        const sep = before.url.includes("?") ? "&" : "?";
        const res = await ops.download(`${before.url}${sep}pl_read=${randomUUID()}`);
        const after = await headOrNull(pathname);
        const unchanged = after !== null && normalizeEtag(after.etag) === normalizeEtag(before.etag);
        if (res.status === 200 && res.text !== null && unchanged) {
          if (res.etag && normalizeEtag(res.etag) !== normalizeEtag(before.etag)) {
            console.warn("[store] download ETag header differs from the Blob API ETag (using the API ETag)", { pathname, api: before.etag, header: res.etag });
          }
          return { text: res.text, etag: before.etag };
        }
        if (res.status === 404 && after === null) return null;
        if (attempt < BLOB_READ_ATTEMPTS) await sleep(150 * attempt);
      }
      throw new Error(`State blob ${pathname} kept changing during ${BLOB_READ_ATTEMPTS} reads; nothing was written.`);
    },

    async put(pathname, body, ifMatch) {
      try {
        return await ops.put(pathname, body, ifMatch);
      } catch (err) {
        const lostRace = ops.isPreconditionFailed(err) || (!ifMatch && err instanceof Error && /already exists/i.test(err.message));
        if (!lostRace) throw err;
        const current = await headOrNull(pathname).catch(() => null);
        const e = new BlobStateConflictError({ pathname, ifMatch, currentEtag: current?.etag ?? null });
        console.warn("[store] conditional save refused", e.detail);
        throw e;
      }
    },
  };
}

/** Real Blob I/O against a PRIVATE store. `token` is POCKETLAB_STATE_BLOB_TOKEN, never the public clip token. */
export function vercelBlobStateIO(token: string): BlobStateIO {
  let mod: typeof import("@vercel/blob") | null = null;
  const blob = async () => (mod ??= await import("@vercel/blob"));
  return blobStateIO({
    async head(pathname) {
      const { head } = await blob();
      const h = await head(pathname, { token });
      return { url: h.url, etag: h.etag, uploadedAt: h.uploadedAt };
    },
    async download(url) {
      const { get } = await blob();
      const r = await get(url, { access: "private", useCache: false, token, headers: { "cache-control": "no-cache" } });
      if (!r) return { status: 404, text: null, etag: "", lastModified: null };
      if (r.statusCode !== 200 || !r.stream) return { status: r.statusCode, text: null, etag: r.blob.etag, lastModified: null };
      return { status: 200, text: await new Response(r.stream).text(), etag: r.blob.etag, lastModified: r.headers.get("last-modified") };
    },
    async put(pathname, body, ifMatch) {
      const { put } = await blob();
      const res = await put(pathname, body, {
        access: "private",
        token,
        contentType: "application/json",
        addRandomSuffix: false,
        cacheControlMaxAge: 60,
        ...(ifMatch ? { ifMatch, allowOverwrite: true } : { allowOverwrite: false }),
      });
      return { etag: res.etag };
    },
    // Only called after head/put threw, so the module is loaded.
    isNotFound: (err) => Boolean(mod && err instanceof mod.BlobNotFoundError),
    isPreconditionFailed: (err) => Boolean(mod && err instanceof mod.BlobPreconditionFailedError),
  });
}

/**
 * `CLIP_BLOB_PRIVATE_TOKEN` (the PRIVATE clip store) must be its own store:
 * not the state store (which holds full Self nullifiers) and not the public
 * clip store (whose blobs anyone with the URL can read). Returns the problem, or null.
 */
export function clipPrivateTokenProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const clipToken = env.CLIP_BLOB_PRIVATE_TOKEN?.trim();
  if (!clipToken) return null;
  if (clipToken === env.POCKETLAB_STATE_BLOB_TOKEN?.trim()) return "CLIP_BLOB_PRIVATE_TOKEN must be a separate PRIVATE clip store, not the state store token (POCKETLAB_STATE_BLOB_TOKEN)";
  if (clipToken === env.BLOB_READ_WRITE_TOKEN?.trim()) return "CLIP_BLOB_PRIVATE_TOKEN must be a separate PRIVATE clip store, not the public clip store token (BLOB_READ_WRITE_TOKEN)";
  return null;
}

export function createAdapter(env: NodeJS.ProcessEnv = process.env): StoreAdapter {
  const clipProblem = clipPrivateTokenProblem(env);
  if (clipProblem) throw new Error(clipProblem);
  const stateToken = env.POCKETLAB_STATE_BLOB_TOKEN?.trim();
  const driver = (env.POCKETLAB_STORE_DRIVER?.trim() || (stateToken ? "blob" : "file")).toLowerCase();
  if (driver === "memory") return new MemoryAdapter();
  if (driver === "blob") {
    if (!stateToken) throw new Error('POCKETLAB_STORE_DRIVER="blob" needs POCKETLAB_STATE_BLOB_TOKEN (a PRIVATE Blob store token)');
    if (stateToken === env.BLOB_READ_WRITE_TOKEN?.trim()) {
      throw new Error("POCKETLAB_STATE_BLOB_TOKEN must be a separate PRIVATE store, not the public clip store token");
    }
    return new BlobAdapter(vercelBlobStateIO(stateToken));
  }
  if (driver !== "file") throw new Error(`Unknown POCKETLAB_STORE_DRIVER "${driver}"`);
  return new JsonFileAdapter(resolveDataDir(env));
}

/* -------------------------------------------------------------------------- */
/* Store                                                                        */
/* -------------------------------------------------------------------------- */

/** Retries after a lost optimistic-concurrency race (so up to 4 attempts in total). */
export const STORE_CONFLICT_RETRIES = 3;

export interface StoreOptions {
  /** Read-only ledger merged into every read. Defaults to none. */
  ledger?: VerifiedLedger | null;
}

export class Store {
  /** Serializes read-modify-write cycles within this process. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly ledger: VerifiedLedger | null;

  constructor(
    private readonly adapter: StoreAdapter,
    opts: StoreOptions = {},
  ) {
    this.ledger = opts.ledger ?? null;
  }

  get description() {
    return this.adapter.description;
  }

  async read(): Promise<Database> {
    return mergeVerifiedLedger(await this.adapter.load(), this.ledger);
  }

  /**
   * Run `fn` against the latest data and persist the result atomically.
   * The draft is re-validated before saving, so a bad write never lands.
   *
   * With a versioned adapter (Blob), the save is conditional on the version
   * that was read. If another instance wrote in between, the latest document
   * is reloaded and `fn` runs again on it (up to STORE_CONFLICT_RETRIES times),
   * so `fn` must only change the draft it is given.
   */
  update<T>(fn: (draft: Database) => T | Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const adapter = this.adapter;
      if (!isVersioned(adapter)) {
        const draft = mergeVerifiedLedger(await adapter.load(), this.ledger);
        const result = await fn(draft);
        await adapter.save(DatabaseSchema.parse(draft));
        return result;
      }
      for (let attempt = 0; ; attempt++) {
        const { db, version } = await adapter.loadVersioned();
        const draft = mergeVerifiedLedger(db, this.ledger);
        const result = await fn(draft);
        try {
          await adapter.saveIfVersion(DatabaseSchema.parse(draft), version);
          return result;
        } catch (err) {
          if (!(err instanceof StoreConflictError) || attempt >= STORE_CONFLICT_RETRIES) throw err;
        }
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

export const newId = (prefix: string) => `${prefix}_${randomUUID()}`;
export const nowIso = () => new Date().toISOString();

const globalForStore = globalThis as unknown as { __pocketlabStore?: Store };

/** Process-wide store (survives Next.js dev hot reloads). Merges data/verified-mainnet.json. */
export function getStore(): Store {
  globalForStore.__pocketlabStore ??= new Store(createAdapter(), { ledger: VerifiedLedgerSchema.parse(verifiedMainnetLedger) });
  return globalForStore.__pocketlabStore;
}
