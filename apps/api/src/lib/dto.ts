/**
 * Row -> DTO mapping for the M1 routes (design §4.2) and the M2 catalogue (M2 design §7.6). Dates
 * become ISO-8601 UTC strings; the public projections never carry ids or the organisation. The zod
 * response schemas next to each mapper are what fastify-type-provider-zod serialises with, so a
 * field that is not declared here cannot reach a client even if a repository row grows one.
 *
 * Two M2 rules are load-bearing here:
 *
 * 1. `product_assets.object_key` appears in NO schema and NO mapper. Never declaring it is the
 *    enforcement point (M2 design §7.6): the serializer drops whatever is not declared, so a future
 *    row or mapper change cannot leak a private bucket key by accident.
 * 2. `priceMinor` and `sizeBytes` are `bigint` in the database and `JSON.stringify` throws on a
 *    bigint, so every DTO carries them as decimal strings via `.toString()` in the mapper with
 *    `z.string()` in the schema. A forgotten conversion fails the zod response serializer, which
 *    `errors.ts` turns into an opaque `500 INTERNAL` - see `serializeMoney` in
 *    `packages/shared/src/money.ts` for the same convention.
 */
import { type CartTotal, parseStoredAssetAmount } from '@veilcommerce/commerce';
import type {
  AccountUser,
  OrderRow,
  OrganizationForUser,
  PaymentAccountRow,
  PaymentAttemptRow,
  PrivacyCredentialRow,
  ProductAssetRow,
  ProductRow,
  PublicCatalogPage,
  PublicProductAssetRow,
  PublicProductRow,
  PublicStoreRow,
  StoreWithRole,
} from '@veilcommerce/db';
import {
  type AssetAmountDto,
  type AuthUserDto,
  type CartQuoteDto,
  type CheckoutResultDto,
  type DownloadLinkDto,
  type MeDto,
  membershipRoleSchema,
  type MerchantOrderDto,
  type OrderDto,
  type OrgSummaryDto,
  type PaymentAccountDto,
  type PaymentAttemptDto,
  type ClaimChallengeDto,
  type CredentialChallengeDto,
  type CredentialChallengeStatusDto,
  type CredentialDescriptorDto,
  type PrivacyCredentialDto,
  type ProductAssetDto,
  type ProductAssetListDto,
  productAssetStateSchema,
  type ProductDto,
  type ProductListDto,
  productStatusSchema,
  type PublicProductAssetDto,
  type PublicProductDto,
  type PublicProductListDto,
  type PublicProductSummaryDto,
  type PublicStoreDto,
  type RegisterResponseDto,
  type StoreDto,
  type StoreTheme,
  storeStatusSchema,
  storeThemeSchema,
  uuidSchema,
} from '@veilcommerce/shared';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Response schemas (serialisation side). `satisfies z.ZodType<Dto>` keeps them aligned with the
// shared DTO interfaces at compile time.
// ---------------------------------------------------------------------------

const isoDate = z.string();

/**
 * A `bigint` column on the wire: digits only, no sign, no decimal point. Used for `priceMinor`,
 * `sizeBytes` and every cart amount (see the file header).
 */
const minorUnitsString = z.string().regex(/^\d+$/);

export const authUserSchema = z.object({
  id: uuidSchema,
  email: z.string(),
}) satisfies z.ZodType<AuthUserDto>;

export const userSchema = authUserSchema.extend({ createdAt: isoDate });

export const orgSummarySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  role: membershipRoleSchema,
}) satisfies z.ZodType<OrgSummaryDto>;

export const registerResponseSchema = z.object({
  user: authUserSchema,
  org: orgSummarySchema.pick({ id: true, name: true }),
}) satisfies z.ZodType<RegisterResponseDto>;

export const loginResponseSchema = z.object({ user: authUserSchema });

export const meResponseSchema = z.object({
  user: userSchema,
  orgs: z.array(orgSummarySchema),
}) satisfies z.ZodType<MeDto>;

export const storeDtoSchema = z.object({
  id: uuidSchema,
  orgId: uuidSchema,
  slug: z.string(),
  name: z.string(),
  status: storeStatusSchema,
  currency: z.string(),
  description: z.string().nullable(),
  supportEmail: z.string().nullable(),
  themeJson: storeThemeSchema,
  publishedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  role: membershipRoleSchema,
}) satisfies z.ZodType<StoreDto>;

export const storeListSchema = z.object({ items: z.array(storeDtoSchema) });

// ---------------------------------------------------------------------------
// Catalogue response schemas (M2 design §7.6)
// ---------------------------------------------------------------------------

/** Merchant-facing product. Every column of `products`; the dashboard may see all of them. */
export const productDtoSchema = z.object({
  id: uuidSchema,
  storeId: uuidSchema,
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  priceMinor: minorUnitsString,
  currency: z.string(),
  status: productStatusSchema,
  publishedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
}) satisfies z.ZodType<ProductDto>;

/** `{ items, nextCursor }` - the M2 pagination convention (§7.1), first made real here. */
export const productListSchema = z.object({
  items: z.array(productDtoSchema),
  nextCursor: z.string().nullable(),
}) satisfies z.ZodType<ProductListDto>;

/**
 * Merchant-facing asset. `objectKey` is deliberately absent and MUST NOT be added; `contentHash`
 * and `sizeBytes` are null while the upload is `pending`.
 */
export const productAssetDtoSchema = z.object({
  id: uuidSchema,
  productId: uuidSchema,
  version: z.number().int(),
  state: productAssetStateSchema,
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: minorUnitsString.nullable(),
  contentHash: z.string().nullable(),
  quarantineReason: z.string().nullable(),
  intentExpiresAt: isoDate.nullable(),
  verifiedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
}) satisfies z.ZodType<ProductAssetDto>;

export const productAssetListSchema = z.object({
  items: z.array(productAssetDtoSchema),
}) satisfies z.ZodType<ProductAssetListDto>;

/** Buyer-visible asset metadata: display text only, nothing resembling an address. */
export const publicProductAssetDtoSchema = z.object({
  fileName: z.string(),
  sizeBytes: minorUnitsString,
  contentType: z.string(),
}) satisfies z.ZodType<PublicProductAssetDto>;

/**
 * Public product detail. No `id`, no `storeId`, no `status`, no timestamps - the same projection
 * rule `publicStoreDtoSchema` follows. `PublicProductDetailRow` carries an `id` as the server-side
 * bridge to the asset projection; it is not declared here, so it cannot be serialised.
 */
export const publicProductDtoSchema = z.object({
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  priceMinor: minorUnitsString,
  currency: z.string(),
  assets: z.array(publicProductAssetDtoSchema),
}) satisfies z.ZodType<PublicProductDto>;

/** Public grid card: no description and no assets, so a catalogue page stays cheap. */
export const publicProductSummaryDtoSchema = z.object({
  slug: z.string(),
  title: z.string(),
  priceMinor: minorUnitsString,
  currency: z.string(),
}) satisfies z.ZodType<PublicProductSummaryDto>;

export const publicProductListSchema = z.object({
  items: z.array(publicProductSummaryDtoSchema),
  nextCursor: z.string().nullable(),
}) satisfies z.ZodType<PublicProductListDto>;

/**
 * Public store projection, declared here rather than beside `storeDtoSchema` only because it embeds
 * `publicProductListSchema` (M2 design §7.2: the route is "extended with a first page of products").
 *
 * No `id` and no `orgId`, and the embedded summaries carry no product id either, so the whole body
 * is still free of every server-side identifier - which is exactly what
 * `v1.integration.test.ts` asserts about the published-store response.
 */
export const publicStoreDtoSchema = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  currency: z.string(),
  themeJson: storeThemeSchema,
  supportEmail: z.string().nullable(),
  products: publicProductListSchema,
}) satisfies z.ZodType<PublicStoreDto>;

const cartQuoteLineDtoSchema = z.object({
  productSlug: z.string(),
  title: z.string(),
  quantity: z.number().int(),
  unitPriceMinor: minorUnitsString,
  lineTotalMinor: minorUnitsString,
});

/** Server-computed cart totals (§7.4). Every amount comes from `computeCartTotal`, never a client. */
export const cartQuoteDtoSchema = z.object({
  storeSlug: z.string(),
  currency: z.string(),
  lines: z.array(cartQuoteLineDtoSchema),
  subtotalMinor: minorUnitsString,
  adjustmentsMinor: minorUnitsString,
  totalMinor: minorUnitsString,
  itemCount: z.number().int(),
}) satisfies z.ZodType<CartQuoteDto>;

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

/**
 * `theme_json` holds sanitised tokens written through `storeThemeSchema`; anything else in the
 * column (older seed data, a future token set) is dropped rather than rendered into a storefront.
 */
export function toStoreTheme(json: unknown): StoreTheme {
  const parsed = storeThemeSchema.safeParse(json);
  return parsed.success ? parsed.data : {};
}

export function toAuthUserDto(user: Pick<AccountUser, 'id' | 'email'>): AuthUserDto {
  return { id: user.id, email: user.email };
}

export function toUserDto(user: AccountUser): MeDto['user'] {
  return { id: user.id, email: user.email, createdAt: user.createdAt.toISOString() };
}

export function toOrgSummaryDto(org: OrganizationForUser): OrgSummaryDto {
  return { id: org.id, name: org.name, role: org.role };
}

export function toStoreDto(store: StoreWithRole): StoreDto {
  return {
    id: store.id,
    orgId: store.orgId,
    slug: store.slug,
    name: store.name,
    status: store.status,
    currency: store.currency,
    description: store.description,
    supportEmail: store.supportEmail,
    themeJson: toStoreTheme(store.themeJson),
    publishedAt: store.publishedAt?.toISOString() ?? null,
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
    role: store.role,
  };
}

/**
 * Public projection: no `id`, no `orgId`, no timestamps (design §4.2), plus the first page of the
 * published catalogue (M2 design §7.2).
 *
 * `products` is REQUIRED rather than optional on purpose: the store route has to open the public
 * catalogue scope anyway, and an optional field would let a future caller ship a storefront landing
 * page with a silently empty grid. An empty store is `{ items: [], nextCursor: null }`.
 *
 * `store.id` is in scope here - `PublicStoreRow` carries it as the bridge to
 * `withPublicStoreScope` - and is deliberately not read: the schema above does not declare it, so
 * the serializer would drop it even if this mapper regressed.
 */
export function toPublicStoreDto(
  store: PublicStoreRow,
  products: PublicCatalogPage,
): PublicStoreDto {
  return {
    slug: store.slug,
    name: store.name,
    description: store.description,
    currency: store.currency,
    themeJson: toStoreTheme(store.themeJson),
    supportEmail: store.supportEmail,
    products: {
      items: products.items.map(toPublicProductSummaryDto),
      nextCursor: products.nextCursor,
    },
  };
}

// ---------------------------------------------------------------------------
// Catalogue mappers (M2)
// ---------------------------------------------------------------------------

export function toProductDto(product: ProductRow): ProductDto {
  return {
    id: product.id,
    storeId: product.storeId,
    slug: product.slug,
    title: product.title,
    description: product.description,
    priceMinor: product.priceMinor.toString(),
    currency: product.currency,
    status: product.status,
    publishedAt: product.publishedAt?.toISOString() ?? null,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}

/** Merchant projection of one upload. `asset.objectKey` is read here by nobody, on purpose. */
export function toProductAssetDto(asset: ProductAssetRow): ProductAssetDto {
  return {
    id: asset.id,
    productId: asset.productId,
    version: asset.version,
    state: asset.state,
    fileName: asset.fileName,
    contentType: asset.contentType,
    sizeBytes: asset.sizeBytes?.toString() ?? null,
    contentHash: asset.contentHash,
    quarantineReason: asset.quarantineReason,
    intentExpiresAt: asset.intentExpiresAt?.toISOString() ?? null,
    verifiedAt: asset.verifiedAt?.toISOString() ?? null,
    createdAt: asset.createdAt.toISOString(),
    updatedAt: asset.updatedAt.toISOString(),
  };
}

export function toPublicProductAssetDto(asset: PublicProductAssetRow): PublicProductAssetDto {
  return {
    fileName: asset.fileName,
    sizeBytes: asset.sizeBytes.toString(),
    contentType: asset.contentType,
  };
}

/**
 * Public product detail. The parameter is typed `PublicProductRow`, which has no `id`, so the
 * bridge id on `PublicProductDetailRow` is not even in scope here; `assets` comes from the SECURITY
 * DEFINER projection (`listPublishedAssetMetadata`), never from a tenant-scoped read.
 */
export function toPublicProductDto(
  product: PublicProductRow,
  assets: readonly PublicProductAssetRow[],
): PublicProductDto {
  return {
    slug: product.slug,
    title: product.title,
    description: product.description,
    priceMinor: product.priceMinor.toString(),
    currency: product.currency,
    assets: assets.map(toPublicProductAssetDto),
  };
}

/** Public grid card: slug, title and price only. */
export function toPublicProductSummaryDto(product: PublicProductRow): PublicProductSummaryDto {
  return {
    slug: product.slug,
    title: product.title,
    priceMinor: product.priceMinor.toString(),
    currency: product.currency,
  };
}

/**
 * Cart quote response. `total` is whatever `computeCartTotal` returned - no amount in this mapper
 * is derived from a request body.
 *
 * `CartLineTotal.productId` holds the product SLUG here: the public catalogue is addressed by slug
 * and `listPublishedForCart` deliberately returns no ids, so the route uses the slug as the line
 * identity (see `routes/v1/public-catalog.ts`). `titleBySlug` is built from the same rows the
 * totals were computed from, so a miss is a programming error rather than a client-reachable state.
 */
export function toCartQuoteDto(
  storeSlug: string,
  total: CartTotal,
  titleBySlug: ReadonlyMap<string, string>,
): CartQuoteDto {
  return {
    storeSlug,
    currency: total.currency,
    lines: total.lines.map((line) => {
      const title = titleBySlug.get(line.productId);
      if (title === undefined) {
        throw new Error('toCartQuoteDto: a costed line has no product row');
      }
      return {
        productSlug: line.productId,
        title,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor.toString(),
        lineTotalMinor: line.lineTotalMinor.toString(),
      };
    }),
    subtotalMinor: total.subtotalMinor.toString(),
    adjustmentsMinor: total.adjustmentsMinor.toString(),
    totalMinor: total.totalMinor.toString(),
    itemCount: total.itemCount,
  };
}

// ---------------------------------------------------------------------------
// M3: payment accounts, orders, payment attempts (docs/M3_DESIGN.md).
// ---------------------------------------------------------------------------

/**
 * Checkout-time pay-to / pay-instructions are never persisted as their own columns - there is no
 * place in `payment_attempts` for them, and they only exist once, inside the adapter's `Invoice`
 * response. `createInvoice`'s caller (`routes/v1/checkout.ts`) folds them into the single
 * `provider_data` jsonb column alongside the adapter's own reconciliation state, under this
 * envelope shape, so a buyer re-fetching their order later still sees the instructions they were
 * first shown. `internal` is never serialised to any DTO; `payTo` / `payInstructions` are, because
 * they were buyer-facing from the moment the adapter returned them.
 */
export interface PaymentAttemptProviderDataEnvelope {
  internal?: Record<string, unknown> | null | undefined;
  payTo?:
    { address: string; asset: string; network: string; amountBaseUnits: string } | null | undefined;
  payInstructions?: Record<string, string> | null | undefined;
}

const assetAmountDtoSchema = z.object({
  asset: z.string(),
  network: z.string(),
  amountBaseUnits: minorUnitsString,
  decimals: z.number().int(),
}) satisfies z.ZodType<AssetAmountDto>;

export const paymentAttemptDtoSchema = z.object({
  id: uuidSchema,
  // `z.string()`, not the narrower `paymentProviderIdSchema`: fastify's route typing infers the
  // handler's expected return type straight from this schema, and `toPaymentAttemptDto` returns the
  // `PaymentAttemptDto` interface, which declares `provider: string` (same reasoning as `status`
  // below) - a narrower schema type here would make every route that returns it fail to typecheck.
  provider: z.string(),
  status: z.string(),
  expected: assetAmountDtoSchema,
  expiresAt: isoDate,
  checkoutUrl: z.string().nullable(),
  payTo: z
    .object({
      address: z.string(),
      asset: z.string(),
      network: z.string(),
      amountBaseUnits: z.string(),
    })
    .nullable(),
  payInstructions: z.record(z.string(), z.string()).nullable(),
}) satisfies z.ZodType<PaymentAttemptDto>;

export const orderDtoSchema = z.object({
  id: uuidSchema,
  status: z.string(),
  totalMinor: minorUnitsString,
  currency: z.string(),
  createdAt: isoDate,
  expiresAt: isoDate,
  paidAt: isoDate.nullable(),
}) satisfies z.ZodType<OrderDto>;

export const merchantOrderDtoSchema = orderDtoSchema.extend({
  storeId: uuidSchema,
  itemCount: z.number().int(),
  // M4 design, docs/M4_DESIGN.md §6: the refund lifecycle is tracked separately from delivery.
  refundStatus: z.string(),
}) satisfies z.ZodType<MerchantOrderDto>;

export const merchantOrderListSchema = z.object({
  items: z.array(merchantOrderDtoSchema),
  nextCursor: z.string().nullable(),
});

export const downloadLinkDtoSchema = z.object({
  fileName: z.string(),
  url: z.string(),
}) satisfies z.ZodType<DownloadLinkDto>;

export const checkoutResultDtoSchema = z.object({
  order: orderDtoSchema,
  paymentAttempt: paymentAttemptDtoSchema,
  downloads: z.array(downloadLinkDtoSchema),
  entitlements: z.array(z.object({ id: z.string().uuid() })),
}) satisfies z.ZodType<CheckoutResultDto>;

export const privacyCredentialDtoSchema = z.object({
  id: uuidSchema,
  entitlementId: uuidSchema,
  status: z.string(),
  commitment: z.string(),
  createdAt: isoDate,
}) satisfies z.ZodType<PrivacyCredentialDto>;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

export const credentialDescriptorDtoSchema = z.object({
  entitlementId: uuidSchema,
  scopeHex: hex64,
  networkId: z.string().nullable(),
  contractAddress: z.string().nullable(),
  claimed: z.boolean(),
  credentialStatus: z.string().nullable(),
  commitment: hex64.nullable(),
}) satisfies z.ZodType<CredentialDescriptorDto>;

export const credentialChallengeDtoSchema = z.object({
  challengeId: uuidSchema,
  challenge: hex64,
  epoch: z.string(),
  deadline: z.number().int(),
  deadlineAt: isoDate,
  scopeHex: hex64,
  entitlementIdHex: hex64,
  proofRecordHex: hex64,
  contractAddress: z.string(),
  networkId: z.string(),
}) satisfies z.ZodType<CredentialChallengeDto>;

export const credentialChallengeStatusDtoSchema = z.object({
  challengeId: uuidSchema,
  status: z.enum(['issued', 'verified', 'expired']),
  deadline: z.number().int(),
  verifiedAt: isoDate.nullable(),
}) satisfies z.ZodType<CredentialChallengeStatusDto>;

/** The claim nonce (T11): random public value and its expiry, nothing else. */
export const claimChallengeDtoSchema = z.object({
  challenge: hex64,
  expiresAt: isoDate,
}) satisfies z.ZodType<ClaimChallengeDto>;

/**
 * `hasApiKey` is the only signal a client ever gets about `secret_ref`: true once a value has been
 * sealed into it, never the value, never even whether it decrypts (that would leak key health).
 */
export const paymentAccountDtoSchema = z.object({
  id: uuidSchema,
  storeId: uuidSchema,
  // See the comment on `paymentAttemptDtoSchema.provider` above.
  provider: z.string(),
  externalAccountRef: z.string(),
  status: z.string(),
  hasApiKey: z.boolean(),
  settlementConfig: z.record(z.string(), z.unknown()).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
}) satisfies z.ZodType<PaymentAccountDto>;

export const paymentAccountListSchema = z.object({ items: z.array(paymentAccountDtoSchema) });

export function toOrderDto(order: OrderRow): OrderDto {
  return {
    id: order.id,
    status: order.status,
    totalMinor: order.totalMinor.toString(),
    currency: order.currency,
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
  };
}

export function toMerchantOrderDto(order: OrderRow, itemCount: number): MerchantOrderDto {
  return {
    ...toOrderDto(order),
    storeId: order.storeId,
    itemCount,
    refundStatus: order.refundStatus,
  };
}

/** Reconstructs `expected` from `(asset, network, expectedAmount)` - see `@veilcommerce/commerce`. */
export function toPaymentAttemptDto(attempt: PaymentAttemptRow): PaymentAttemptDto {
  const envelope = (attempt.providerData ?? {}) as PaymentAttemptProviderDataEnvelope;
  const expected = parseStoredAssetAmount(attempt.asset, attempt.network, attempt.expectedAmount);
  return {
    id: attempt.id,
    provider: attempt.provider,
    status: attempt.status,
    expected: {
      asset: expected.asset,
      network: expected.network,
      amountBaseUnits: expected.amountBaseUnits.toString(),
      decimals: expected.decimals,
    },
    expiresAt: attempt.expiresAt.toISOString(),
    checkoutUrl: attempt.checkoutUrl,
    payTo: envelope.payTo ?? null,
    payInstructions: envelope.payInstructions ?? null,
  };
}

/** `hasApiKey` is true once `secret_ref` has ever been set; the value itself never reaches this file. */
export function toPaymentAccountDto(account: PaymentAccountRow): PaymentAccountDto {
  return {
    id: account.id,
    storeId: account.storeId,
    provider: account.provider,
    externalAccountRef: account.externalAccountRef,
    status: account.status,
    hasApiKey: account.secretRef !== null,
    settlementConfig: account.settlementConfig,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

export function toPrivacyCredentialDto(credential: PrivacyCredentialRow): PrivacyCredentialDto {
  return {
    id: credential.id,
    entitlementId: credential.entitlementId,
    status: credential.status,
    // Never null on the wire: every row this DTO wraps was created WITH a commitment
    // (`privacyCredentialsRepository.createForEntitlement` requires one), so the column's
    // nullability exists only for a hypothetical future issuer-initiated row, not this path.
    commitment: credential.commitment ?? '',
    createdAt: credential.createdAt.toISOString(),
  };
}
