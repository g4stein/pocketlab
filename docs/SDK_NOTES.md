# PocketLab SDK notes

Verified 2026-11-30 by reading the installed `.d.ts` files, running the SDKs'
exported constants in Node, reading Celo mainnet with read-only RPC calls
(`eth_getCode`, `decimals()`, `symbol()`, `name()` via `https://forno.celo.org`),
and fetching the official docs listed in §8. No mainnet transactions were sent.

`file:line` references point into `node_modules/` at the versions below.

---

## 1. Installed versions

| Package | Version | Role | Notes |
|---|---|---|---|
| `next` | 16.4.6 | App Router framework | 16.x is required by `@x402/next` (peer `next >= 16.4.1`). Scaffold enables `cacheComponents` and `partialPrefetching`. |
| `react` / `react-dom` | 19.3.0 | UI | |
| `tailwindcss` | 4.3.3 | CSS (v4, via `@tailwindcss/turbopack` 4.3.3) | |
| `typescript` | 5.9.3 | | |
| `viem` | 2.58.8 | Chain client | |
| `zod` | 4.6.7 | Validation | Same major as `@x402/core`'s dependency. |
| `lucide-react` | 1.84.0 | Icons | |
| `tsx` | 4.23.15 (dev) | Run TS scripts | |
| `server-only` | 0.0.1 | Build-time guard for server modules | |
| `@celo/attribution-tags` | 0.7.0 | ERC-8021 tagging + verification | SKILL.md requires ≥ 0.5.0. |
| `@altananetwork/sdk` | 1.2.0 (build `dd71127`, 2026-11-23) | Smart agentic wallet, session keys, x402 buyer, ERC-8004 | Depends on `porto@0.2.37` (pinned), `ox`, `viem`. |
| `@selfxyz/agent-sdk` | 0.3.1 | Self Agent ID signing + verification | Uses `ethers@^6` internally. |
| `ethers` | 6.17.0 | Only for the Self integration | Server-side verifier; browser signing in `src/lib/client/self-tester.ts` only (§6.15). |
| `@x402/core` | 2.32.0 | x402 v2 protocol, `HTTPFacilitatorClient` | |
| `@x402/evm` | 2.32.0 | `ExactEvmScheme` (server + client) | |
| `@x402/next` | 2.32.0 | Next.js adapter (`withX402`, `paymentProxy`) | |
| `@x402/fetch` | 2.32.0 | Buyer-side `wrapFetchWithPayment` | |
| `@x402/extensions` | 2.32.0 | `declareBuilderCodeExtension` (ERC-8021 Schema 2) | |

**Not installed on purpose:**
- `@x402/paywall` is an *optional* peer of `@x402/next`, needed only for the browser paywall UI. Our buyers are agents, so I uninstalled it from `package.json`. npm still keeps it in the lockfile and `node_modules` as an optional peer (`npm explain @x402/paywall`). It pulls in wagmi, WalletConnect, Solana and Algorand wallet kits, which account for all 35 `npm audit` findings (15 moderate, 20 high). Nothing in our code imports it. If we never use the paywall UI, the next step is `npm install --omit=optional` in CI or an `overrides` entry.
- **Textile FX has no npm SDK.** RFQ v2 is plain REST (`https://api.textilecredit.com/v2`). Call it with `fetch` and validate responses with `zod`.
- `@celo/buy` is the CLI for usebuy.ai (`npm install -g @celo/buy`, Node 22+, per the Loops FAQ). It is global and optional, so it is not a project dependency.

---

## 2. Verified SDK surface

### 2.1 `@celo/attribution-tags` 0.7.0 (`dist/index.d.ts`)

| Export | Signature | Line |
|---|---|---|
| `withAttribution` | `(code: string \| readonly string[]) => <C extends AttributableClient>(client: C) => Attributed<C>` | 190 |
| `toDataSuffix` | `(code: string \| readonly string[]) => Hex` | 29 |
| `fromDataSuffix` | `(suffix: Hex) => DecodedSuffix \| null` | — |
| `verifyTx` | `({ client, hash, orchestrators?, entryPoints? }) => Promise<DecodedSuffix \| null>` | 75 |
| `verifyIntents` / `verifyUserOps` | relayed-intent / ERC-4337 variants; return `sender` = account to credit | 166 |
| `ORCHESTRATOR_ADDRESSES.celo` | `0xAF140d0416A994Aebb3fA6212B16CE6700f09751` (Orchestrator 0.5.5) | 121 |
| `ENTRY_POINT_ADDRESSES` | v0.6 – v0.9 | — |

- `withAttribution` wraps `sendTransaction`, `writeContract` and their `*Sync` variants, including plain value transfers. If the data already ends in a Schema 0 tag, it **merges** the codes into one suffix. It leaves a Schema 2 tag as is.
- Verified at runtime: `toDataSuffix("celo_66e4368ef8c6")` returns exactly `0x63656c6f5f363665343336386566386336110080218021802180218021802180218021`.
- Verified at runtime: `toDataSuffix(["altana","celo_66e4368ef8c6"])` returns `0x616c74616e612c63656c6f5f363665343336386566386336180080218021802180218021802180218021`. This is byte-identical to what Altana sends with `appCode: "celo_66e4368ef8c6"`.

### 2.2 `@altananetwork/sdk` 1.2.0

Entry point: `createClient(opts: CreateClientOptions): Client` (`dist/client.d.ts:307`).

`CreateClientOptions`:
- `chains: NetworkConfig[]`. Use the `CELO` export (`config.d.ts:179`).
- `defaultChainId?`
- `agentIdentity?: false | { name, description, image, endpoint }` (`client.d.ts:55`). This is **on by default**: after the wallet's first admin action, the SDK registers an ERC-8004 agent in its own tx, with metadata `createdWith = altana`.
- `appCode?: string | readonly string[]` (`client.d.ts:62`). This is the ERC-8021 code that goes after `altana`.
- `attribution?: false`.

`Client` methods (all take `chainId?`):

| Method | Line | Notes |
|---|---|---|
| `createWallet({ signer? })` → `Wallet & { signer }` | — | Counterfactual. No tx. **Wallet address = the admin signer's EOA address** (EIP-7702). Same address on every chain. Celo also provisions Ethereum (`provisionAlso: [1]`). |
| `grantSession({ wallet, signer, permissions, expiry, sessionSigner?, register?, feeToken?, populateCache?, onStatus? })` → `GrantSessionResult` | 242 | Result includes `keyId`, `keyHash`, `status: "granted"\|"failed"`, `legs[]`, `transactionHash?`. Always check `status`. |
| `revokeSession({ wallet, signer, session \| publicKey, feeToken? })` | 249 | One tx; revokes on every configured chain holding the key. |
| `execute({ session, calls, feeToken?, noWait? })` or `({ wallet, signer, calls })` → `ExecuteResult { callsId, transactionHash?, status, feeToken? }` | 231 | Sent through the Altana relay. |
| `fetchWithX402({ session, url, init?, preferRail?, checkApprovals?, checkSpendCap? })` | 297 | x402 buyer that applies the session's spend cap **before signing** (added in 1.2.0, issue #164). |
| `registerAgentIdentity({ wallet, signer, identity? })` | 283 | Manual ERC-8004 registration (passkey wallets, or if auto-registration failed). Never throws. |
| `quoteGrantSession`, `quoteRevokeSession`, `quoteExecute`, `feeCurrencies`, `balances`, `holdings` | — | Read-only quotes. |

Session permission types (`internal/sessions.d.ts`):
- `CallPermission = { signature, to } | { signature } | { to }` (line 16). This is the **contract allowlist**. If `calls` is omitted, all targets are allowed, so always set it.
- `SpendPermission = { limit: bigint, period: "minute"|"hour"|"day"|"week"|"month"|"year", token?: Address }` (line 25). This is the **spend cap**. `limit` is in atomic units; USD₮ on Celo has 6 decimals. Periods are fixed UTC windows, not rolling.
- `expiry: number` (line 54) is Unix seconds.
- `serializeSession` (line 378) contains no key material. Rebuild a session with `deserializeSession(stored, signerFromPrivateKey(key))`.

Constants read at runtime from the SDK:

| Constant | Value |
|---|---|
| `CELO.keyStore` | `0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c` (Sourcify-verified per Altana docs) |
| `CELO.keyStoreController` | `0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6` |
| `CELO.relayUrl` / `RELAY_URL` | `https://relay.altana.network` |
| `ERC8004_ADDRESSES[42220]` | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` |
| `PERMIT2_ADDRESS` | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| `ALTANA_CODE` | `"altana"` (always first in the tag) |
| `UNTAGGED_TARGETS` | 3 Relay.link contracts; calls to them are never tagged |

Relay fees on Celo can be paid in CELO, USDC, USD₮, USA₮ or EURm (Altana docs, "Celo: CELO"). **Fees count against the session's spend cap on the fee token**, so leave headroom.

### 2.3 `@selfxyz/agent-sdk` 0.3.1

- **Agent side:** `new SelfAgent({ privateKey | signer, network?, registryAddress?, rpcUrl? })` (`SelfAgent.d.ts:54`).
  - `agentKey = zeroPadValue(address, 32)`.
  - `signRequest(method, url, body?)` returns the `x-self-agent-*` headers (line 87).
  - `fetch(url, init)` signs automatically.
- **Service side:** `SelfAgentVerifier.create()` returns a builder (`SelfAgentVerifier.d.ts:295`):
  - Builder methods: `.network()`, `.sybilLimit(n)` (line 205), `.requireAge()`, `.requireOFAC()`, `.rateLimit()`, `.replayProtection()`, `.maxAge()`, then `.build()`.
  - `verify({ signature, timestamp, method, url, body, keytype?, agentKey? })` returns `VerificationResult { valid, agentAddress, agentKey, agentId, agentCount, nullifier, error?, proofExpiresAt?, ... }` (line 321).
- **Headers** (`constants.d.ts:30`): `x-self-agent-address`, `-signature`, `-timestamp`, `-keytype`, `-key`.
- **Registry ABI** (`REGISTRY_ABI`) includes `isVerifiedAgent(bytes32)`, `getAgentId`, `hasHumanProof`, `getHumanNullifier(uint256)`, `getAgentCountForHuman`, `sameHuman(a,b)`, `getAgentsForNullifier`, `isProofFresh` and `proofExpiresAt`.
- **Registration:** `requestRegistration(...)` (`registration-flow.d.ts:264`) starts the passport flow in the Self app. On mainnet, Self accepts real passports only.
- **Defaults:** `NETWORKS.mainnet.registryAddress = 0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`, `rpcUrl = https://forno.celo.org`, `DEFAULT_MAX_AGE_MS = 300000`, `REAUTH_BASE_URL = https://agent-api.self.xyz`.

### 2.4 x402 v2 (`@x402/*` 2.32.0)

**Seller (PocketLab charges developer agents):**
- `new HTTPFacilitatorClient({ url, createAuthHeaders })` from `@x402/core/server` (`x402Client-*.d.ts:130`). The Celo docs send `X-API-Key` only to the facilitator.
- `new x402ResourceServer(facilitator)`, then `server.register("eip155:42220", new ExactEvmScheme())`. `ExactEvmScheme` comes from `@x402/evm/exact/server` (line 8); a helper `registerExactEvmScheme(server, config?)` also exists.
- Next adapter (`@x402/next`, `dist/esm/index.d.ts`):
  - `withX402(handler, routes, server, paywallConfig?, paywall?, syncFacilitatorOnStart?)` (line 254) wraps one App Router route handler.
  - `paymentProxy(routes, server, ...)` (line 146) is for `proxy.ts`/middleware.
  - Also available: `paymentProxyFromConfig`, `withX402FromHTTPServer`, `setSettlementOverrides`, `NextAdapter`.
- **Always pass the asset explicitly.** `getDefaultAsset("eip155:42220")` returns USDC, not USD₮ (Celo x402 skill). Set `asset`, `amount` (atomic) and `extra: { name: "Tether USD", version: "1" }`.

**Buyer:** `wrapFetchWithPayment(fetch, x402Client)` (`@x402/fetch`, line 42), plus `registerExactEvmScheme(client, { signer })` from `@x402/evm/exact/client`. From the Altana wallet, use `client.fetchWithX402({ session, url })` instead, so the session cap is enforced.

**Builder code:** `declareBuilderCodeExtension(appCode, serviceCodes?)` (`@x402/extensions/builder-code`, line 196) declares an ERC-8021 **Schema 2** `a` code in the 402 response.

---

## 3. Verified Celo mainnet addresses (`src/lib/celo-config.ts`)

All entries have contract code on 42220. Token metadata was read on-chain.

| Name | Address | Decimals | On-chain symbol / name | Sources |
|---|---|---|---|---|
| ERC-8004 Identity Registry | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | — | — | SKILL.md, Celo 8004 docs, Altana `ERC8004_ADDRESSES` |
| ERC-8004 Reputation Registry | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` | — | — | Celo 8004 docs (mainnet table) |
| Self Agent Registry | `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944` | — | — | Celo Self docs, Self SDK `NETWORKS.mainnet`, Loops page |
| Textile LimitOrderReactor | `0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3` | — | — | Loops track page, Textile docs |
| Altana KeyStore | `0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c` | — | — | Altana SDK `CELO`, Altana docs |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | — | — | Altana SDK, x402 skill |
| USD₮ | `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` | 6 | `USD₮` / "Tether USD" | Loops, Textile, x402 skill, Altana |
| cNGN | `0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f` | **6** | `cNGN` / "cNGN" | Loops, Textile, x402 skill |
| IDRX | `0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22` | **2** | `IDRX` / "IDRX" | Loops, Textile |
| wARS | `0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D` | 18 | `wARS` / "Peso Argentino" | Loops, Textile, x402 skill |
| wBRL | `0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0` | 18 | `wBRL` / "Real Brasileño" | Loops, Textile, x402 skill |
| wMXN | `0x337E7456B420bD3481e7FA61fA9850343d610d34` | 18 | `wMXN` / "Peso Mexicano" | Loops, Textile, x402 skill |
| wCOP | `0x8a1D45e102e886510e891d2Ec656a708991e2D76` | 18 | `wCOP` / "Peso Colombiano" | Loops, Textile, x402 skill |

x402 EIP-712 domain and transfer rail, per the x402.celo.org skill:

| Token | Domain name / version | Rail |
|---|---|---|
| USD₮ | `Tether USD` / `1` | `eip3009` |
| wARS, wBRL, wMXN, wCOP | domain name = the token's `name()` / `1` | `permit2`; the route needs `extra.assetTransferMethod: "permit2"` |
| cNGN | `cNGN` / `1` | `permit2` |
| IDRX | not listed | **cannot be used for x402 on this facilitator** |

For cNGN, the route must **not** declare `eip2612GasSponsoring`, because cNGN has no `permit()`. A first-time cNGN payer must approve Permit2 themselves.

---

## 4. Single-agent-wallet architecture

Loops requires one agent wallet per entry. Altana's design makes it possible for one public address to fill every role:

```
AGENT_WALLET_ADDRESS  (= EOA of AGENT_PRIVATE_KEY = Altana smart-account address, EIP-7702)
│
├─ Altana smart agentic wallet       createClient({ chains:[CELO], appCode:"celo_66e4368ef8c6" })
│    ├─ admin key   = AGENT_PRIVATE_KEY    (owner only; local setup scripts; never on Vercel)
│    └─ session key = ALTANA_SESSION_PRIVATE_KEY (server; chain-enforced limits)
│         permissions.calls  = allowlist: USD₮, local tokens, Textile reactor, Permit2, ERC-8004 registry
│         permissions.spend  = USD₮ cap per day (fees included) [+ caps per local token]
│         expiry             = now + ALTANA_SESSION_TTL_HOURS
│         revoke             = client.revokeSession(...) → one tx, shown in the demo
│
├─ Keystore / Altana XP              grant is recorded in the KeyStore 0x83b3…d27c; XP is credited
│                                    to this same address ("the address registered on the Keystore")
│
├─ ERC-8004 identity                 auto-registered by Altana after the first admin action
│                                    (createdWith=altana), or registerAgentIdentity(); agentId → ERC8004_AGENT_ID
│
├─ ERC-8021 attribution              every execute() ends with "altana,celo_66e4368ef8c6"
│                                    (Schema 0, merged; verified identical to toDataSuffix)
│
├─ x402 seller PayTo                 PAYTO_ADDRESS = AGENT_WALLET_ADDRESS; register it on Loops
│                                    (x402 settlements carry no tag today)
│
├─ x402 buyer (usebuy.ai etc.)       client.fetchWithX402({ session, url }), capped by the session
│
└─ Self Agent ID (optional for us)   SelfAgent({ privateKey }) signs requests; agentKey = zeroPad(address)
                                     PocketLab mainly acts as a Self VERIFIER for tester agents
```

Rules this implies:
1. **One tagging path.** Every PocketLab-initiated tx goes through `altanaClient.execute(...)` with `appCode` set, or through `createAttributedWalletClient` in `src/lib/attribution.ts`. ESLint refuses `createWalletClient` anywhere else (and any send from browser code); see `eslint.config.mjs`. The tag guard in `celo-config.ts` throws on a blank or malformed tag.
2. **Payouts are ERC-20 `transfer` calls.** Altana only tags calls that carry data. **A session key sends a plain native-CELO transfer untagged** (`attribution.d.ts:44`). Never pay out in native CELO from the session.
3. **Textile swaps:** request the quote as a wallet-only taker (no API key), or with an API key and `includeAttribution: false`. Execute the returned `approve` and `swap` calls through `execute(...)`, which adds our tag. Never let Textile add `textile_api`, because indexers read only the last tag and one of the two would be lost.
4. **Smart-account hashes for Loops.** Altana sends through its relay and Porto's Orchestrator, so the outer tx `from` is the relay, not our wallet. Per SKILL.md, "Find it" cannot discover smart-account txs; **paste the hash** on the Loops Celo checklist. To verify, use `verifyTx({ client, hash })`. It reads Orchestrator intents and returns `sender` (our wallet) for Celo Orchestrator `0xAF140d…9751`. Confirmed on 2026-12-04: the session payouts `0x286c…f21d` and `0xdd38…0359` target that Orchestrator, and `verifyTx` returns `codes: ["altana","celo_66e4368ef8c6"]` with `sender` = the agent wallet. Some public RPCs (forno, dRPC) returned a `null` receipt for these txs on that date while Ankr and Blockscout returned them, and `verifyTx` returns `null` when the receipt is missing, so a `null` result is not proof that a tx is untagged.

---

## 5. Mandatory evidence per track

Sources: Loops track pages (requirements blocks, fetched from loops.house/agents-open-for-business), the SKILL.md submission fields, and the Loops FAQ.

### All entries
- [ ] Every counted tx is on **Celo mainnet** and carries `celo_66e4368ef8c6`. Check the **first** tx with `verifyTx` before sending more.
- [ ] `agent-wallet` field set to `AGENT_WALLET_ADDRESS`. `loops project get` shows `project.celo.agentWallet`.
- [ ] ERC-8004 identity registered **from the agent wallet**. Submit the ERC-8004 agent ID.
- [ ] Attribution tag field, payout wallet on Celo, named user, team contacts, X handles, and following @Celo and @CeloDevs.
- [ ] Public GitHub repo. Code written from 20 Nov.
- [ ] x402 sellers register the PayTo address.
- [ ] Optional but scored: buy.ai tx hashes, Self Agent ID.
- [ ] A project can win at most 2 tracks. A missed track requirement means that track is not scored.

### Stablecoin Corridors (Textile FX)
- [ ] ≥ 1 **tagged Textile FX conversion on mainnet** in a listed corridor, used in the product flow.
- [ ] Local-stablecoin payments reach **a recipient outside the team**.
- [ ] ERC-8004 identity.
- [ ] Not counted: arbitrage, self-trading, or acting as a Textile maker.

### Self Agent ID: Verified Agent Payments
- [ ] An agent registered with Self Agent ID on mainnet. Submit the agentId; judges call `GET https://agent-api.self.xyz/api/agent/info/42220/<agentId>`.
- [ ] ≥ 1 x402 payment through Celo's native facilitator. Submit the hash.
- [ ] The service checks the human proof (`SelfAgentVerifier` or a registry read) **before** it serves, pays or limits an agent. **Link the `file:line`.**
- [ ] The demo shows a verified agent paying or getting paid and an **unverified agent turned away**. With a per-person limit, **two agents from the same person share one limit** (our 1-first-attempt-reward-per-nullifier rule).
- [ ] ERC-8004 identity.
- [ ] A public X post with what we built, a demo clip and the repo link, tagging @selfxyz and @Celo.

### Altana Smart Agentic Wallets
- [ ] The agent acts from an Altana wallet on Celo mainnet.
- [ ] ≥ 1 session key with a spend cap, contract allowlist or expiry, **shown in the demo**. We plan all three.
- [ ] The demo shows a **revoke tx** and the agent being stopped.
- [ ] ERC-8004 identity.
- [ ] Put the Keystore-registered wallet address in the submission (XP goes there). Optional: product reviews in Altana's Telegram "SDK - Bug Report" channel, each with a tx hash.

### Agent Vault (not currently targeted)
- Requires an Agent Vault website sign-in or checkout, an x402 payment, a spend rule shown when hit, and the card or password never being seen. PocketLab's loop doesn't need it. Listed for completeness.

---

## 6. Quirks and caveats

1. **Self nullifier is zeroed when the sybil check is off.** `VerificationResult.nullifier` is `0n` when `maxAgentsPerHuman = 0` (`SelfAgentVerifier.d.ts:101`; source `SelfAgentVerifier.js:659-661` only reads the nullifier inside `if (this.maxAgentsPerHuman > 0)`). The Loops tip "use `.sybilLimit(0)` while testing" would therefore **break our per-human reward rule**. Use `sybilLimit(N ≥ 1)`; `.env.example` defaults to 5 so a person's second agent is still served but shares the nullifier. Or read `getHumanNullifier(agentId)` from the registry directly.
2. **Self default rejects a human's second agent.** The default `maxAgentsPerHuman = 1` rejects a human's 2nd agent outright, which would hide the "two agents share one limit" demo. Configure it explicitly.
3. **Verify the raw body.** `SelfAgentVerifier.verify` needs the exact raw request body (`await req.text()`), never re-serialised JSON. Its replay cache and rate limiter are **in-memory per process**, so on Vercel the replay protection is per instance.
4. **`@x402/next` requires Next 16.** Its peer is `next >= 16.4.1`. Next 15 would need a hand-written adapter.
5. **x402 settlements are untagged today.** The Celo facilitator does not write ERC-8021 Schema 2 yet (tracked in upstream PR x402-rs/x402-rs#99). Declaring `declareBuilderCodeExtension("celo_66e4368ef8c6")` now is harmless and starts counting when that ships. Until then, x402 credit comes from the **registered PayTo address**.
6. **x402 default asset is USDC.** `@x402/evm` defaults Celo to USDC. Always pass the USD₮ asset, `amount` and `extra` explicitly.
7. **x402 timeouts are ambiguous.** The facilitator timeout is 90 s by default. A `settle()` timeout is indeterminate (the payment may have settled), so reconcile by checking the chain before retrying.
8. **IDRX has 2 decimals** and is not an x402 asset. cNGN has 6 decimals and uses the Permit2 rail with no `permit()`. wFIAT tokens have 18 decimals. Never assume 6.
9. **Altana fees come out of the cap.** Relay fees are paid from the session's cap on the fee token. A cap set to the exact payout amount will revert with relay `statusCode` 300.
10. **Altana session signer persistence.** If `sessionSigner` is omitted, the key exists only in memory and is lost on exit. Always generate it ourselves and pass `signerFromPrivateKey(ALTANA_SESSION_PRIVATE_KEY)`.
11. **Altana ERC-8004 auto-registration is on by default.** It is an extra tx after the first admin action; its outcome is on `agentIdentities` / `agentIdentity`. Check it before calling `registerAgentIdentity` to avoid a second agent.
12. **Textile attribution.** `includeAttribution: true` adds `textile_api` plus our account code. Indexers read only the **last** tag, so don't append a second suffix. Our plan: keep it off and let Altana's `execute` add `altana,celo_66e4368ef8c6`. Amounts are atomic-unit strings and rates are RAY (1e27) strings.
13. **Vercel storage.** Without `POCKETLAB_STATE_BLOB_TOKEN`, `src/lib/store.ts` writes to `/tmp` on Vercel (ephemeral, per instance). With it, state lives in a private Blob store (§10).
14. **`tsc --noEmit` on a fresh clone** fails on `LayoutProps` until Next generates `.next/types`. The `typecheck` script runs `next typegen && tsc --noEmit`.
15. **The Self SDK brings ethers v6.** `SelfAgentVerifier` and the rest of the service side stay in server-only modules (`import "server-only"`). The one browser use is intentional: `src/lib/client/self-tester.ts` signs with the tester's own agent key using ethers `Wallet` and the SDK's signing functions, so that key never leaves the tester's browser.

---

## 7. Pre-mainnet checklist (closed)
All items were done before the 2026-12-03 production round trip (see the README receipts):
- [x] Agent wallet funded with CELO and USD₮ for relay fees.
- [x] Grant sent. Altana does not tag `grantSession` (see `docs/altana-review.md`); session `execute` txs carry `altana,celo_66e4368ef8c6` with `sender` = our wallet.
- [x] The relay's Celo Orchestrator matches `ORCHESTRATOR_ADDRESSES.celo` (§4.4).
- [x] x402.celo.org API key in use (`/api/system/status` reports `x402.configured: true`). Registering the PayTo on Loops is done on the Loops submission page, not in this repo.

---

## 8. Sources
- `.kiro/skills/loops-agents-open-for-business/SKILL.md` (v0.6.0)
- Loops House event page: https://www.loops.house/agents-open-for-business (track requirements, token table, FAQ)
- Celo x402 facilitator skill: https://x402.celo.org/skill.md
- Celo docs: https://docs.celo.org/build/agents/x402, `/attribution-tags`, `/self-agent-id`, `/8004`
- Altana docs: https://docs.altana.network/llms-full.txt
- Textile FX docs: https://fx-docs.textilecredit.com/ (`llms-full.txt`)
- On-chain reads: https://forno.celo.org (chainId 42220)

---

## 9. Task 3 rails (live on Celo mainnet)

Checked 2026-11-30. No mainnet transaction was sent while building or testing.

### Endpoints

| Route | What it does | Refusals |
|---|---|---|
| `POST /api/verify-tag` | `verifyTx` + raw suffix fallback on a mainnet hash; returns codes, `verdict`, `combinedAltana`, `sender`, Celoscan link | 400 bad hash · 404 `TX_NOT_FOUND` · 502 `RPC_ERROR` |
| `GET /api/agent-card.json` | ERC-8004 `registration-v1` file + `x402` block (endpoints, accepts, PayTo, ids when set) | — |
| `POST /api/self/test-gate` · `GET` | `verifyTesterAgentForJob` on job `gate-demo` (or `{"jobId"}`); GET = live log | 403 `UNVERIFIED_AGENT` · 429 `SYBIL_SHARED_HUMAN_LIMIT_EXCEEDED` |
| `POST /api/x402/orders` | new case or `{retestOfCaseId}`; stored only after settlement, with the real tx hash | 400/404/409 before payment · 402 · 503 `CONFIG_REQUIRED` |
| `POST /api/x402/results/[orderId]/unlock` | pays to reveal clip URL + timestamped report; free once unlocked | 404/409 before payment · 402 · 503 |
| `POST /api/submissions` | Self-gated clip + verdict (multipart, or JSON with a Blob `clipUrl`) | 403/429 gate · 413 · 415 magic bytes |
| `POST /api/uploads/token` | Vercel Blob client-upload token; `onBeforeGenerateToken` runs the Self gate | 403/429 gate · 503 without `BLOB_READ_WRITE_TOKEN` |
| `GET /api/uploads/[id]` | local clip stream with HTTP Range (206/416) | 404 |

### Decisions and quirks

1. **x402: `@x402/core` directly, not `withX402`.** `withX402` (next 2.32.0, `index.js:342`) runs the handler *before* `processSettlement`, so the handler never sees the tx hash. `src/lib/x402-celo.ts` calls `processHTTPRequest` → `processSettlement` itself and persists the case with the settled hash before answering. A settle timeout is answered as indeterminate (504), never as success.
2. **Accepted assets** (`X402_ASSETS`): USD₮ `0x4806…3D5e` (Tether USD / 1), USDC `0xcebA…118C` (**USDC / 2**), USA₮ `0xD2ab…F771` (Tether America USD / 1). All 6 decimals, EIP-3009. Each was matched against `GET https://api.x402.celo.org/supported`, on-chain `symbol/name/decimals`, and on-chain `DOMAIN_SEPARATOR()` (`npm run check:x402`). IDRX is not listed by the facilitator and is never offered.
3. **Self gate** (`src/lib/self-gate.ts:130`): SDK `verify()` (signature recovery, replay, `isVerifiedAgent`, `isProofFresh`, provider, sybil limit) plus our own `hasHumanProof && isProofFresh` read, then the shared per-human first-attempt claim inside one store update. A signer that does not match `x-self-agent-address` is refused as tampered. `SELF_MAX_AGENTS_PER_HUMAN` below 2 is refused (0 zeroes the nullifier; 1 blocks the second agent).
4. **Superseded (PR #13).** The first version could not sign Self requests in the browser. `/tester` now creates the tester's agent key in the browser and signs submissions there (§6.15, README "Browser tester flow"). `npm run tester:submit` remains the CLI path, and lanes A/B of the gate demo still come from `npm run self:demo`.
5. **Vercel caps request bodies at 4.5 MB** (20 MiB opt-in beta). Clips up to 25 MB go through Blob client uploads; `tester:submit` switches automatically above 4 MB.
6. **Clip privacy:** `/api/cases` never shows `clipUrl` or the failure label of a funded case. Only the order's buyer can pay the unlock (checked on the verified x402 payer before settlement), and the report goes to that buyer only; re-reads are free with a signed `PocketLab unlock` message. Dev-only unfunded cases are exempt.
7. **ERC-8004 ABIs** come from the Sourcify-verified implementations behind the proxies (Identity `0x7274…9c02`, Reputation `0x16e0…dA34`); `giveFeedback(uint256,int128,uint8,string,string,string,string,bytes32)`.
8. **forno caps `eth_getLogs` at 5,000 blocks**, so `check:8004` discovers ids via the Celo Blockscout logs API and confirms each with `ownerOf`.

### Scripts (all `tsx --conditions=react-server`, read `.env.local`)

| Command | Network effect |
|---|---|
| `npm test` | none (Node test runner; on-chain reads are injected test doubles) |
| `npm run check:8004` | read-only |
| `npm run check:x402` | read-only |
| `npm run reputation -- --agent-id N --value V` | dry run; `--send` sends one tagged mainnet tx |
| `npm run x402:buy -- …` | dry run; `--pay` pays from `BUYER_PRIVATE_KEY` |
| `npm run self:demo` | none (signed HTTP requests only) |
| `npm run tester:submit -- …` | uploads a clip (no tx) |

---

## 10. Task 4 rails (Altana session key, Textile FX corridors, durable state)

Checked 2026-11-30 against `@altananetwork/sdk` 1.2.0 `.d.ts`/`errors.js`, Porto `viem/Key.js`, `https://api.textilecredit.com/v2/openapi.json`, the Textile llms-full docs and `@vercel/blob` 2.9.0. No mainnet transaction was sent; tests inject every RPC, relay, Textile and Blob call.

### Endpoints

| Route | Auth | What it does |
|---|---|---|
| `POST /api/altana/overcap` (aliases `over-cap`, `blocked-payment`) | public | Relay simulation (`quoteExecute`) of a USD₮ self-transfer the session must not make: cap + 1 USD₮ while armed, 1 USD₮ once revoked/expired. Stores and returns the refusal (`OVER_CAP_REVERT` / `SESSION_REVOKED` / `SESSION_EXPIRED`), labelled "relay simulation refused · no tx sent". One fresh simulation per minute; the stored proof is served in between. |
| `POST /api/altana/revoke` | bearer | `{revokeTxHash}`: receipt success, credited to the agent wallet, tagged `altana,<tag>`, and `accountHasKey` false, then saved. `{execute:true}`: local dev only (never Vercel/production). |
| `POST /api/altana/payout` | bearer | Scoped ERC-20 payout (`executeScopedTokenPayout`). |
| `POST /api/textile/quote` | public | Keyless `POST /v2/rfq/preview`, `includeAttribution:false`. Rate from the quoted amounts, expected output, corridor metadata, Ripio link (LatAm, when an address is given). 15 s cache. 502/503 on outages; never invented. |
| `POST /api/textile/settle` | bearer + `TEXTILE_API_KEY` | Firm quote → Altana `[approve(spender,0)?, approve(spender,takerPays), swap]` → Altana `transfer` to the tester. 503 `CONFIG_REQUIRED` without the key. |
| `POST /api/admin/sync` | bearer | Owner scripts push receipts, the session and proofs. Every hash is re-checked on Celo (success, credited sender, tag, matching `Transfer` logs; session key presence via `accountHasKey`). Attribution fields come from the chain, not the caller. |

### Findings

1. **RFQ v2 does not use Permit2.** Approve `takerPays` of USD₮ to `quote.spender` (LimitOrderReactor, or **VaultOrderExecutor `0x01b0…42e2`** for vault fills), then send `transactions.swap` as returned. Permit2 stays on the allowlist, scoped to `approve(address,address,uint160,uint48)` only.
2. **Session policy** (`src/lib/altana-policy.ts`): `transfer` on USD₮ and every local token, `approve` on USD₮ only, Permit2 `approve`, the two Textile spenders by target. Porto turns `signature` strings into selectors (`AbiFunction.getSelector`). A token without a spend cap is refused outright (`NoSpendPermissions`), so all six local tokens get a cap (live preview × 1.25; documented fallback bounds on `no_quote`).
3. **Refusals never reach the chain.** The relay simulates and refuses: `spend_limit_exceeded` (`ExceededSpendLimit` `0x9054c912`, `NoSpendPermissions` `0x5ee7e5b1`), `call_not_permitted` (`KeyDoesNotExist()` after a revoke, else an allowlist miss), `session_expired` (the SDK checks expiry before calling the relay). So the evidence is the refusal, never a tx hash.
4. **Two executes per corridor payout.** Altana tags only the last call with data, so the swap and the payout each get their own tagged tx.
5. **Keyless firm quotes.** `takerProof` is signed by the taker. For our EIP-7702 wallet that is the admin key (EOA address = wallet), so keyless settlement runs only from `scripts/textile-payout.ts`, locally. Sent only after `401 proof_of_control_required`. EIP-712 by default, `--eip191` for the documented text form. **Unverified:** that Textile accepts an EOA signature for a 7702-delegated address (docs: ecrecover for EOAs, 1271 for smart accounts).
6. **KeyStore registration fee.** A dry-run grant from an unfunded wallet was quoted as "needs about 18.84 CELO" (registration value ≈ 9.42 CELO) on the first admin action. Fund the wallet with CELO before `altana:setup -- --send`.
7. **Durable state.** `BlobAdapter` → `state/pocketlab.json` in a **private** store (`POCKETLAB_STATE_BLOB_TOKEN`, refused if equal to the public clip token). `get(..., {access:"private", useCache:false})`, `put(..., {ifMatch: etag})` (create-only when absent). `Store.update` re-runs the change on `BlobPreconditionFailedError` up to 3 times. `data/verified-mainnet.json` (committed, empty) is merged read-only into every read. Recordings go to a third, **private** clip store when `CLIP_BLOB_PRIVATE_TOKEN` is set (refused if equal to the state or public clip token): server `put(..., {access:"private"})`, and browser client uploads with a client token from `handleUpload({ token })` for that store plus `put(..., {access:"private"})` (`@vercel/blob` 2.9.0 `dist/client.d.ts` `ClientCommonCreateBlobOptions.access: BlobAccessType`). Playback is `GET /api/clips/[submissionId]` with a 10-minute HMAC link (`CLIP_URL_SECRET`); `get()` forwards a `range` header through `options.headers` but reports `statusCode: 200` for a 206 upstream, so the route reads `Content-Range` and slices the stream itself when upstream ignored the range.
8. **ESM.** `@altananetwork/sdk` exports only an `import` condition, so `package.json` now has `"type": "module"` (tsx scripts and tests load it as ESM).

### Scripts

| Command | Network effect |
|---|---|
| `npm run altana:setup` | dry run: live Textile previews + relay grant quote. `--send` grants (one tagged tx) and verifies the tag; `--sync` pushes to `POCKETLAB_URL`. |
| `npm run altana:overcap` | relay simulation only. `--send` calls `execute` (the relay still refuses; recipient is the wallet itself). |
| `npm run altana:revoke` | dry run: relay quote. `--send` revokes (one tagged tx), checks `accountHasKey` = false, runs the post-revoke payment check and prints the evidence block. |
| `npm run textile:payout -- --to wBRL --amount 2.50 --recipient 0x…` | dry run: keyless preview. `--send` settles (two tagged txs). |

`npm run self:demo` needs no sync: it calls the deployment, which writes its gate log to the private store itself.

---

## 11. Self Agent IDs and test-wallet consolidation (2026-12-03)

The entry's single agent wallet stays **`0xC5635c2803c775eC65D61c6d86B2efF8B2b898bA`** (ERC-8004 #10203).

**Self Agent IDs (wallet-free, same passport, Celo mainnet):**

| agentId | Agent address | Use |
|---|---|---|
| **252** | `0xA52e666d71AE89a6656EE8b04b8Ee032D0a7ea4e` | PocketLab's own Self Agent ID (`SELF_AGENT_ID=252`). Check: `GET https://agent-api.self.xyz/api/agent/info/42220/252` |
| **254** | `0xEB2Dd12d83aee94B7D4F58C7CF1299f55eb820ae` | Second agent of the same human, for the shared-limit demo |

Registry reads: `sameHuman(252, 254) = true`, equal nullifiers, `getAgentCountForHuman = 2`. Proofs are fresh until 2027-12-03. Keys are held outside the repo.

**Retired test wallet `0xA52e…ea4e`.** A parallel session set it up as a second Altana wallet (ERC-8004 #10232, not used by the entry). It was used to reproduce the Altana findings in `docs/altana-review.md`, then consolidated:
- funds moved to the agent wallet (12.91 CELO + 0.07 USD₮, tagged `altana,celo_66e4368ef8c6`): [`0x13cbbfc4…b5f9`](https://celoscan.io/tx/0x13cbbfc479b934dab579d03143601a773c848916b65992f46b3698a65883b5f9)
- its session key revoked: [`0x0ef349a8…b6d6`](https://celoscan.io/tx/0x0ef349a877349b2c0ddb469c3fa454570e39478f54715cb70435d5131c21b6d6). On-chain `accountHasKey` = false; only the admin key remains.

Its earlier x402 / payout / revoke-demo txs are credited to `0xA52e`, not to the entry's wallet. Do not list them as entry traction.

**Altana product review draft:** `docs/altana-review.md`. It covers two findings: `grantSession` and the automatic ERC-8004 registration ignore `appCode`; and `quoteGrantSession` returns `complete: true` while the relay still answers `eoa not delegated`. It is not posted yet.
