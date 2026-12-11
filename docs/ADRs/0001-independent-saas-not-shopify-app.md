# ADR-0001: Build an independent commerce SaaS rather than a Shopify app

- Status: Accepted (proposed in plan, pending explicit confirmation)
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 docs agent from BUILD_MVP_PLAN.md
- Related: plan §1 (Product definition, Priorities), §14 (Decisions proposed without explicit confirmation)

## Context

The plan describes a "Shopify-inspired, independent multi-tenant commerce SaaS" where merchants
create branded storefronts, sell digital products, receive crypto payments directly through their
own merchant payment accounts and optionally issue privacy-preserving purchase entitlements on
Midnight (plan §1). Two product shapes were possible:

1. A Shopify app (or Shopify Payments extension) that adds crypto checkout and Midnight
   entitlements to existing Shopify stores.
2. An independent platform that owns registration, tenancy, catalogue, storefront, checkout and
   delivery end to end.

Plan §1 explicitly lists "Shopify app integration" and "app marketplace" as P2 and warns against
building "a full Shopify clone for this MVP". Plan §14 records "independent SaaS rather than
Shopify app" as a decision that was proposed without explicit confirmation.

## Decision

Build an independent SaaS. The repository owns authentication, organisations, stores, products,
storefronts, checkout, delivery and the Midnight entitlement layer. Shopify is a reference product
(plan §14 link) and a possible P2 integration target, not a runtime dependency.

Scope guard: "independent" does not mean "complete". The MVP is digital-only (ADR-0002), single
provider USDC-first (ADR-0003), path-based storefronts (ADR-0004) and does not include physical
goods, inventory, logistics, drag-and-drop theming, wholesale pricing or loyalty (plan §1 P2).

## Consequences

Positive:

- Full control over tenant isolation, payment flow and the Midnight claim flow; no dependence on
  Shopify's payment-app approval process, which does not accommodate merchant-direct crypto
  settlement plus a chain-based entitlement claim.
- Storefront and checkout UX can be shaped around "no wallet required to buy" (ADR-0005).

Negative:

- We must build and secure the multi-tenant foundation ourselves (M1) before any commerce
  feature exists; the threat model (docs/THREAT_MODEL.md) therefore leads with IDOR and tenant
  isolation.
- No access to Shopify's existing merchant base; pilot acquisition is manual (plan §12).

Neutral:

- A Shopify app remains possible later as a thin integration over the same API (P2).

## Alternatives considered

| Alternative                        | Why not (now)                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Shopify app / checkout extension   | Platform rules constrain payment flow and off-platform settlement; entitlement UX would be bolted on |
| WooCommerce / Medusa plugin        | Same plugin constraints, smaller target market, no multi-tenant SaaS story                           |
| Headless commerce (Medusa, Saleor) | Could reduce catalogue work but adds a large dependency before P0 needs are clear                    |

## Required confirmations

- [ ] Project owner confirms the independent-SaaS direction (plan §14 lists it as unconfirmed).
- [ ] Project owner confirms that Shopify integration stays P2 and is not required for pilot.

## Follow-ups

- M1 implements the multi-tenant foundation this decision requires.
- Revisit after the 20-merchant interviews in plan §12 if merchants overwhelmingly already run on
  Shopify.
