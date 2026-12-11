# Hushh Protocol research (for the `hushh` payment adapter, ADR-0009)

Date: 2026-12-11. Research gathered for the user-directed "implement Hushh protocol" addition.
Companion evidence: `docs/spikes/hushh-spike.md` (localnet run with real proofs). Code:
`packages/payments-hushh/`.

Legend: **VERIFIED** = checked against the upstream repository at the vendored commit, npm, or
executed locally. **UNVERIFIED** = stated by upstream docs or the forum post only.

> TESTNET · NIGHT has no monetary value. Hushh is a prototype, unaudited; upstream says "do not use
> with real value". VeilCommerce uses it only on `undeployed` (localnet) and `preprod`.

## 1. What Hushh is

- **One-line:** "social payments on Midnight": pay NIGHT to a `.night` name, an `@X` handle or an
  email; the recipient finds the payment by trial-decrypting an on-chain inbox and claims it with a
  zero-knowledge proof. Tagline "send silently".
- **Who:** Nikku.Dev (MidSkills); GitHub organisation `Kali-Decoder`; X `@hushhprotocol`. Forum
  announcement: https://forum.midnight.network/t/1404 (UNVERIFIED beyond the post itself). Live app:
  https://hushh.accuracy.wtf (UNVERIFIED: not exercised here).
- **Deployed:** Midnight **preprod**, 2026-11-24 (VERIFIED from `midnight/deployments/preprod.json`
  in the repository, `deployedAt: 2026-11-24T15:02:38Z`). Not deployed on `preview`. Nothing on
  mainnet.
- **Passport:** a passkey (WebAuthn PRF) or passphrase derives a 32-byte master secret, from which
  `tipKey`, `nameSecret` and an X25519 box key pair are derived (`sha256` with the tags `tip`, `name`,
  `x25519`). The public halves (`tip_pk = owner_key(tipKey)`, `owner = name_owner_key(nameSecret)`,
  `enc_pk`) go into the `.night` record; the secret halves never leave the device.

## 2. Upstream repository and vendored commit

| Field           | Value                                                                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/Kali-Decoder/midnight-hushhprotocol                                                                                                                              |
| Commit vendored | `451c67cbc56bf0e0ab5d508eea3f2a74e94dccc9` ("update", 2026-12-06)                                                                                                                   |
| Parts used      | `packages/sdk/src/**` (about 1000 lines of TypeScript), `packages/sdk/test/simulator.ts`, `midnight/contracts/*.compact`                                                            |
| Parts not used  | `frontend/` (Next.js 15 app), `hushh-widgets/`, `midnight/src/node/*` (ported by hand into `e2e/`), compiled `managed/` modules (recompiled by us)                                  |
| Where it lives  | `packages/payments-hushh/vendor/hushh-sdk/` with `LICENSE`, `CHANGELOG.md`, `README.md` and our `NOTICE.md`                                                                         |
| Local changes   | two import paths (to our own compiled modules) and one `!` non-null assertion for `noUncheckedIndexedAccess`; no protocol or cryptographic change (VERIFIED, listed in `NOTICE.md`) |

The reference clone used for this research is treated as untrusted third-party data: files were read
and copied, nothing inside it was executed.

## 3. Licence situation and the vendoring decision (VERIFIED)

- `packages/sdk/LICENSE` and `hushh-widgets/LICENSE` in the repository are **MIT** ("Copyright (c)
  2026 Hushh Protocol contributors").
- The only published npm release, `@nikku876/hushh-sdk@0.1.0` (2026-12-02), carries
  `"license": "UNLICENSED"` in its manifest. The changelog entry 0.1.1 ("Unreleased") changes the
  licence to MIT with "No code changes from 0.1.0" but is not published. `@nikku876/hushh-kit` is not
  on npm.
- **Decision (ADR-0009):** do not depend on the npm artefact. Vendor the MIT source at the commit
  above, keep upstream `LICENSE` + `CHANGELOG` + `README` next to it, document provenance and every
  modification in `NOTICE.md`, and **recompile the Compact contracts ourselves** from the verbatim
  `.compact` sources instead of copying upstream's compiled modules. Switch to the npm package once an
  MIT release exists.
- Compatibility proof: `test/compat.test.ts` hard-codes `owner_key`, `note_commitment`,
  `name_owner_key` and `attestation_message` vectors computed once by executing upstream's own
  compiled modules in a throwaway directory outside the repository and the reference checkout (a
  deliberate one-off; nothing from the clone runs in this repository's build or tests) and asserts
  that our 0.36.1 build reproduces them. Our commitments are therefore the ones the
  preprod contracts expect.

## 4. Contracts and circuits (VERIFIED from the `.compact` sources)

Both contracts declare `pragma language_version >= 0.28.0;`.

### `hushh_vault.compact`

| Item                              | Definition                                                                                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ledger                            | `tips: Map<Field, { amount: Uint<64>, claimed: Boolean }>`, `inbox: Map<Uint<64>, { commitment: Field, ct: SealedNote }>`, `tip_count: Uint<64>`, `vault_balance: Uint<128>` |
| `SealedNote`                      | `epk: Bytes<32>` (ephemeral X25519 pk), `nonce: Bytes<24>`, `box: Bytes<64>` (`nacl.box` of a 48-byte plaintext: magic `HUSHHv1\0`, amount u64, rho 32 B)                    |
| Witness                           | `note_secret(): { sk: Bytes<32>, rho: Field }` (claimer-side)                                                                                                                |
| `deposit(commitment, amount, ct)` | asserts `amount > 0` and commitment unused; `receiveUnshielded(nativeToken(), amount)`; stores the tip and the inbox entry. No private witness: anyone can deposit           |
| `claim(recipient: UserAddress)`   | recomputes `note_commitment(owner_key(sk), rho)` from the witness, asserts the tip exists and is unclaimed, marks it claimed, sends the amount to `recipient`                |
| Pure circuits                     | `owner_key(sk) = transientHash([pad(32, "hushh:owner:v1"), sk])`; `note_commitment(owner, rho) = transientHash([pad(32, "hushh:tip:v1"), owner, rho])`                       |

Consequences for us: the **amount is not bound into the commitment**, only `(owner, rho)` is. The
server can choose `rho` and compute the commitment without any secret; the buyer can deposit any amount
under it; only the passport owner (`sk` with `owner_key(sk) == tip_pk`) can claim. Knowing `rho` alone
cannot claim (tested).

### `night_registry.compact`

| Item                                                           | Definition                                                                                                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ledger                                                         | `names: Map<Bytes<32>, NameRecord { owner, tip_pk, enc_pk, social, email, index }>`, `socials: Map<Bytes<32>, Bytes<32>>`, `emails: Map<Bytes<32>, Bytes<32>>`, sealed `attester: JubjubPoint`, `name_count` |
| `register_name(name, tip_pk, enc_pk)`                          | witness `nameSecret`; asserts the name is non-empty and free; `owner = name_owner_key(nameSecret)`                                                                                                           |
| `update_keys`                                                  | owner rotates `tip_pk` / `enc_pk` (dangerous for open invoices, see §8)                                                                                                                                      |
| `link_social` / `unlink_social`, `link_email` / `unlink_email` | owner proves name ownership and presents a Jubjub Schnorr signature from the sealed attester (upstream's server) over `(handle, name)` / `(sha256(email), name)`                                             |

VeilCommerce only needs `register_name` (merchant passport) and the read-only lookups `names`,
`socials`, `emails` to resolve a recipient. The attester is irrelevant to us.

## 5. Toolchain tuple: Hushh vs VeilCommerce, and why isolation is required (VERIFIED)

| Component                           | Hushh (`packages/payments-hushh`)                                                                                                       | Rest of VeilCommerce (ADR-0008)              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Compact toolchain / language        | **0.36.1 / 0.28.0** (`compact compile +0.36.1`, installed with `compact update --no-set-default 0.36.1`)                                | 0.37.0 / 0.29.0 (default toolchain)          |
| `@midnight-ntwrk/compact-runtime`   | **0.21.0** exact (compiled modules call `checkRuntimeVersion('0.21.0')`)                                                                | 0.22.0                                       |
| `@midnight-ntwrk/compact-js`        | 3.0.2 (deprecated scope on npm; what Midnight.js 5.0.2 expects)                                                                         | `@midnightntwrk/compact-js` 6.1.0 via M.js 6 |
| `@midnightntwrk/midnight-js-*`      | **5.0.2**                                                                                                                               | 6.0.0                                        |
| `@midnightntwrk/ledger-v9`          | 1.0.2                                                                                                                                   | 1.0.2 (workspace override)                   |
| `@midnightntwrk/dapp-connector-api` | 4.1.0 (browser island)                                                                                                                  | 4.1.0 (M5)                                   |
| Node wallet (e2e only)              | wallet-sdk-facade 5.0.1, dust-wallet 5.1.0, hd 4.0.0, shielded 4.0.1, unshielded-wallet 4.0.1, address-format 4.0.1, abstractions 3.0.0 | Wallet SDK 2.0.1 planned for M5              |
| Node / indexer / proof server       | 2.1.101 / 4.4.101 / 9.0.2                                                                                                               | same images                                  |
| Other                               | `tweetnacl` 1.0.3 (sealed notes), `@noble/hashes` 2.5.0 (key derivation), `rxjs` 7.8.2, `ws` 8.23.2                                     | –                                            |

Why a separate workspace package with its own versions is mandatory, not a preference:

1. A compiled Compact module refuses to load under any other `compact-runtime` than the one it was
   compiled for (`checkRuntimeVersion`). Our build of Hushh needs 0.21.0; `contracts/purchase-entitlement`
   needs 0.22.0. pnpm resolves both as long as they are declared by different packages.
2. The preprod Hushh contracts were deployed from 0.36.1 output. A recompile with 0.37.0 could change
   verifier keys (0.37.0 release notes warn about this) and would not match the on-chain contracts; the
   pure circuits must also hash identically (checked by `compat.test.ts`).
3. Midnight.js 5.0.2 and 6.0.0 have different provider/`CompiledContract` APIs; the vendored SDK is
   written against 5.0.2.

Rule: never import `@veilcommerce/payments-hushh`'s compiled modules from a package on the 0.22.0
runtime, and never change `packages/midnight` or `contracts/purchase-entitlement` versions for Hushh.

## 6. Deployment addresses

| Network      | `hushh_vault`                                                      | `night_registry`                                                   | Note                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `preprod`    | `c6c3efd0d1a593cf38b2930f486c7c27accef8062e978a2deceb99cc27a19980` | `e9a499d3952b55d1e2b7bf19fc601553da749d585be740128030aa0ec9c21563` | VERIFIED from upstream `deployments/preprod.json` (deployed 2026-11-24); not read from the network here                                                                              |
| `undeployed` | upstream `f37b5ab9…ca10`, ours `8c39429e…a3cdd`                    | upstream `81695ddf…577b`, ours `f35fd918…9f061`                    | localnet addresses are only valid for the deploy that produced them; our e2e writes its own to the gitignored `e2e/deployments/local.json` and passes them to the adapter explicitly |

`HUSHH_VAULT_ADDRESS` / `HUSHH_REGISTRY_ADDRESS` override the vendored table; they are required for a
local deploy and should stay empty on preprod.

## 7. Honest privacy statement (from the upstream README; repeat it in every UI and doc)

**Private**

- The recipient's identity is not in the tip: name, handle and keys are absent from the deposit.
- No server learns who got paid (VeilCommerce's server knows which _invoice_ was paid because it chose
  the commitment; it still never sees the merchant's keys).
- Passport secrets never leave the owner's device; the chain stores only key hashes.
- A tip to a passport is bound to the recipient's key: the sender cannot claim it back.

**Not private**

- Tips are **unshielded NIGHT**: sender wallet, amount and receiving wallet are public.
- Claims are checked against a plain map of commitments, so a claim reveals which deposit it spent;
  an observer can link the paying wallet to the claiming wallet. (A Merkle-tree claim would hide this;
  not in this build.)
- Names, payment keys and linked handles are public by design.
- Claim links are bearer secrets (not used by VeilCommerce).
- NIGHT on localnet/preprod is a test token with no monetary value.

## 8. Upstream roadmap items that matter to us (UNVERIFIED: plans in `docs/BUSINESS_ROADMAP.md` at the vendored commit)

| Item                                                         | What upstream plans                                                                                                                                                                                                                                                                          | Effect on VeilCommerce                                                                                                                                                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Note v2 with a payment ref** (Phase 2, no contract change) | Plaintext becomes `[version 0x02][rho 31 B][ref 16 B]`, dropping the amount and most of the magic; `refFromString(id)` = first 16 bytes of `sha256("hushh:ref:v1" ‖ id)`; pay links `/@name?ref=…&amount=…`; "invoice = {to, amount, ref, expiresAt}" checked by the merchant, not the chain | Once shipped, a Hushh-app-hosted "/@name?amount&ref" invoice becomes verifiable by scanning the inbox for our ref, which is an alternative to server-chosen rho. Our `openTip` would need the v2 branch; `sealTip` v1 keeps working   |
| **`hushh-merchant` watcher** (Phase 3)                       | Node service that subscribes to vault `contractActions`, trial-decrypts new inbox entries with a merchant **view key**, waits N blocks, POSTs HMAC-signed `payment.received` webhooks; self-hosted first                                                                                     | Would replace our polling `InvoiceWatcher` with pushed events and provide a finality rule ("N blocks"). Needs a passport view-key export that does not exist yet. Our `verifyWebhook` stays `PAYMENT_WEBHOOKS_UNSUPPORTED` until then |
| **Vault v2** (Phase 4, one redeploy)                         | `deposit_batch(N)`, `claim_batch(N)`, a 1-byte `view_tag` on inbox entries, **refund after expiry** (sender proves a refund secret once the deposit expires unclaimed); SDK reads v1 and v2                                                                                                  | New addresses (config change), batch claims for merchants, a refund path for expired/partial invoices (today partials are only claimable by the merchant). Our adapter must then read both vaults during the migration                |
| Hosted checkout `/checkout?invoice=…` + `<PaymentStatus/>`   | Hushh-domain popup that redirects with `status=paid&tx=…` ("the redirect is not proof of payment")                                                                                                                                                                                           | Same rule we already enforce: a redirect or a buyer tx hint only triggers a poll                                                                                                                                                      |
| SDK 1.0 with npm provenance under MIT                        | Planned with vault v2                                                                                                                                                                                                                                                                        | The trigger to drop the vendored copy                                                                                                                                                                                                 |

## 9. Limitations (what Hushh cannot give us today)

1. **No webhooks.** Settlement is discovered by polling indexed state. `verifyWebhook` rejects every
   call (`PAYMENT_WEBHOOKS_UNSUPPORTED`, 405).
2. **Amount not bound into the commitment**, so a partial or excess deposit under our commitment
   **burns the invoice**: the commitment is spent, the funds are claimable by the merchant, and the
   buyer needs a new attempt. The adapter classifies this as `exception` (`partial` / `excess`).
3. **No deposit timestamp on chain.** Lateness is judged at observation time; the worker must poll
   until expiry.
4. **Finality is an assumption** (`HUSHH_SETTLEMENT_POLICY`): tip present in indexed state = final.
   To confirm against the Midnight finality documentation before preprod use.
5. **Only NIGHT, only Midnight.** No USDC, no Solana or other assets. Hushh therefore does not satisfy
   the plan's USDC requirement and does not replace ADR-0007.
6. **Preprod server reads need a Blockfrost project id** (`?project_id=` in the indexer URL); `preview`
   is token-free but Hushh is not deployed there. Browser wallets report their own indexer URIs through
   the DApp connector, so buyers never need our key.
7. **Proving in the browser.** Lace needs a local proof server (`localhost:6300`) or
   `getProvingProvider()` from the DApp connector API 4.1; 1AM (Hushh's preferred wallet) proves in
   the wallet. The checkout island must ship the Hushh zk assets (`NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE`,
   prover keys ~0.9 MB for the vault) and the `compact-runtime` WASM, which Next 16 + Turbopack cannot
   bundle; the island is a separate Vite build loaded at runtime.
8. **Buyers need DUST** to pay fees as well as tNIGHT to pay the invoice.
9. **Inbox scans are O(all tips)** until vault v2's view tag; merchants with large inboxes will feel
   it in the Hushh app (not in our adapter, which reads one `tips` entry per invoice).
10. **Prototype, unaudited**, preprod only, team of one. Treat as an additional testnet adapter
    (ADR-0009), not a settlement authority for real money.

## 10. Sources

- Upstream repository at `451c67c`: `README.md`, `SPEC.md`, `docs/BUSINESS_ROADMAP.md`,
  `packages/sdk/{src,test,LICENSE,CHANGELOG.md,package.json}`, `midnight/contracts/*.compact`,
  `midnight/deployments/*.json`, `midnight/infra/docker-compose.yml`, `midnight/scripts/*.mjs`,
  `midnight/src/node/{wallet,deploy,e2e}.ts`, `frontend/src/lib/midnight/wallet.ts`.
- npm: `@nikku876/hushh-sdk` (0.1.0 manifest licence), `@midnight-ntwrk/compact-runtime@0.21.0`,
  `@midnightntwrk/midnight-js-*@5.0.2`, wallet SDK versions (all verified to exist, 2026-12-11).
- Midnight forum post https://forum.midnight.network/t/1404 (announcement).
- `docs/spikes/midnight-research.md` §7 flag 5 (Blockfrost requirement for preprod) and the DApp
  connector notes.
