/**
 * Drives the three Self gate lanes against a running PocketLab with REAL agents.
 *
 *   npm run self:demo -- [--url https://your-host] [--job gate-demo]
 *
 * Needs two agent private keys registered with Self Agent ID on mainnet by the
 * SAME person (local .env.local only, never committed or deployed):
 *   SELF_TESTER_A_KEY, SELF_TESTER_B_KEY
 *
 * Expected on a fresh job: A → 200 (claims the human's first attempt),
 * unsigned bot → 403 UNVERIFIED_AGENT, B → 429 SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED.
 * No transaction is sent; the gate only reads the Self registry.
 */
import { argValue, envOrNull, requireEnv, run } from "./_env";

import { SelfAgent } from "@selfxyz/agent-sdk";

import { CONTRACTS } from "@/lib/celo-config";

type Lane = { name: string; expect: number; send: (url: string, body: string) => Promise<Response> };

function agentLane(name: string, key: string, expect: number): Lane {
  const agent = new SelfAgent({ privateKey: key, network: "mainnet", registryAddress: CONTRACTS.selfAgentRegistry, rpcUrl: envOrNull("CELO_RPC_URL") ?? undefined });
  return {
    name: `${name} (${agent.address})`,
    expect,
    send: (url, body) => agent.fetch(url, { method: "POST", body, headers: { "content-type": "application/json" } }),
  };
}

run(async () => {
  const base = (argValue("url") ?? envOrNull("POCKETLAB_URL") ?? "http://localhost:3000").replace(/\/+$/, "");
  const jobId = argValue("job") ?? "gate-demo";
  const url = `${base}/api/self/test-gate`;
  const body = JSON.stringify({ jobId });

  const lanes: Lane[] = [
    agentLane("Agent A", requireEnv("SELF_TESTER_A_KEY"), 200),
    { name: "Unsigned bot", expect: 403, send: (u, b) => fetch(u, { method: "POST", body: b, headers: { "content-type": "application/json" } }) },
    agentLane("Agent B · same human", requireEnv("SELF_TESTER_B_KEY"), 429),
  ];

  console.log(`Gate   ${url}\nJob    ${jobId}\n`);
  let mismatches = 0;
  for (const lane of lanes) {
    const res = await lane.send(url, body);
    const json = (await res.json().catch(() => ({}))) as { code?: string; message?: string; gate?: { decision?: string; selfAgentId?: string; priorSelfAgentId?: string; nullifierPrefix?: string } };
    const ok = res.status === lane.expect;
    if (!ok) mismatches++;
    console.log(`${ok ? "✓" : "✗"} ${lane.name}\n    HTTP ${res.status} (expected ${lane.expect}) ${json.code ?? ""}`);
    if (json.gate) console.log(`    decision ${json.gate.decision} · agent #${json.gate.selfAgentId ?? "—"} · nullifier ${json.gate.nullifierPrefix ?? "—"}${json.gate.priorSelfAgentId ? ` · slot held by #${json.gate.priorSelfAgentId}` : ""}`);
    if (json.message) console.log(`    ${json.message}`);
  }
  console.log(`\nLive log: GET ${url}`);
  if (mismatches) {
    console.log(`${mismatches} lane(s) differed. If A got 429, another agent of this human already holds "${jobId}"; rerun with --job <new id>.`);
    process.exitCode = 1;
  }
});
