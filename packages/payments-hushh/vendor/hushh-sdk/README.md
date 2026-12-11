# @nikku876/hushh-sdk

Private NIGHT payments on [Midnight](https://midnight.network): pay a `.night` name, an X handle or an email,
or send a claim link to someone with no account yet.

> **Status: 0.x preview.** The API can change between minor versions until 1.0. The SDK major version
> follows the Hushh contract version, so a vault redeploy means a new major.

## Install

```bash
npm install @nikku876/hushh-sdk @midnight-ntwrk/compact-runtime@0.21.0 @midnight-ntwrk/compact-js @midnightntwrk/midnight-js-contracts
```

The Midnight packages are **peer dependencies**, so your app keeps exactly one copy of the Midnight runtime.
`@midnight-ntwrk/compact-runtime` must be `0.21.0`, because the compiled Hushh contracts check that version.

## Quickstart

### Read without a wallet

```ts
import { Hushh } from '@nikku876/hushh-sdk';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';

const hushh = Hushh.reader({
  network: 'preprod',
  publicDataProvider: indexerPublicDataProvider({ queryURL, subscriptionURL }),
});

const alice = await hushh.resolve('@alice'); // or 'alice.night' or 'ada@example.com'
// -> { name, tipPk, boxPk, social, emailHash, owner, index } | null
```

### Pay, scan and claim with a wallet

```ts
import { Hushh, deriveKeys } from '@nikku876/hushh-sdk';

const hushh = await Hushh.connect({
  network: 'preprod',
  // midnight-js providers for each contract (wallet, proof, zkConfig, privateState, publicData).
  providers: (contract) => myWallet.providers(contract),
  // Where each contract's ZK assets are served (see "ZK assets").
  zkAssets: { hushh_vault: '/zk/hushh_vault', night_registry: '/zk/night_registry' },
});

// Pay a passport. Only the recipient can claim it.
const { txId, commitment } = await hushh.pay({ to: '@alice', amount: 5_000_000n }); // 5 NIGHT

// Pay anyone with a link. Whoever holds `link` can claim it, so send it privately.
const { link } = await hushh.payLink({ amount: 1_000_000n });
const url = `https://your.app/claim#${link}`;

// Recipient side.
const keys = deriveKeys(masterSecret); // 32-byte secret, e.g. a passkey PRF output
const { tips, cursor } = await hushh.scan(keys);
await hushh.claim(tips[0], keys.tipKey, walletUnshieldedAddressBytes);

// Later, scan only what arrived after the saved cursor.
const fresh = await hushh.scan(keys, { fromIndex: cursor });

// Claim a link.
await hushh.claimLink(link, walletUnshieldedAddressBytes);
```

Amounts are `bigint` base units. NIGHT has 6 decimals, so `1_000_000n` is 1 NIGHT.

## Networks

Contract addresses ship inside the SDK, so you never paste them:

```ts
import { NETWORKS, getNetwork } from '@nikku876/hushh-sdk';
getNetwork('preprod'); // { networkId, vault, registry, attesterPk }
```

Available today: `preprod` and `undeployed` (local devnet, alias `local`). For your own deployment, pass a
custom `{ networkId, vault, registry }` object as `network`.

## ZK assets

Proving keys are large (up to about 4 MB per circuit), so the SDK does not bundle them. Serve the compiled
`keys/`, `zkir/` and `compiler/` directories of `hushh_vault` and `night_registry`, then pass:

- in the browser, the URL path to those directories, with midnight-js `FetchZkConfigProvider` in your
  providers.
- in Node, the directory path, with `NodeZkConfigProvider`.

## Lower-level API

`Hushh` is a thin layer over building blocks that are also exported:

| Area | Exports |
|---|---|
| Keys | `deriveKeys`, `linkKeys`, `newLinkSecret` |
| Notes | `newTip`, `sealTip`, `openTip`, `scanInbox`, `inboxCursor`, `pendingTotal`, `commitmentHex` |
| Names | `normalizeName`, `socialId`, `normalizeEmail`, `emailHash`, `resolveRecipient` |
| Links | `encodeLinkSecret`, `decodeLinkSecret` |
| Clients | `VaultClient`, `RegistryClient` (register, link X / email, deploy) |
| Contracts | `compiledVault`, `compiledRegistry`, `VaultContract`, `RegistryContract`, witnesses |
| Attester (server) | `@nikku876/hushh-sdk/attestation`: `signAttestation`, `signEmailAttestation`, `attesterPublicKey` |

## Privacy, stated plainly

**Private**
- Passport secrets never leave the device. The chain stores only hashes of your keys.
- A payment never names the recipient. Their name, X handle and keys are not in the tip.
- A tip sent to a passport is bound to the recipient's key, so the sender cannot claim it back.

**Not private**
- Tips are unshielded NIGHT. The sender's wallet, the amount and the receiving wallet are public.
- A claim reveals which deposit it spent, so the paying wallet can be linked to the claiming wallet.
- Names, payment keys and linked X handles are public by design, so people can pay you.
- Claim links are bearer secrets.

## Developing this package

This package lives in the Hushh monorepo at `packages/sdk`.

```bash
npm install            # at the repo root (npm workspace)
npm run sync           # copy compiled contracts + deployments from ../../midnight
npm test               # simulator + API tests
npm run typecheck
npm run build          # tsup -> dist/ (ESM + .d.ts)
```

`midnight/`'s `npm run compile` runs `sync` automatically. After a deploy, run `npm run sync` to pick up
the new addresses.
