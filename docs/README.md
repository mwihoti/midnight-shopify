# VeilCommerce documentation index

| Document                                                               | Purpose                                                                                                                                                                |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [BUILD_MVP_PLAN.md](./BUILD_MVP_PLAN.md)                               | The MVP build plan (verbatim copy of the approved plan, v1.0 2026-12-10). Source of scope and gates                                                                    |
| [M0_REPORT.md](./M0_REPORT.md)                                         | M0 close-out: deliverables, verification results, feasibility findings, open gate items (plan §13)                                                                     |
| [M1_DESIGN.md](./M1_DESIGN.md)                                         | M1 implementation contract (normative): topology, API env, migration 0005, auth routes, web pages                                                                      |
| [M1_REPORT.md](./M1_REPORT.md)                                         | M1 close-out: deliverables, verification log, gate evidence, open items, owner decisions                                                                               |
| [M2_DESIGN.md](./M2_DESIGN.md)                                         | M2 implementation contract (normative): storage port, asset lifecycle, migration 0006 and the public-catalogue scope, product/asset/public routes, storefront and cart |
| [M2_REPORT.md](./M2_REPORT.md)                                         | M2 close-out: deliverables, verification log, gate evidence, open items, owner decisions                                                                               |
| [M3_DESIGN.md](./M3_DESIGN.md)                                         | M3 implementation contract (normative): adapter interface, invoice lifecycle, signed webhooks, worker reconciliation                                                   |
| [M3_REPORT.md](./M3_REPORT.md)                                         | M3 close-out: deliverables, verification log, gate evidence, open items, owner decisions                                                                               |
| [M4_DESIGN.md](./M4_DESIGN.md)                                         | M4 implementation contract (normative): entitlements, outbox worker, download tokens, signed downloads, email, exception/refund routes                                 |
| [M4_REPORT.md](./M4_REPORT.md)                                         | M4 close-out: deliverables, verification log, gate evidence, open items, owner decisions                                                                               |
| [THREAT_MODEL.md](./THREAT_MODEL.md)                                   | Assets, actors, trust boundaries, top threats, mitigations with milestones, open items                                                                                 |
| [RUNBOOK.md](./RUNBOOK.md)                                             | Local setup, compose, migrations, env, credential rotation, backup/incident placeholders                                                                               |
| [UI_GUIDE.md](./UI_GUIDE.md)                                           | Interface voice, tokens, form/empty-state patterns and the accessibility checklist                                                                                     |
| [ADRs/](./ADRs/)                                                       | Architecture decision records (template: `0000-template.md`)                                                                                                           |
| [spikes/midnight-research.md](./spikes/midnight-research.md)           | M0 Midnight toolchain and feasibility research (validated version tuple lives here)                                                                                    |
| [spikes/payment-provider-spike.md](./spikes/payment-provider-spike.md) | M0 payment provider access research and evidence                                                                                                                       |
| [spikes/midnight-spike.md](./spikes/midnight-spike.md)                 | M0 Compact hello-world + purchase-entitlement design spike (simulation + one real proof)                                                                               |
| [spikes/hushh-research.md](./spikes/hushh-research.md)                 | Hushh Protocol research: what it is, licence/vendoring, contracts, toolchain isolation, roadmap, limits                                                                |
| [spikes/hushh-spike.md](./spikes/hushh-spike.md)                       | Hushh localnet end-to-end with real proofs: versions, verbatim evidence log, timings, M3 findings                                                                      |
| [HUSHH_REPORT.md](./HUSHH_REPORT.md)                                   | Hushh integration close-out (written by the integration stage of the Hushh phase)                                                                                      |

## ADR list

| ADR                                                                    | Title                                                                          | Status                                                                                            |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| [0001](./ADRs/0001-independent-saas-not-shopify-app.md)                | Independent SaaS rather than a Shopify app                                     | Accepted (proposed in plan, pending explicit confirmation)                                        |
| [0002](./ADRs/0002-digital-only-mvp.md)                                | Digital products only for the MVP                                              | Accepted (proposed in plan, pending explicit confirmation)                                        |
| [0003](./ADRs/0003-usdc-first-merchant-direct-settlement.md)           | USDC-first, merchant-direct settlement; no custody, no pooling                 | Accepted (proposed in plan, pending explicit confirmation)                                        |
| [0004](./ADRs/0004-path-based-storefront-routing.md)                   | Path-based storefront routing before subdomains                                | Accepted (proposed in plan, pending explicit confirmation)                                        |
| [0005](./ADRs/0005-optional-midnight-wallet-issuer-attested-proofs.md) | Optional Midnight wallet and issuer-attested purchase proofs                   | Accepted (proposed in plan, pending explicit confirmation)                                        |
| [0006](./ADRs/0006-stack-and-deployment-topology.md)                   | Application stack and deployment topology                                      | Accepted (proposed in plan, pending explicit confirmation)                                        |
| [0007](./ADRs/0007-payment-provider-selection.md)                      | Payment provider selection for the M3 USDC sandbox adapter                     | Proposed, needs human confirmation                                                                |
| [0008](./ADRs/0008-midnight-toolchain-pinning-policy.md)               | Midnight toolchain pinning policy                                              | Accepted                                                                                          |
| [0009](./ADRs/0009-hushh-payment-adapter.md)                           | "Pay with Hushh": additional NIGHT-on-Midnight-testnet adapter                 | Accepted (user-directed addition, 2026-12-11)                                                     |
| [0010](./ADRs/0010-api-as-vercel-functions-in-web.md)                  | Serve the HTTP API as Vercel functions inside apps/web                         | Proposed (owner decision 2026-12-12; supersedes ADR-0006 in part)                                 |
| [0011](./ADRs/0011-built-in-accounts-and-sessions.md)                  | Built-in accounts and server-side sessions instead of Supabase Auth            | Proposed (implemented pending owner confirmation)                                                 |
| [0012](./ADRs/0012-object-storage-port-and-asset-quarantine.md)        | Object storage behind a port, and asset quarantine instead of malware scanning | Proposed (implemented pending owner confirmation; implements ADR-0006 rather than superseding it) |

## Conventions

- Plan sections are cited as `plan §N`.
- "VERIFIED" / "UNVERIFIED" labels in spike documents mean checked against a primary source or
  executed locally versus stated by docs/third parties only.
- Simulations, fakes and stubs are labelled as such everywhere they appear (code, UI, docs).
- Nothing in this repository targets Midnight mainnet or real money. Hushh (ADR-0009) runs on
  Midnight `undeployed` / `preprod` only: "TESTNET · NIGHT has no monetary value".
