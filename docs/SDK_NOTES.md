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
| `ethers` | 6.17.0 | Only for the Self integration | Keep server-only. |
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
│         permissions.spend  = USD₮ cap per day + a cap per local token + a CELO cap for relay fees
│         expiry             = one fixed date covering judging (see §8; each new key costs a Keystore fee)
│         revoke             = client.revokeSession(...) → one tx, shown in the demo
│
├─ Keystore / Altana XP              grant is recorded in the KeyStore 0x83b3…d27c; XP is credited
│                                    to this same address ("the address registered on the Keystore")
│
├─ ERC-8004 identity                 auto-registered by Altana after the first admin action
│                                    (createdWith=altana), or registerAgentIdentity(); agentId → ERC8004_AGENT_ID
│
├─ ERC-8021 attribution              every execute() ends with "altana,celo_66e4368ef8c6"
│                                    (Schema 0, merged; verified on mainnet, §8). grantSession, revokeSession
│                                    and the automatic ERC-8004 registration are NOT tagged (§6.16)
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
1. **One tagging path.** Every PocketLab-initiated tx goes through `altanaClient.execute(...)` with `appCode` set. If we ever send from a raw viem client, it must be `createWalletClient(...).extend(withAttribution(CELO_ATTRIBUTION_TAG))`. The tag guard in `celo-config.ts` throws on a blank or malformed tag.
2. **Payouts are ERC-20 `transfer` calls.** Altana only tags calls that carry data. **A session key sends a plain native-CELO transfer untagged** (`attribution.d.ts:44`). Never pay out in native CELO from the session.
3. **Textile swaps:** request the quote as a wallet-only taker (no API key), or with an API key and `includeAttribution: false`. Execute the returned `approve` and `swap` calls through `execute(...)`, which adds our tag. Never let Textile add `textile_api`, because indexers read only the last tag and one of the two would be lost.
4. **Smart-account hashes for Loops.** Altana sends through its relay and Porto's Orchestrator, so the outer tx `from` is the relay, not our wallet. Per SKILL.md, "Find it" cannot discover smart-account txs; **paste the hash** on the Loops Celo checklist. To verify, use `verifyTx({ client, hash })`. It reads Orchestrator intents and returns `sender` (our wallet) for Celo Orchestrator `0xAF140d…9751`. **Confirmed:** the relay's `wallet_getCapabilities` lists that Orchestrator (0.5.5), and `verifyTx` credited our first session `execute` to `0xA52e…ea4e` (§8).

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
- [x] ≥ 1 x402 payment through Celo's native facilitator. Submit the hash: `0x1e350083cc2cbea4ca6358b23e95b52876b32a8834a7a7ba957cd65ddced1c66` (§8).
- [x] The service checks the human proof (`SelfAgentVerifier` or a registry read) **before** it serves, pays or limits an agent. **Link the `file:line`:**
  - `src/lib/self-gate.ts:97`: `SelfAgentVerifier.verify` on the raw body (mainnet registry, fresh proof, Self provider, replay protection)
  - `src/lib/self-gate.ts:124`: fail closed if no human nullifier is returned
  - `src/lib/self-gate.ts:231-235`: per-human limit, one active first attempt per nullifier per case, across all of that human's agents
  - `src/app/api/cases/[caseId]/claim/route.ts`: the endpoint that calls it
  - Tested 2026-12-03 against `next start` with agent #252: unsigned → 401, unregistered agent → 401, tampered body → 401, verified → 201, same human again → 409, exact replay → 401. 
- [x] **Two agents from the same person share one limit.** Agents #252 (`0xA52e…ea4e`) and #254 (`0xEB2D…20ae`) were registered with the same passport. The registry confirms it: `sameHuman(252, 254) = true`, same nullifier, `getAgentCountForHuman = 2`. Tested 2026-12-03:
  - #252 claims case A → 201; #254 claims case A → **409** "Another agent of the same verified human already claimed this case"
  - #254 claims case B → 201; #252 claims case B → **409**
- [ ] The demo shows a verified agent paying or getting paid and an **unverified agent turned away**. With a per-person limit, **two agents from the same person share one limit** (our 1-first-attempt-reward-per-nullifier rule).
- [ ] ERC-8004 identity.
- [ ] A public X post with what we built, a demo clip and the repo link, tagging @selfxyz and @Celo.

### Altana Smart Agentic Wallets
- [ ] The agent acts from an Altana wallet on Celo mainnet.
- [x] ≥ 1 session key with a spend cap, contract allowlist or expiry. Main session: 8 caps, 10 allowed contracts, expiry 14 Dec (§8). Show it in the demo video.
- [x] **Revoke tx and the agent stopped** (`scripts/altana-revoke-demo.mts`, run 2026-12-03 on a throwaway session; main session untouched):
  1. grant demo session (USD₮ only, 0.02 USD₮/day, 24 h, `register: false`): [`0x08854f9c…bd74`](https://celoscan.io/tx/0x08854f9c469a9f2d78c6e54741b3a356939851bae5f5402e94eefdabf368bd74)
  2. use: 0.001 USD₮, tagged `altana,celo_66e4368ef8c6`: [`0xd0d11b59…6c54`](https://celoscan.io/tx/0xd0d11b59ff40ef95964a8f458934322a8dac6f8711a3c84f73e74c1487616c54)
  3. 0.05 USD₮ over the 0.02 cap → refused before sending (`spend_limit_exceeded`)
  4. call to cNGN (not allowlisted) → refused before sending (`call_not_permitted`)
  5. **revoke** (one tx): [`0x2bc22c85…6f06`](https://celoscan.io/tx/0x2bc22c857c09182bea027b9045428f827bf155e5839fccb222d5bcf4d3696f06)
  6. same 0.001 USD₮ with the revoked key → refused ("Key hash … is unknown"). On-chain `accountHasKey`: demo key **false**, main key **true**.
  Cost ≈ 0.57 CELO.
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
13. **Vercel storage.** `src/lib/store.ts` writes to `/tmp` on Vercel. That storage is ephemeral and per instance: fine for demos, not durable. For real persistence, add a KV or Postgres adapter behind the same `StoreAdapter` interface.
14. **`tsc --noEmit` on a fresh clone** fails on `LayoutProps` until Next generates `.next/types`. The `typecheck` script runs `next typegen && tsc --noEmit`.
15. **The Self SDK brings ethers v6.** Keep its imports in server-only modules (`import "server-only"`) so ethers never reaches the client bundle.
16. **Altana only tags `execute()`.** In 1.2.0, `tagCalls` is called only from `execute.js:195`. `grantSession` and the automatic ERC-8004 registration ignore `appCode`, so both setup txs in §8 carry no tag (not even `altana`). Reported in `docs/altana-review.md`. Assume `revokeSession` is untagged too until checked.
17. **Keystore registration fee.** On Celo it is oracle-priced in USD and paid in CELO: ~9.7 CELO (~$0.55) per key, charged twice on a wallet's first grant (admin + session key). Every new registered session key pays it again, so one long-lived session is the budget plan. `register: false` skips the session-key fee but not the first admin one.
18. **Relay must know the wallet first.** Before `createWallet({ signer })`, the relay answered `eoa not delegated`, yet `quoteGrantSession` still reported `complete: true`. `scripts/altana-setup.mts` now provisions first (off-chain, free).
19. **Every ERC-20 the session sends needs a spend limit**, or the account reverts with `NoSpendPermissions`. Relay fees also need a native (CELO) limit: a plain session transfer costs ~0.11 CELO.
20. **Textile minimum.** Every Celo USD₮ corridor has a 1 USD₮ minimum sell (`GET /v2/rfq/levels`, read 2026-12-03).

---

## 7. Open items
- [x] Fund the agent wallet (33.39 CELO + 0.10 USD₮ received).
- [x] First tagged tx verified with `verifyTx` / `verifyIntents` (§8).
- [x] Altana relay's Celo Orchestrator = `ORCHESTRATOR_ADDRESSES.celo` (`0xAF140d…9751`).
- [ ] Paste the first tagged hash on the Loops Celo checklist (marks that check only; it does not submit the project).
- [ ] Get an x402.celo.org API key and register the PayTo on Loops.
- [ ] Back up `.secrets/self/session.json` and `.secrets/altana/session.key` (they exist only in the sandbox).
- [ ] Quote `revokeSession` before the demo; plan the on-camera revoke on a cheap `register: false` demo session.
- [ ] Stablecoin Corridors track needs ≥ 1 USD₮ for one Textile swap (optional; wallet holds 0.10).

---

## 8. Mainnet setup log (for the demo video and submission)

All on Celo mainnet (42220). Agent wallet: `0xA52e666d71AE89a6656EE8b04b8Ee032D0a7ea4e`.

| Item | Value | Tagged? |
|---|---|---|
| Self Agent ID | **252** (wallet-free; passport proof valid to 2027-12-03). Check: `GET https://agent-api.self.xyz/api/agent/info/42220/252` | n/a |
| Self Agent ID (second agent, same human) | **254**, `0xEB2Dd12d83aee94B7D4F58C7CF1299f55eb820ae`, key in `/projects/sandbox/.secrets/self2/`. Used for the shared-limit demo | n/a |
| Altana session grant + Keystore registration | [`0x0febe313…f24c`](https://celoscan.io/tx/0x0febe313d84951d2527fbcd8f2b1a17c1c398db75de3eac51733f0cfbd28f24c), block 84411828 | no (§6.16) |
| ERC-8004 identity (PocketLab) | **agentId 10232**, owner = agent wallet, [`0xbe7bda10…86c3`](https://celoscan.io/tx/0xbe7bda10e1045f3637012cc8be26bab8b619aaa93a5fd60d0a06f7f17ce786c3) | no (§6.16) |
| **First tagged tx** (session key, 0.01 USD₮ to self) | [`0x19932063…88b2`](https://celoscan.io/tx/0x19932063b6148bcb822712fa4c59637971f6a096cbc3cc898f557844a74f88b2): `altana,celo_66e4368ef8c6`, sender = agent wallet | **yes** |
| Fund demo dev agent `0x234d…5c4a` (0.03 USD₮, session key) | [`0x7e01011c…f0d9`](https://celoscan.io/tx/0x7e01011c037c2d84561054f12ae50782df5c4a1e6bc6db0f757b2bb8cda2f0d9) | **yes** |
| **First x402 payment** via `api.x402.celo.org` (dev agent orders a QA case, 0.01 USD₮ → PayTo `0xA52e…ea4e`) | [`0x1e350083…1c66`](https://celoscan.io/tx/0x1e350083cc2cbea4ca6358b23e95b52876b32a8834a7a7ba957cd65ddced1c66), block 84414796. `POST /api/cases` → 201; receipt linked to the case by the settle hook | no (facilitator writes no tag yet; PayTo registration counts) |
| **First tester payout** (verified tester #254 submits a clip, auto-accepted, paid 0.01 USD₮ from the agent wallet via the Altana session) | [`0x0d4342ca…53a0`](https://celoscan.io/tx/0x0d4342cafce52b7ac020b73a30db0406bd9387017aca9a9c2d02bd8abd1153a0), block 84416344, `verifyTx`: `altana,celo_66e4368ef8c6`, sender = agent wallet | **yes** |

The demo dev agent is team-funded: its payments prove the flow, not independent traction.

Session key (public half in `/projects/sandbox/.secrets/altana/session.json`):
- expiry **2026-12-14 14:00 UTC**
- 10 allowed contracts: USD₮, cNGN, IDRX, wARS, wBRL, wMXN, wCOP, Textile reactor, Permit2, ERC-8004 registry
- 8 daily caps: 3 USD₮; ~$3 each of cNGN / IDRX / wARS / wBRL / wMXN / wCOP; 3 CELO for relay fees

Cost: grant + ERC-8004 19.14 CELO; tag test 0.11 CELO. Balance after: 14.14 CELO, 0.10 USD₮.

Reproduce: `npx tsx scripts/altana-setup.mts` (quote only), `--provision`, `--grant`; then `npx tsx scripts/altana-tag-test.mts`.

---

## 9. Sources
- `.kiro/skills/loops-agents-open-for-business/SKILL.md` (v0.6.0)
- Loops House event page: https://www.loops.house/agents-open-for-business (track requirements, token table, FAQ)
- Celo x402 facilitator skill: https://x402.celo.org/skill.md
- Celo docs: https://docs.celo.org/build/agents/x402, `/attribution-tags`, `/self-agent-id`, `/8004`
- Altana docs: https://docs.altana.network/llms-full.txt
- Textile FX docs: https://fx-docs.textilecredit.com/ (`llms-full.txt`)
- On-chain reads: https://forno.celo.org (chainId 42220)
