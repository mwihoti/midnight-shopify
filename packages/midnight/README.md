# @veilcommerce/midnight

Configuration layer for the Midnight stack. **M0 scope: pinned SDK tuple, network-id / endpoint
helpers that refuse mainnet, and Midnight.js provider types.** No wallet, proving, deployment or
issuance code lives here yet; that is M5 (`apps/privacy-issuer` for the issuer, a client-only
wallet UI for buyers).

## Pinned tuple (verified 2026-12-10, ledger-9 networks)

| Component                             | Version               | Package / image                                                   |
| ------------------------------------- | --------------------- | ----------------------------------------------------------------- |
| Compact toolchain (`compact compile`) | 0.37.0                | `compact update 0.37.0`                                           |
| Compact language                      | 0.29.0                | `pragma language_version 0.29;`                                   |
| Compact runtime                       | 0.22.0                | `@midnight-ntwrk/compact-runtime` (hyphenated scope)              |
| Midnight.js                           | 6.0.0                 | `@midnightntwrk/midnight-js-*` (**no hyphen**)                    |
| compact-js / platform-js              | 6.1.0 / 4.0.0         | pinned by `midnight-js-protocol`                                  |
| ledger / onchain-runtime / zkir       | 1.0.2 / 4.0.2 / 3.2.1 | `@midnightntwrk/ledger-v9`, `onchain-runtime-v4`, `zkir-v3`       |
| Proof server                          | 9.0.2                 | `midnightntwrk/proof-server:9.0.2`                                |
| Indexer / node (local devnet)         | 4.4.101 / 2.1.101     | `midnightntwrk/indexer-standalone`, `midnightntwrk/midnight-node` |
| Wallet SDK / DApp Connector (M5)      | 2.0.1 / 4.1.0         | not yet dependencies                                              |

`src/toolchain.ts` is the single source of truth for these numbers; `contracts/purchase-entitlement/scripts/compile.mjs`
refuses to compile with any other toolchain version.

Dependencies declared here: `@midnightntwrk/midnight-js-types` and `@midnightntwrk/midnight-js-protocol`
(provider/config types, ledger-9 re-exports) and `@midnight-ntwrk/compact-runtime` (the runtime the
generated bindings import). All exact versions.

## Where the generated bindings live

The Compact compiler output is **not** in this package. `pnpm contracts:compile` writes it to
`contracts/purchase-entitlement/src/managed/<contract>/` (gitignored, regenerated on every compile)
and `@veilcommerce/contracts-purchase-entitlement` re-exports it (`Contract`, `ledger`, `pureCircuits`,
`witnesses`, `CompiledPurchaseEntitlement`, `purchaseEntitlementZkConfigPath`). Proving keys need
`pnpm --filter @veilcommerce/contracts-purchase-entitlement run compile:zk`.

## API

- `networkIdFromEnv(env?)` / `parseNetworkId(raw)` - lowercase slug, default `undeployed`, **throws on anything containing "mainnet"**.
- `midnightConfigFromEnv(env?)` - the Midnight.js 6 `MidnightConfig` (`{ networkId, ttlSeconds }`); `setNetworkId()` no longer exists in Midnight.js >= 5.
- `endpointsFromEnv(env?)` - node / indexer / indexer-ws / proof-server URLs from `MIDNIGHT_*` env with presets for `undeployed` (local Compose) and `preview` (only token-free public network; `preprod` needs a Blockfrost project id).
- `MIDNIGHT_TOOLCHAIN`, `CONTRACT_BINDINGS`, `ALLOWED_MIDNIGHT_NETWORK_IDS`, re-exported types `MidnightProviders`, `MidnightConfig`, `NetworkId`.

See `docs/spikes/midnight-spike.md` for the M0 spike results and the M5 recommendation.
