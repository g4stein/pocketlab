/**
 * PocketLab data models and persistence.
 *
 * Storage drivers (env `POCKETLAB_STORE_DRIVER`):
 *   - "file" (default): one JSON document.
 *       Local:   <cwd>/.data/pocketlab.json
 *       Vercel:  <os.tmpdir()>/pocketlab/pocketlab.json  (the deploy FS is read-only;
 *                /tmp is writable but ephemeral and per-instance; fine for demos, not durable)
 *       Override with `POCKETLAB_DATA_DIR`.
 *   - "memory": in-process only (tests, or if no writable FS exists).
 *
 * If a file write fails with EROFS/EACCES/EPERM, the store logs once and keeps
 * serving from memory instead of crashing the request.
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

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 0x-prefixed 20-byte address");
const TxHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected 0x-prefixed 32-byte hash");
const Hex = z.string().regex(/^0x[0-9a-fA-F]*$/);
/** Unsigned integer encoded as a base-10 string (atomic token units, ids, nullifiers). */
const UintString = z.string().regex(/^\d+$/, "expected base-10 unsigned integer string");
const IsoDate = z.iso.datetime();
const TokenSymbol = z.enum(["USDT", "cNGN", "IDRX", "wARS", "wBRL", "wMXN", "wCOP"]);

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
  releaseUrl: z.url(),
  /** The single user task the tester performs, e.g. "Sign up and add an item to cart". */
  task: z.string().min(1).max(500),
  platform: z.enum(["ios", "android", "any"]).default("any"),
  /** Reward to the tester, in USD₮ atomic units (6 decimals). */
  rewardUsdt: UintString,
  status: z.enum(["open", "claimed", "submitted", "accepted", "paid", "cancelled"]),
  /** Set on a retest case: the original case it re-checks. */
  retestOfCaseId: z.string().optional(),
  /** Set on a retest case: the tester hired again. */
  retestTesterNullifier: UintString.optional(),
  /** ReceiptEvent id of the x402 payment that funded this case. */
  fundingReceiptId: z.string().optional(),
  /** sha256 of the x402 payment payload; links the case to its settlement. */
  paymentRef: z.string().optional(),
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
  payoutToken: TokenSymbol.default("USDT"),
  payoutAddress: Address,
  status: z.enum(["claimed", "recording", "submitted", "accepted", "paying", "rejected", "paid", "expired"]),
  /** ReceiptEvent of the payout transfer, once paid. */
  payoutReceiptId: z.string().optional(),
  /** Last payout error, if a payout attempt failed (the run stays "accepted" for retry). */
  payoutError: z.string().optional(),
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
  /** Where the clip can be watched: an absolute URL or an app path like /api/clips/<id>. */
  clipUrl: z.string().min(1),
  /** Storage key used by the clip store. */
  clipKey: z.string().min(1),
  clipMimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/),
  clipBytes: z.number().int().positive(),
  clipSha256: z.string().regex(/^[0-9a-f]{64}$/),
  clipDurationSec: z.number().positive().max(600),
  device: z.object({
    platform: z.enum(["ios", "android"]),
    model: z.string().max(100).optional(),
    osVersion: z.string().max(50).optional(),
    browser: z.string().max(100).optional(),
  }),
  verdict: z.enum(["pass", "fail", "blocked"]),
  notes: z.string().max(2000).optional(),
});
export type Submission = z.infer<typeof SubmissionSchema>;

/** Any on-chain or x402 event worth showing as a receipt. */
export const ReceiptEventSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  kind: z.enum([
    "x402_payment_received",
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
  humanNullifier: UintString.optional(),
  agentCountForHuman: UintString.optional(),
  caseId: z.string().optional(),
  decision: z.enum([
    "allowed",
    "rejected_invalid_signature",
    "rejected_not_verified",
    "rejected_proof_expired",
    "rejected_first_attempt_already_rewarded",
    "rejected_rate_limited",
  ]),
  reason: z.string().optional(),
  /** `file:line` of the gate that made the decision. */
  codeRef: z.string(),
});
export type SybilCheckLog = z.infer<typeof SybilCheckLogSchema>;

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

/**
 * A human tester onboarded through PocketLab. PocketLab holds their Self agent
 * key (encrypted with TESTER_KEY_SECRET) and signs claims for them.
 */
export const TesterSchema = z.object({
  id: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  /** sha256 of the browser cookie token; the token itself is never stored. */
  cookieHash: z.string(),
  status: z.enum(["pending", "registered", "failed", "expired"]),
  agentAddress: Address,
  selfAgentId: UintString.optional(),
  /** Sealed (AES-256-GCM) Self agent private key, set once registered. */
  sealedAgentKey: z.string().optional(),
  /** Sealed rotating Self registration session token, while pending. */
  sealedSessionToken: z.string().optional(),
  deepLink: z.string().optional(),
  scanUrl: z.string().optional(),
  registrationExpiresAt: IsoDate.optional(),
  error: z.string().optional(),
});
export type Tester = z.infer<typeof TesterSchema>;

export const DatabaseSchema = z.object({
  version: z.literal(1),
  cases: z.array(QACaseSchema),
  runs: z.array(TestRunSchema),
  submissions: z.array(SubmissionSchema),
  receipts: z.array(ReceiptEventSchema),
  sybilLog: z.array(SybilCheckLogSchema),
  altanaSessions: z.array(AltanaSessionStateSchema),
  testers: z.array(TesterSchema).default([]),
});
export type Database = z.infer<typeof DatabaseSchema>;

const emptyDatabase = (): Database => ({
  version: 1,
  cases: [],
  runs: [],
  submissions: [],
  receipts: [],
  sybilLog: [],
  altanaSessions: [],
  testers: [],
});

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

export function createAdapter(env: NodeJS.ProcessEnv = process.env): StoreAdapter {
  const driver = (env.POCKETLAB_STORE_DRIVER ?? "file").trim().toLowerCase();
  if (driver === "memory") return new MemoryAdapter();
  if (driver !== "file") throw new Error(`Unknown POCKETLAB_STORE_DRIVER "${driver}"`);
  return new JsonFileAdapter(resolveDataDir(env));
}

/* -------------------------------------------------------------------------- */
/* Store                                                                        */
/* -------------------------------------------------------------------------- */

export class Store {
  /** Serializes read-modify-write cycles within this process. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly adapter: StoreAdapter) {}

  get description() {
    return this.adapter.description;
  }

  read(): Promise<Database> {
    return this.adapter.load();
  }

  /**
   * Run `fn` against the latest data and persist the result atomically.
   * The draft is re-validated before saving, so a bad write never lands.
   */
  update<T>(fn: (draft: Database) => T | Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const draft = await this.adapter.load();
      const result = await fn(draft);
      await this.adapter.save(DatabaseSchema.parse(draft));
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

export const newId = (prefix: string) => `${prefix}_${randomUUID()}`;
export const nowIso = () => new Date().toISOString();

const globalForStore = globalThis as unknown as { __pocketlabStore?: Store };

/** Process-wide store (survives Next.js dev hot reloads). */
export function getStore(): Store {
  globalForStore.__pocketlabStore ??= new Store(createAdapter());
  return globalForStore.__pocketlabStore;
}
