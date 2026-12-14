import type { StoreDto } from '@veilcommerce/shared';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { StoreSettingsForm } from '@/components/store-forms';
import { StoreStatusActions } from '@/components/store-status-actions';
import { StoreStatusPill } from '@/components/store-status-pill';
import { apiCall } from '@/lib/api/server';
import { getPublicEnv } from '@/lib/public-env';
import { loginPath, requireUser } from '@/lib/session';
import { storePath } from '@/lib/site';
import { currencyLabel } from '@/lib/stores/currencies';
import { canEditSlug } from '@/lib/stores/form';
import {
  SETTINGS_ERROR_MESSAGES,
  parseSettingsFlags,
  parseStoreIdParam,
  publicStoreUrl,
  storeSettingsPath,
} from '@/lib/stores/routes';
import { STORE_STATUS_DESCRIPTIONS, canManageStore, isPublished } from '@/lib/stores/status';

export const metadata: Metadata = { title: 'Store settings' };

interface StoreSettingsPageProps {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Store settings (M1 design §5.2). The id must be a UUID and `GET /v1/stores/:id` must answer
 * 200, otherwise `notFound()`: a store of another tenant is a 404 at the API (RLS hides the row),
 * so this page cannot leak that it exists. Owners and admins edit; a `member` sees the form
 * read-only with a note. Banners come from one-shot query flags set by the redirects of the
 * server actions (`?created=1`, `?saved=1`, `?error=<code>`).
 */
export default async function StoreSettingsPage({ params, searchParams }: StoreSettingsPageProps) {
  const storeId = parseStoreIdParam((await params).storeId);
  if (storeId === undefined) notFound();

  await requireUser(storeSettingsPath(storeId));
  const flags = parseSettingsFlags(await searchParams);

  const result = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!result.ok) {
    if (result.status === 404) notFound();
    if (result.status === 401) redirect(loginPath(storeSettingsPath(storeId)));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${result.error.code} (status ${result.status}, request ${result.error.requestId})`,
    );
  }
  const store = result.data;
  const canManage = canManageStore(store.role);
  const published = isPublished(store);
  const publicUrl = publicStoreUrl(getPublicEnv().NEXT_PUBLIC_APP_BASE_URL, store.slug);

  return (
    <section className="space-y-6" data-slot="store-settings" data-store-id={store.id}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">
            <Link href="/dashboard" className="underline-offset-4 hover:underline">
              Stores
            </Link>{' '}
            / Settings
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{store.name}</h1>
            <StoreStatusPill status={store.status} />
            <Badge variant="outline" className="capitalize" data-testid="store-role">
              your role: {store.role}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">{STORE_STATUS_DESCRIPTIONS[store.status]}</p>
        </div>
        {published ? (
          <Button asChild variant="outline">
            <Link href={storePath(store.slug)}>View storefront</Link>
          </Button>
        ) : null}
      </div>

      {flags.created ? (
        <Alert variant="success" data-testid="banner-created">
          <AlertTitle>Store created</AlertTitle>
          <AlertDescription>
            It is a draft: only members of your organisation can see it. Add a description and a
            support contact, then publish it from the status section below.
          </AlertDescription>
        </Alert>
      ) : null}
      {flags.saved ? (
        <Alert variant="success" data-testid="banner-saved">
          <AlertTitle>Saved</AlertTitle>
          <AlertDescription>The store was updated.</AlertDescription>
        </Alert>
      ) : null}
      {flags.error !== undefined ? (
        <Alert variant="destructive" data-testid="banner-error">
          <AlertTitle>Could not change the status</AlertTitle>
          <AlertDescription>{SETTINGS_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      ) : null}
      {!canManage ? (
        <Alert variant="info" data-testid="read-only-note">
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>
            Your role in this organisation is <strong>member</strong>. Only owners and admins can
            change settings or publish; the API refuses other changes (403). Roster management
            arrives in a later milestone.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle as="h2">Settings</CardTitle>
            <CardDescription>
              Name, description, support contact and accent colour. Prices are in{' '}
              {currencyLabel(store.currency)}; the currency is fixed at creation in M1.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StoreSettingsForm
              store={store}
              canManage={canManage}
              slugEditable={canEditSlug(store)}
            />
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card data-slot="store-public-address">
            <CardHeader>
              <CardTitle as="h2">Public address</CardTitle>
              <CardDescription>
                {published
                  ? 'Live. This is also the canonical URL of the storefront.'
                  : 'Not public yet. Visitors get a 404 until the store is published.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <code
                className="block break-all rounded-md bg-muted px-2 py-1 font-mono text-xs"
                data-testid="public-url"
              >
                {publicUrl}
              </code>
              {published ? (
                <p>
                  <Link
                    href={storePath(store.slug)}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    View storefront
                  </Link>
                </p>
              ) : null}
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted-foreground">
                <dt>Published</dt>
                <dd data-testid="published-at">
                  {store.publishedAt === null
                    ? 'never'
                    : new Date(store.publishedAt).toISOString().replace('T', ' ').slice(0, 16) +
                      ' UTC'}
                </dd>
                <dt>Created</dt>
                <dd>{store.createdAt.slice(0, 10)}</dd>
                <dt>Updated</dt>
                <dd>{store.updatedAt.slice(0, 10)}</dd>
              </dl>
            </CardContent>
          </Card>

          <Card data-slot="store-status">
            <CardHeader>
              <CardTitle as="h2">Status</CardTitle>
              <CardDescription>
                Each button posts one change through its own action. Only a published store answers
                at its public address.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {canManage ? (
                <StoreStatusActions store={store} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Publishing and archiving are reserved for owners and admins.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </section>
  );
}
