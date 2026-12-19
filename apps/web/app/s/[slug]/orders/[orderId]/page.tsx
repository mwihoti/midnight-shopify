import {
  formatMoney,
  money,
  uuidSchema,
  type CheckoutResultDto,
  type PublicStoreDto,
} from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusPill,
} from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { CredentialPanel } from '@/components/CredentialPanel';
import { apiCall } from '@/lib/api/server';
import { cartPath } from '@/lib/cart/routes';
import { digitalEntitlementIds } from '@/lib/credentials/entitlements';
import { storePath } from '@/lib/site';
import { parsePublicSlugParam } from '@/lib/stores/routes';

/** The order can move (paid, expired, ...) between loads, so nothing on this page is cached. */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Order status' };

interface OrderStatusPageProps {
  params: Promise<{ slug: string; orderId: string }>;
}

/** `GET /v1/public/stores/:slug`: only used to show the store's name in the breadcrumb/heading. */
const loadPublicStore = cache(async (slug: string): Promise<PublicStoreDto | null> => {
  const result = await apiCall<PublicStoreDto>(`/v1/public/stores/${encodeURIComponent(slug)}`);
  if (result.ok) return result.data;
  if (result.status === 404) return null;
  throw new Error(
    `GET /v1/public/stores/${slug} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
  );
});

/**
 * Buyer order status (M3 design, docs/M3_DESIGN.md section 6). Anonymous — no session, no
 * `requireUser` — because a buyer reaches this page straight from checkout's redirect, with
 * nothing but the URL to prove it is theirs, exactly like `routes/v1/orders.ts`'s public route.
 *
 * Shows the SAME shape checkout's `201` does (`order` + `paymentAttempt`), the most recent payment
 * attempt for the order: reloading this page after closing the tab mid-payment still shows the
 * same `payTo` / `payInstructions`, because the API route itself re-reads them rather than this
 * page remembering anything.
 *
 * Pay instructions are rendered as plain text — no links, nothing clickable that could be mistaken
 * for an in-app payment flow — and only while the order is still `pending_payment`. The `fake`
 * provider is flagged with an explicit "simulated" notice (plan section 13: never present a
 * simulation as real), on top of the note its own `payInstructions` already carries.
 */
export default async function OrderStatusPage({ params }: OrderStatusPageProps) {
  const { slug: rawSlug, orderId: rawOrderId } = await params;
  const slug = parsePublicSlugParam(rawSlug);
  if (slug === undefined) notFound();
  const parsedOrderId = uuidSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) notFound();
  const orderId = parsedOrderId.data;

  const store = await loadPublicStore(slug);
  if (store === null) notFound();

  const path = `/v1/public/stores/${encodeURIComponent(slug)}/orders/${encodeURIComponent(orderId)}`;
  const result = await apiCall<CheckoutResultDto>(path);
  if (!result.ok) {
    if (result.status === 404) notFound();
    throw new Error(
      `GET ${path} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
    );
  }
  const { order, paymentAttempt, downloads } = result.data;
  const isPending = order.status === 'pending_payment';
  const isPaidNotYetFulfilled = order.status === 'paid';
  const isSimulated = paymentAttempt.provider === 'fake';
  const credentialEntitlementIds = digitalEntitlementIds(result.data);

  return (
    <section className="mx-auto max-w-page space-y-6 px-gutter py-12" data-slot="order-status-page">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">
          <Link href={storePath(slug)} className="underline-offset-4 hover:underline">
            {store.name}
          </Link>{' '}
          / Order
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Order status</h1>
          <StatusPill kind="order" status={order.status} data-testid="order-status-pill" />
        </div>
        <p className="font-mono text-xs text-muted-foreground" data-testid="order-id">
          {order.id}
        </p>
      </div>

      <Card data-slot="order-summary">
        <CardHeader>
          <CardTitle as="h2" className="text-lg">
            Total
          </CardTitle>
          <CardDescription>
            Placed{' '}
            {new Date(order.createdAt).toLocaleString('en-GB', {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
            .
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-2xl font-semibold tabular-nums" data-testid="order-total">
            {formatMoney(money(order.totalMinor, order.currency))}
          </p>
        </CardContent>
      </Card>

      {isPending ? (
        <Card data-slot="order-payment">
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle as="h2" className="text-lg">
                Pay to complete this order
              </CardTitle>
              {isSimulated ? <Badge variant="simulation">Simulation</Badge> : null}
            </div>
            <CardDescription>
              Expected {paymentAttempt.expected.amountBaseUnits} base units of{' '}
              {paymentAttempt.expected.asset} on {paymentAttempt.expected.network}. This page shows
              exactly what the payment provider returned; nothing here is a link or an in-app
              payment flow.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {isSimulated ? (
              <Alert variant="info" data-testid="order-simulated-notice">
                <AlertTitle>Simulated payment</AlertTitle>
                <AlertDescription>
                  This order used the demo payment provider. No real payment is required or
                  possible; this order settles only when a test or operator posts a signed demo
                  webhook.
                </AlertDescription>
              </Alert>
            ) : null}

            {paymentAttempt.payTo === null ? null : (
              <dl className="space-y-2 text-sm" data-testid="order-pay-to">
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Pay to</dt>
                  <dd className="break-all text-right font-mono">{paymentAttempt.payTo.address}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Amount</dt>
                  <dd className="text-right font-mono">
                    {paymentAttempt.payTo.amountBaseUnits} {paymentAttempt.payTo.asset} (
                    {paymentAttempt.payTo.network})
                  </dd>
                </div>
              </dl>
            )}

            {paymentAttempt.payInstructions === null ? null : (
              <dl className="space-y-2 text-sm" data-testid="order-pay-instructions">
                {Object.entries(paymentAttempt.payInstructions).map(([key, value]) => (
                  <div key={key} className="flex flex-col gap-1 sm:flex-row sm:justify-between">
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="break-all sm:text-right">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>
      ) : null}

      {isPaidNotYetFulfilled ? (
        <Alert variant="info" data-testid="order-fulfilling-notice">
          <AlertTitle>Your files are being prepared</AlertTitle>
          <AlertDescription>
            Payment was received. Download links appear here, and are also e-mailed, once your files
            are ready — usually within a few minutes.
          </AlertDescription>
        </Alert>
      ) : null}

      {downloads.length > 0 ? (
        <Card data-slot="order-downloads" data-testid="order-downloads">
          <CardHeader>
            <CardTitle as="h2" className="text-lg">
              Your files
            </CardTitle>
            <CardDescription>
              Each link is single-use and can expire; reload this page for a fresh one if a link
              stops working.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border" data-slot="order-download-list">
              {downloads.map((download, index) => (
                <li
                  key={`${download.fileName}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  data-testid="order-download-row"
                >
                  <span className="font-medium break-words">{download.fileName}</span>
                  <Link
                    href={download.url}
                    className="font-medium underline-offset-4 hover:underline"
                    data-testid="order-download-link"
                  >
                    Download
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {credentialEntitlementIds.length > 0 ? (
        <Card data-slot="order-credentials" data-testid="order-credentials">
          <CardHeader>
            <CardTitle as="h2" className="text-lg">
              Privacy credential (test network)
            </CardTitle>
            <CardDescription>
              Optional. A credential lets you prove this purchase later without showing your
              identity. Test network only, so no real value is involved. Your holder secret stays on
              this device; the chain publishes a commitment and, if you prove ownership, a proof
              transaction.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {credentialEntitlementIds.map((entitlementId) => (
              <CredentialPanel
                key={entitlementId}
                storeSlug={slug}
                orderId={orderId}
                entitlementId={entitlementId}
              />
            ))}
          </CardContent>
        </Card>
      ) : null}

      <p className="text-sm text-muted-foreground">
        <Link href={cartPath(slug)} className="underline-offset-4 hover:underline">
          Back to cart
        </Link>
      </p>
    </section>
  );
}
