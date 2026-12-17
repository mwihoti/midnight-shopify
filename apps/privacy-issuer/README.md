# @veilcommerce/privacy-issuer

Isolated Midnight issuer service (plan §2, §7). It is the **only** process that will ever hold
issuer signing keys or submit `issue` / `revoke` transactions to the purchase-entitlement
contract. The API and worker call it over a private network with ids; it never exposes keys.

**Milestone status: M5 done for issuance/revocation; local-only, not deployed.** `MidnightSimulationSigner`
(`src/midnight-simulation-signer.ts`) runs the real compiled `purchase-entitlement` contract
through `@midnight-ntwrk/compact-runtime` in-process — no proof server, node or indexer, and
ledger state lives only in this process's memory (lost on restart). It is selected only when
`ISSUER_SECRET_REF` resolves through the `local-dev://` scheme (`src/secret-resolver.ts`); any
other scheme (`vault://`, `arn:aws:kms:…`, …) stays `not_configured` via `NotConfiguredSigner`,
since no real secret-backend integration exists yet. **No local devnet or Preview-network
deployment has been attempted** (host memory pressure; see `docs/M5_DESIGN.md` and
`docs/spikes/midnight-spike.md`) — this service has never submitted a transaction to any real
Midnight network.

## Running

```sh
cp .env.example .env      # repo root
pnpm --filter @veilcommerce/privacy-issuer dev
curl -s http://127.0.0.1:4100/health
curl -s -H 'x-veilcommerce-internal-token: <ISSUER_INTERNAL_TOKEN>' \
  http://127.0.0.1:4100/v1/issuer/info
```

## Environment

Validated at boot by `src/env.ts` (`loadIssuerEnv`), which wraps `loadServerEnv()` from
`@veilcommerce/config` and adds:

| Variable                | Required | Default     | Meaning                                                                                                                                                                                                                                                                             |
| ----------------------- | -------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ISSUER_SECRET_REF`     | yes      | -           | **Reference** into secret storage (`vault://…`, `local-dev://…`, `awskms://…`, `arn:aws:kms:…`, `projects/…/secrets/…`). Raw hex, base64, mnemonics and inline schemes (`raw://`, `seed://`, `hex://`) are refused.                                                                 |
| `ISSUER_INTERNAL_TOKEN` | no       | unset       | Shared secret the API sends in `x-veilcommerce-internal-token`. >= 32 chars and must not look like a template value (`PLACEHOLDER`, `CHANGE_ME`, `example`, ... are refused). **Unset = issuer locked** (every `/v1` route answers 503); `.env.example` leaves it empty on purpose. |
| `ISSUER_BIND_HOST`      | no       | `127.0.0.1` | Interface to bind. Keep loopback or a private network interface; a non-loopback value logs a warning at boot.                                                                                                                                                                       |
| `PRIVACY_ISSUER_PORT`   | no       | `4100`      | From the shared schema.                                                                                                                                                                                                                                                             |
| `MIDNIGHT_*`            | yes      | -           | From the shared schema. **Mainnet is refused unconditionally** (network id or any endpoint host containing `mainnet`), even with `APP_ENV=production` and `ALLOW_PRODUCTION_PAYMENTS=true`.                                                                                         |

Generate a local token with `openssl rand -hex 32`; never commit it.

## Routes

| Route                             | Auth  | Behaviour                                                                                                                                                               |
| --------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                     | none  | `{ status, service, milestone, networkId, issuerKeyLoaded }` - `issuerKeyLoaded` is `true` once `resolveSigner()` built a real signer.                                  |
| `GET /v1/issuer/info`             | token | `{ networkId, contractAddress: null \| string, keyRef: <redacted>, status, capabilities, … }` - `status` is `'ready'` for `local-dev://`, `'not_configured'` otherwise. |
| `POST /v1/issue`                  | token | `local-dev://`: 200 with a `SubmissionReceipt` from `MidnightSimulationSigner`. Any other scheme: 503 `UPSTREAM_UNAVAILABLE`.                                           |
| `POST /v1/revoke`                 | token | Same split as `/v1/issue`.                                                                                                                                              |
| `GET /v1/commitments/:commitment` | token | `local-dev://`: 200 reconcile-by-commitment lookup (`absent \| issued \| revoked`) against the in-process ledger. Any other scheme: 503 `UPSTREAM_UNAVAILABLE`.         |

`keyRef` is `redactKeyRef(ISSUER_SECRET_REF)`: scheme plus the last four characters
(`local-dev://***lder`). The full reference never appears in responses or logs. For
`local-dev://`, `contractAddress` is a freshly sampled address from
`PurchaseEntitlementSimulation.deploy()` on each boot - it is not a real deployed contract and
will not resolve on any real Midnight network.

## Internal auth (`src/internal-auth.ts`)

M0 placeholder: a static shared secret in `x-veilcommerce-internal-token`, compared in constant
time. `/health` is open. Missing/wrong token -> 401 `UNAUTHENTICATED`; token not configured ->
503 `UPSTREAM_UNAVAILABLE` (fail closed). Before the issuer and API live on different hosts this
should become mTLS or signed requests with replay protection; the hook is the seam for that.

## Signer boundary (`src/signer.ts`)

`IssuerSigner` = `describe()`, `issue()`, `revoke()`, `findByCommitment()`. The file's doc comment
is the policy of record for:

- **key isolation** - keys resolve from `ISSUER_SECRET_REF` inside this process only; issuer
  wallet is separate from buyer and merchant wallets; test networks only;
- **rotation** - authorise new key via the contract's rotation circuit, then de-authorise the
  old one; issued credentials stay valid; `describe().keyRef` confirms the live reference;
- **retry caps** - the worker retries on a capped exponential curve and parks; the issuer never
  loops; repeated signing failures alert;
- **reconcile by commitment before resubmitting** - after an uncertain submission callers must
  check `findByCommitment()` and resubmit only on `absent`.

## Tests

```sh
pnpm --filter @veilcommerce/privacy-issuer test
```

`fastify.inject` tests cover health with and without a configured signer, 401/503 auth
behaviour, the redacted info payload for both `'ready'` and `'not_configured'` signers, a real
issue -> lookup -> revoke -> lookup round trip against `MidnightSimulationSigner`, malformed
commitments, and 503 `UPSTREAM_UNAVAILABLE` for unsupported `ISSUER_SECRET_REF` schemes; env
tests cover mainnet refusal (network id and endpoint hosts), raw-secret refusal, reference
shapes, token length and loopback default; signer tests cover `NotConfiguredSigner` and
`MidnightSimulationSigner`.
