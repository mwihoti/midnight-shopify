/**
 * DEMO/SEED DATA for local development and CI. Idempotent: every row has a fixed UUID and is
 * upserted, so running the seed twice leaves the database unchanged.
 *
 * Contents: one demo user (example.com address), one organisation, two stores (one published,
 * one draft) and a $5.00 PDF product with a placeholder asset record. Nothing here is real:
 * the asset object key does not exist in any bucket and no payment account is created.
 *
 * Runs under the service role because it is platform tooling that creates rows for a user who has
 * never logged in (no verified identity to scope on). Real M1 onboarding does NOT need this path:
 * `withUserScope()` lets a verified user create their organisation, membership and stores under RLS
 * (drizzle/0002), and the storefront resolves slugs through `withPublicScope()`.
 */
import { sql } from 'drizzle-orm';

import { type DbHandle, withServiceScope } from './client.js';
import {
  memberships,
  organizations,
  productAssets,
  products,
  stores,
  users,
} from './schema/index.js';

export const SEED_LABEL = 'DEMO/SEED DATA' as const;

/** Fixed, recognisable UUIDs (`de00…` prefix = demo) so re-runs upsert in place. */
export const SEED_IDS = {
  user: 'de000000-0000-4000-8000-000000000001',
  authUser: 'de000000-0000-4000-8000-0000000000a1',
  org: 'de000000-0000-4000-8000-000000000002',
  membership: 'de000000-0000-4000-8000-000000000003',
  storePublished: 'de000000-0000-4000-8000-000000000010',
  storeDraft: 'de000000-0000-4000-8000-000000000011',
  productPdf: 'de000000-0000-4000-8000-000000000020',
  productDraft: 'de000000-0000-4000-8000-000000000021',
  assetPdfV1: 'de000000-0000-4000-8000-000000000030',
} as const;

export const SEED = {
  userEmail: 'demo-merchant@example.com',
  orgName: `${SEED_LABEL} - Demo Prints Co.`,
  storePublishedSlug: 'demo-prints',
  storeDraftSlug: 'demo-drafts',
  productSlug: 'printable-weekly-planner',
  productPriceMinor: 500n, // $5.00
  currency: 'USD',
} as const;

export interface SeedSummary {
  users: number;
  organizations: number;
  stores: number;
  products: number;
  productAssets: number;
}

export async function runSeed(handle: DbHandle): Promise<SeedSummary> {
  return withServiceScope(handle, async ({ tx }) => {
    const now = new Date();

    await tx
      .insert(users)
      .values({
        id: SEED_IDS.user,
        authUserId: SEED_IDS.authUser,
        email: SEED.userEmail,
      })
      .onConflictDoUpdate({
        target: users.id,
        set: { email: SEED.userEmail, authUserId: SEED_IDS.authUser, updatedAt: now },
      });

    await tx
      .insert(organizations)
      .values({ id: SEED_IDS.org, name: SEED.orgName, ownerId: SEED_IDS.user })
      .onConflictDoUpdate({
        target: organizations.id,
        set: { name: SEED.orgName, ownerId: SEED_IDS.user, updatedAt: now },
      });

    await tx
      .insert(memberships)
      .values({
        id: SEED_IDS.membership,
        orgId: SEED_IDS.org,
        userId: SEED_IDS.user,
        role: 'owner',
      })
      .onConflictDoUpdate({
        target: [memberships.orgId, memberships.userId],
        set: { role: 'owner', updatedAt: now },
      });

    const storeRows = [
      {
        id: SEED_IDS.storePublished,
        orgId: SEED_IDS.org,
        slug: SEED.storePublishedSlug,
        name: `${SEED_LABEL} - Demo Prints (published)`,
        status: 'published' as const,
        currency: SEED.currency,
        themeJson: { preset: 'default', accent: 'violet' },
        publishedAt: now,
      },
      {
        id: SEED_IDS.storeDraft,
        orgId: SEED_IDS.org,
        slug: SEED.storeDraftSlug,
        name: `${SEED_LABEL} - Demo Drafts (not published)`,
        status: 'draft' as const,
        currency: SEED.currency,
        themeJson: {},
        publishedAt: null,
      },
    ];
    for (const row of storeRows) {
      await tx
        .insert(stores)
        .values(row)
        .onConflictDoUpdate({
          target: stores.id,
          set: {
            slug: row.slug,
            name: row.name,
            status: row.status,
            currency: row.currency,
            themeJson: row.themeJson,
            updatedAt: now,
          },
        });
    }

    const productRows = [
      {
        id: SEED_IDS.productPdf,
        storeId: SEED_IDS.storePublished,
        slug: SEED.productSlug,
        title: `${SEED_LABEL} - Printable Weekly Planner (PDF)`,
        description:
          'DEMO/SEED DATA. A placeholder digital product used for local development. ' +
          'The asset record below points at an object key that does not exist in any bucket.',
        priceMinor: SEED.productPriceMinor,
        currency: SEED.currency,
        status: 'published' as const,
        publishedAt: now,
      },
      {
        id: SEED_IDS.productDraft,
        storeId: SEED_IDS.storeDraft,
        slug: 'unfinished-sticker-sheet',
        title: `${SEED_LABEL} - Unfinished Sticker Sheet (draft)`,
        description: 'DEMO/SEED DATA. Draft product in the draft store; never visible publicly.',
        priceMinor: 300n,
        currency: SEED.currency,
        status: 'draft' as const,
        publishedAt: null,
      },
    ];
    for (const row of productRows) {
      await tx
        .insert(products)
        .values(row)
        .onConflictDoUpdate({
          target: products.id,
          set: {
            slug: row.slug,
            title: row.title,
            description: row.description,
            priceMinor: row.priceMinor,
            currency: row.currency,
            status: row.status,
            updatedAt: now,
          },
        });
    }

    await tx
      .insert(productAssets)
      .values({
        id: SEED_IDS.assetPdfV1,
        storeId: SEED_IDS.storePublished,
        productId: SEED_IDS.productPdf,
        objectKey: 'seed/demo-prints/printable-weekly-planner/v1.pdf',
        version: 1,
        // SHA-256 of the empty string: a visibly fake digest for a non-existent placeholder object.
        contentHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        sizeBytes: 0n,
        contentType: 'application/pdf',
        fileName: 'DEMO-SEED-DATA-weekly-planner.pdf',
        // M2: the seeded product is published, and publishing requires at least one `verified`
        // asset, so the placeholder row must be verified too. `state` defaults to `pending`
        // (drizzle/0006), which would make the seed contradict its own publish rule.
        state: 'verified',
        verifiedAt: now,
      })
      .onConflictDoNothing({ target: productAssets.id });

    const [counts] = await tx.execute<{
      users: string;
      organizations: string;
      stores: string;
      products: string;
      product_assets: string;
    }>(sql`
      SELECT
        (SELECT count(*) FROM users)::text          AS users,
        (SELECT count(*) FROM organizations)::text  AS organizations,
        (SELECT count(*) FROM stores)::text         AS stores,
        (SELECT count(*) FROM products)::text       AS products,
        (SELECT count(*) FROM product_assets)::text AS product_assets
    `);
    return {
      users: Number(counts?.users ?? 0),
      organizations: Number(counts?.organizations ?? 0),
      stores: Number(counts?.stores ?? 0),
      products: Number(counts?.products ?? 0),
      productAssets: Number(counts?.product_assets ?? 0),
    };
  });
}

/** Alias kept for fixtures in other packages. */
export const SEED_UUIDS = SEED_IDS;
