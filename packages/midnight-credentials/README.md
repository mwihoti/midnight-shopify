# @veilcommerce/midnight-credentials

Buyer-side Midnight privacy credential panel (M5). A browser island that claims a purchase-entitlement
credential, proves ownership of it on the test network, and shows the platform's verification result.

> **TESTNET · no monetary value.** The island refuses any network id that mentions `mainnet` and any DApp
> Connector wallet on a different network than the credential.

## What it does

`mountCredentialPanel(el, options)` (from `@veilcommerce/midnight-credentials/island`) renders a plain-DOM
panel for one order entitlement:

1. Reads the credential descriptor (scope, network, contract address, claim status).
2. Creates a holder secret and salt on this device if none exist for the entitlement.
3. Claims: computes the commitment locally and posts it with the holder public key and a holder signature.
4. Proves ownership: requests a challenge, connects a DApp Connector wallet, and submits
   `proveEntitlement` as a real transaction. The wallet's proving provider is used by default; a local proof
   server can be chosen instead.
5. Polls the challenge until the platform's indexer check reports it `verified` or `expired`.

Every surface carries the testnet label and the privacy statement. `onStateChange` receives only
`{ kind, message?, txId? }`, never secret material.

## API routes the island calls

All under `${apiBaseUrl}/v1/public/stores/:storeSlug/orders/:orderId/entitlements/:entitlementId`:

| Method | Path                         | Used for                                                          |
| ------ | ---------------------------- | ----------------------------------------------------------------- |
| GET    | `/credential`                | descriptor: scope, network, contract address, claim status        |
| POST   | `/credential-claim`          | `{ commitment, holderPublicKey, signature }` (200, 400, 404, 409) |
| POST   | `/credential-challenges`     | challenge for the proof: challenge, epoch, deadline, scope        |
| GET    | `/credential-challenges/:id` | verification status: `issued`, `verified` or `expired`            |

Requests send no cookies (`credentials: 'omit'`). Error responses are mapped to fixed buyer messages; the
response body is never shown.

## Holder secrets: a deliberate MVP trade-off

The holder secret and salt that open the credential are generated with `crypto.getRandomValues` and stored in
this browser's `localStorage` under `veilcommerce:credential:v1:<entitlementId>`. They are never sent to the
platform.

**Consequence the buyer is shown in the panel:** clearing this browser's storage, or switching devices, loses
the ability to prove the credential. The credential then has to be reissued. A passphrase-wrapped or
wallet-held secret would remove this limitation and is a follow-up, not part of this milestone.

## Assets and builds

- `zkAssetsBase` is the parent directory of the published purchase-entitlement artifacts. The island reads
  `<zkAssetsBase>/purchase-entitlement/{keys,zkir,compiler}` over HTTP.
- `pnpm --filter @veilcommerce/midnight-credentials run build:island` writes `dist/island/credential-panel.js`
  with its chunks and WASM assets. Midnight code never enters the Next.js bundle; the host imports the bundle
  at runtime.
- Midnight.js and the ledger packages are pinned to the 6.x tuple used by
  `contracts/purchase-entitlement` (`midnight-js-* 6.0.0`, `compact-runtime 0.22.0`, `ledger-v9 1.0.2`,
  `dapp-connector-api 4.1.0`).

## Tests

- `pnpm --filter @veilcommerce/midnight-credentials run test`: state machine, holder store, API client, network
  guard, and a jsdom test of the mounted panel with a stubbed fetch and no wallet. None of them needs a devnet.
- The on-chain proof path is exercised by the contract's devnet harness
  (`contracts/purchase-entitlement/e2e`). A real DApp Connector submission needs a wallet extension and is
  not covered by automated tests here.
