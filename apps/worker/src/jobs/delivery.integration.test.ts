/**
 * Integration tests for the M4 delivery queue processors (docs/M4_DESIGN.md §4) against a real
 * PostgreSQL, using the same harness shape as `../reconcile/payment-sweep.integration.test.ts`.
 *
 * `@veilcommerce/api/server` is imported here ONLY to create a merchant + store through its real
 * HTTP routes, exactly like the reconciliation suite does. The product, its verified asset, the
 * order and its paid-order side effects (entitlements + outbox rows, via
 * `fulfillmentRepository.fulfillOrder` - the SAME function webhook ingress and the merchant
 * exception route call) are then seeded directly through repositories, because the worker's own
 * processors never go through HTTP and the shapes needed here (a `paid` order with real
 * entitlements, a buyer e-mail the processor must be able to decrypt) are cheaper to build directly
 * than to drive through a full checkout + webhook round trip.
 *
 * `createFakeEmailAdapter` (`@veilcommerce/email`) stands in for a real mail provider exactly like
 * the `fake` payment adapter stands in for a real payment provider elsewhere in this repo (docs/
 * M4_DESIGN.md §7, §1): it is the only adapter this environment can exercise end to end.
 *
 * Proves:
 *   - `processSendOrderEmail` sends exactly one receipt e-mail to the order's buyer address;
 *   - `processDeliverOrder` mints one fresh download token per ACTIVE entitlement, sends one
 *     magic-link e-mail listing all of them, and transitions the order to `fulfilled`;
 *   - a second call for the same already-`fulfilled` order is a safe no-op on the order's state,
 *     but mints a NEW, DIFFERENT token each time (tokens are never reused, §4);
 *   - a revoked entitlement is skipped entirely - no link, and if it was the only one, no e-mail -
 *     while the order still reaches `fulfilled`.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { buildServer, type ApiServer } from '@veilcommerce/api/server';
import { type ApiEnv, loadApiEnv } from '@veilcommerce/config';
import {
  createDb,
  type DbHandle,
  entitlementsRepository,
  fulfillmentRepository,
  ordersRepository,
  productAssetsRepository,
  productsRepository,
  runMigrations,
  withServiceScope,
  withStoreScope,
