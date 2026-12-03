/**
 * Tester onboarding with Self Agent ID (option "a": PocketLab holds the key).
 *
 * 1. startTesterRegistration(): asks the Self Agent ID API for a wallet-free
 *    registration. Self returns a deep link / QR for the tester's Self app and
 *    generates the agent key. We store the session token sealed, and give the
 *    browser a random cookie token (only its sha256 is stored).
 * 2. refreshTester(): polls Self's status endpoint (the token rotates on every
 *    poll). On "completed" it exports the agent key once, seals it, and marks
 *    the tester registered with their on-chain agentId.
 * 3. signedClaimRequest(): signs a claim with the tester's agent key, so the
 *    claim still goes through the SelfAgentVerifier gate in self-gate.ts.
 */
import "server-only";

import { SelfAgent, requestRegistration } from "@selfxyz/agent-sdk";
import { cookies } from "next/headers";
import { SERVICES } from "@/lib/celo-config";
import { open, randomToken, seal, sha256 } from "@/lib/secret-box";
import { getStore, newId, nowIso, type Tester } from "@/lib/store";

export const TESTER_COOKIE = "pl_tester";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const network = () => (process.env.SELF_NETWORK === "testnet" ? "testnet" : "mainnet");

/** Public view of a tester, safe to send to the browser. */
export interface TesterView {
  status: Tester["status"];
  agentAddress: string;
  selfAgentId?: string;
  deepLink?: string;
  scanUrl?: string;
  registrationExpiresAt?: string;
  error?: string;
}

export const toView = (t: Tester): TesterView => ({
  status: t.status,
  agentAddress: t.agentAddress,
  selfAgentId: t.selfAgentId,
  deepLink: t.status === "pending" ? t.deepLink : undefined,
  scanUrl: t.status === "pending" ? t.scanUrl : undefined,
  registrationExpiresAt: t.registrationExpiresAt,
  error: t.error,
});

export async function testerFromCookie(): Promise<Tester | null> {
  const token = (await cookies()).get(TESTER_COOKIE)?.value;
  if (!token) return null;
  const hash = sha256(token);
  const db = await getStore().read();
  return db.testers.find((t) => t.cookieHash === hash) ?? null;
}

export async function startTesterRegistration(): Promise<Tester> {
  const session = await requestRegistration({ mode: "wallet-free", network: network() });
  const token = randomToken();
  const now = nowIso();
  const tester: Tester = {
    id: newId("tester"),
    createdAt: now,
    updatedAt: now,
    cookieHash: sha256(token),
    status: "pending",
    agentAddress: session.agentAddress,
    sealedSessionToken: seal(session.sessionToken),
    deepLink: session.deepLink,
    scanUrl: session.scanUrl,
    registrationExpiresAt: new Date(session.expiresAt).toISOString(),
  };
  await getStore().update((db) => {
    db.testers.push(tester);
  });
  (await cookies()).set(TESTER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COOKIE_MAX_AGE,
  });
  return tester;
}

interface StatusResponse {
  stage?: string;
  sessionToken?: string;
  agentId?: number | string;
  agentAddress?: string;
}

async function selfApi<T>(path: string, token: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${SERVICES.selfAgentApiUrl}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

/**
 * Advance a pending tester by one status poll. Runs inside one store update so
 * two concurrent polls cannot both spend the rotating token.
 */
export async function refreshTester(testerId: string): Promise<Tester> {
  return getStore().update(async (db) => {
    const t = db.testers.find((x) => x.id === testerId);
    if (!t) throw new Error("Tester not found");
    if (t.status !== "pending" || !t.sealedSessionToken) return t;

    const fail = (status: "failed" | "expired", error: string) => {
      t.status = status;
      t.error = error;
      t.sealedSessionToken = undefined;
      t.updatedAt = nowIso();
      return t;
    };

    const token = open(t.sealedSessionToken);
    const st = await selfApi<StatusResponse>("/api/agent/register/status", token);
    if (st.status === 410) return fail("expired", "Registration link expired. Start again.");
    if (st.status >= 400) {
      t.error = `Self status check failed (${st.status})`;
      t.updatedAt = nowIso();
      return t;
    }
    const latest = st.body.sessionToken ?? token;
    t.sealedSessionToken = seal(latest);
    t.error = undefined;
    t.updatedAt = nowIso();

    if (st.body.stage === "failed") return fail("failed", "Self registration failed on-chain.");
    if (st.body.stage === "expired") return fail("expired", "Registration link expired. Start again.");
    if (st.body.stage !== "completed") return t;

    const exp = await selfApi<{ privateKey?: string }>("/api/agent/register/export", latest, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: latest }),
    });
    if (exp.status >= 400 || !exp.body.privateKey) {
      t.error = `Registered, but key export failed (${exp.status}). Retrying.`;
      return t;
    }
    t.sealedAgentKey = seal(exp.body.privateKey);
    t.selfAgentId = String(st.body.agentId);
    t.agentAddress = st.body.agentAddress ?? t.agentAddress;
    t.status = "registered";
    t.sealedSessionToken = undefined;
    t.deepLink = undefined;
    t.scanUrl = undefined;
    return t;
  });
}

/**
 * Build a Request signed with the tester's Self agent key. The claim handler
 * verifies it exactly like an external agent's request.
 */
export async function signedClaimRequest(tester: Tester, url: string, body: string): Promise<Request> {
  if (tester.status !== "registered" || !tester.sealedAgentKey) throw new Error("Tester is not registered");
  const agent = new SelfAgent({ privateKey: open(tester.sealedAgentKey), network: network() });
  const headers = await agent.signRequest("POST", url, body);
  return new Request(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body });
}
