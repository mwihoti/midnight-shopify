# @veilcommerce/privacy-issuer

Isolated Midnight issuer service (plan §2, §7). It is the **only** process that will ever hold
issuer signing keys or submit `issue` / `revoke` transactions to the purchase-entitlement
contract. The API and worker call it over a private network with ids; it never exposes keys.

**Milestone status: M0 skeleton.** Env validation, loopback binding, shared-secret auth,
`/health`, `/v1/issuer/info` and honest 501 routes exist. There is **no signing and no chain
access**: the only `IssuerSigner` implementation is `NotConfiguredSigner`, which throws on every
operation. The Midnight.js-backed signer, bound to the compiled contract and the validated
toolchain tuple from the M0 spike, arrives in M5.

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

| Route                             | Auth  | M0 behaviour                                                                                                    |
| --------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------- |
| `GET /health`                     | none  | `{ status, service, milestone, networkId, issuerKeyLoaded: false }`                                             |
| `GET /v1/issuer/info`             | token | `{ networkId, contractAddress: null \| string, keyRef: <redacted>, status: 'not_configured', capabilities, … }` |
| `POST /v1/issue`                  | token | 501 `NOT_IMPLEMENTED` (M5)                                                                                      |
| `POST /v1/revoke`                 | token | 501 `NOT_IMPLEMENTED` (M5)                                                                                      |
| `GET /v1/commitments/:commitment` | token | 501 `NOT_IMPLEMENTED` (M5) - reconcile-by-commitment lookup                                                     |

`keyRef` is `redactKeyRef(ISSUER_SECRET_REF)`: scheme plus the last four characters
(`local-dev://***lder`). The full reference never appears in responses or logs.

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

`fastify.inject` tests cover health without auth, 401/503 auth behaviour, the redacted info
payload, contract address pass-through and the 501 routes; env tests cover mainnet refusal
(network id and endpoint hosts), raw-secret refusal, reference shapes, token length and loopback
default; signer tests cover `NotConfiguredSigner`.
