# ADR-0004: Path-based storefront routing before subdomains or custom domains

- Status: Accepted (proposed in plan, pending explicit confirmation)
- Date: 2026-12-10
- Deciders: project owner (human); drafted by the M0 docs agent from BUILD_MVP_PLAN.md
- Related: plan §1 (custom domains P1), §4 (stores: globally unique slug), §5 (`/s/[slug]` routes),
  §9 (host spoofing tests), §14

## Context

Public storefronts need a stable URL per store. Plan §5 specifies `/s/[slug]`,
`/s/[slug]/products/[productSlug]`, `/s/[slug]/cart` and `/s/[slug]/checkout` and says: "Use
path-based routing first; wildcard subdomains P1 after DNS and host validation." Custom domains are
P1 in plan §1. Plan §9 asks for host spoofing tests.

Subdomain or custom-domain routing brings its own requirements: wildcard DNS and TLS, tenant
resolution from the `Host` header, cookie scoping across hosts, CSRF and CORS boundaries, and
host-header validation to prevent one tenant impersonating another or the dashboard.

## Decision

- Storefronts are served under a path prefix: `/s/<store-slug>/...` on the platform host
  (`APP_BASE_URL`). Tenant resolution happens from the path segment, never from the `Host` header.
- Store slugs are globally unique (plan §4), lowercase, and must not collide with platform routes.
  `packages/shared` enforces a `RESERVED_SLUGS` set (`admin`, `api`, `dashboard`, `s`, `www`, ...)
  so a store can never shadow `/dashboard`, `/admin` or `/api`.
- Wildcard subdomains (`<slug>.<platform>`) and merchant custom domains are P1 and require a
  follow-up ADR covering DNS/TLS automation, `Host` validation, cookie domain policy and CSP.
- Until then the web app must reject or ignore unexpected `Host` values (single canonical host)
  so that host-spoofing tests in plan §9 pass trivially.

## Consequences

Positive:

- One host, one TLS certificate, one cookie domain; CSRF and CORS stay simple in M1-M4.
- Vercel deployment needs no wildcard domain configuration (ADR-0006).
- Tenant resolution is explicit in the URL and easy to test.

Negative:

- Less "branded" URLs for merchants in the pilot; may surface in plan §12 interviews.
- Moving to subdomains later changes canonical URLs; store pages should emit
  `rel="canonical"` from the start so the migration can redirect cleanly.

## Alternatives considered

| Alternative               | Why not (now)                                                                 |
| ------------------------- | ----------------------------------------------------------------------------- |
| Wildcard subdomains       | Needs wildcard DNS/TLS, host validation, cross-host cookies; plan marks P1    |
| Custom domains from day 1 | Domain verification, certificate issuance and abuse handling before P0 exists |
| Query parameter tenancy   | Fragile, ugly, easy to tamper; no benefit over path segments                  |

## Required confirmations

- [ ] Project owner confirms path-based routing for the pilot (plan §14 lists it as unconfirmed).

## Follow-ups

- M1: public publishing, `/s/[slug]` route and reserved-slug enforcement at store creation.
- P1 ADR: subdomains and custom domains (DNS, TLS, host validation).
