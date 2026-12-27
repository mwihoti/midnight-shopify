import type { PaymentAccountDto, StoreDto } from '@veilcommerce/shared';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  humanizeStatus,
  statusPillVariants,
} from '@veilcommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { activateAccountAction, disableAccountAction } from './actions';

import { CreatePaymentAccountForm } from '@/components/payment-account-forms';
import { PageHeader } from '@/components/page-header';
import { apiCall } from '@/lib/api/server';
import { PROVIDER_LABELS, isMerchantProviderId } from '@/lib/payments/form';
import {
  PAYMENTS_ERROR_MESSAGES,
  paymentAccountsPath,
  parsePaymentsFlags,
} from '@/lib/payments/routes';
import { loginPath, requireUser } from '@/lib/session';
import { parseStoreIdParam, storeSettingsPath } from '@/lib/stores/routes';
import { canManageStore } from '@/lib/stores/status';

export const metadata: Metadata = { title: 'Payment accounts' };

interface PaymentAccountsPageProps {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const ACCOUNT_STATUS_TONES = {
  pending: 'pending',
  active: 'success',
  disabled: 'neutral',
} as const;

function accountTone(status: string): 'pending' | 'success' | 'neutral' {
  return Object.hasOwn(ACCOUNT_STATUS_TONES, status)
    ? ACCOUNT_STATUS_TONES[status as keyof typeof ACCOUNT_STATUS_TONES]
    : 'neutral';
}

/**
 * Merchant payment accounts (M3 design §4; the API existed since M3, this page closes the
 * "route exists, no UI" item in M6). Reading is open to every store member; creating and the
 * status buttons need a manager role (the API answers 403 otherwise, and the page hides them).
 * Non-custodial by design: an account is a pointer to the MERCHANT's provider account/wallet -
 * the platform never holds funds and the sealed API key is never displayed again (`hasApiKey`).
 */
export default async function PaymentAccountsPage({
  params,
  searchParams,
}: PaymentAccountsPageProps) {
  const storeId = parseStoreIdParam((await params).storeId);
  if (storeId === undefined) notFound();

  await requireUser(paymentAccountsPath(storeId));
  const flags = parsePaymentsFlags(await searchParams);

  const storeResult = await apiCall<StoreDto>(`/v1/stores/${storeId}`);
  if (!storeResult.ok) {
    if (storeResult.status === 404) notFound();
    if (storeResult.status === 401) redirect(loginPath(paymentAccountsPath(storeId)));
    throw new Error(
      `GET /v1/stores/${storeId} failed: ${storeResult.error.code} (status ${storeResult.status}, request ${storeResult.error.requestId})`,
    );
  }
  const store = storeResult.data;
  const canManage = canManageStore(store.role);

  const accountsResult = await apiCall<{ items: PaymentAccountDto[] }>(
    `/v1/stores/${storeId}/payment-accounts`,
  );
  if (!accountsResult.ok) {
    if (accountsResult.status === 401) redirect(loginPath(paymentAccountsPath(storeId)));
    throw new Error(
      `GET /v1/stores/${storeId}/payment-accounts failed: ${accountsResult.error.code} (status ${accountsResult.status}, request ${accountsResult.error.requestId})`,
    );
  }
  const accounts = accountsResult.data.items;

  return (
    <section className="space-y-6" data-slot="payment-accounts" data-store-id={store.id}>
      <PageHeader
        title="Payment accounts"
        breadcrumbs={[
          { href: '/dashboard', label: 'Stores' },
          { href: storeSettingsPath(store.id), label: store.name },
          { label: 'Payments' },
        ]}
        description="Connect where your money should land. Checkout offers a provider as soon as its account is active, and funds settle straight into your account or wallet."
      />

      {flags.created ? (
        <Alert variant="success" data-testid="banner-created">
          <AlertTitle>Payment account added</AlertTitle>
          <AlertDescription>
            It starts as <strong>pending</strong>. Hit Activate when you&apos;re ready for buyers
            to use it.
          </AlertDescription>
        </Alert>
      ) : null}
      {flags.saved ? (
        <Alert variant="success" data-testid="banner-saved">
          <AlertTitle>Saved</AlertTitle>
          <AlertDescription>Your payment account change was saved.</AlertDescription>
        </Alert>
      ) : null}
      {flags.error !== undefined ? (
        <Alert variant="destructive" data-testid="banner-error">
          <AlertTitle>Could not change the account</AlertTitle>
          <AlertDescription>{PAYMENTS_ERROR_MESSAGES[flags.error]}</AlertDescription>
        </Alert>
      ) : null}
      {!canManage ? (
        <Alert variant="info" data-testid="read-only-note">
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>
            You&apos;re a <strong>member</strong> of this workspace. Ask an owner or admin to
            manage payment accounts.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card data-slot="payment-account-list">
            <CardHeader>
              <CardTitle as="h2">Accounts</CardTitle>
              <CardDescription>
                One active account per provider. Disabling pauses it without deleting the key you
                saved.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {accounts.length === 0 ? (
                <p className="text-sm text-muted-foreground" data-testid="payment-accounts-empty">
                  No accounts yet. The <code className="font-mono">fake</code> demo provider works
                  without one; add an account for every real provider you want to offer.
                </p>
              ) : (
                <Table data-testid="payment-accounts-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Provider</TableHead>
                      <TableHead>Account reference</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>API key</TableHead>
                      {canManage ? <TableHead className="text-right">Actions</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {accounts.map((account) => (
                      <TableRow key={account.id} data-account-id={account.id}>
                        <TableCell>
                          {isMerchantProviderId(account.provider)
                            ? PROVIDER_LABELS[account.provider]
                            : account.provider}
                        </TableCell>
                        <TableCell>
                          <code className="break-all font-mono text-xs">
                            {account.externalAccountRef}
                          </code>
                        </TableCell>
                        <TableCell>
                          <span
                            className={cn(
                              statusPillVariants({ tone: accountTone(account.status) }),
                            )}
                            data-testid="account-status"
                          >
                            {humanizeStatus(account.status)}
                          </span>
                        </TableCell>
                        <TableCell>
                          {account.hasApiKey ? (
                            <Badge variant="outline">on file</Badge>
                          ) : (
                            <span className="text-sm text-muted-foreground">none</span>
                          )}
                        </TableCell>
                        {canManage ? (
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-2">
                              {account.status !== 'active' ? (
                                <form action={activateAccountAction}>
                                  <input type="hidden" name="storeId" value={store.id} />
                                  <input type="hidden" name="accountId" value={account.id} />
                                  <Button type="submit" variant="outline" size="sm">
                                    Activate
                                  </Button>
                                </form>
                              ) : null}
                              {account.status !== 'disabled' ? (
                                <form action={disableAccountAction}>
                                  <input type="hidden" name="storeId" value={store.id} />
                                  <input type="hidden" name="accountId" value={account.id} />
                                  <Button type="submit" variant="ghost" size="sm">
                                    Disable
                                  </Button>
                                </form>
                              ) : null}
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {canManage ? (
            <Card data-slot="new-payment-account">
              <CardHeader>
                <CardTitle as="h2">Add a payment account</CardTitle>
                <CardDescription>
              The reference and payout details depend on the provider and are safe to see again.
              An API key, if needed, is encrypted on arrival and never displayed.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <CreatePaymentAccountForm storeId={store.id} />
              </CardContent>
            </Card>
          ) : null}
        </div>

        <Card data-slot="payment-accounts-help">
          <CardHeader>
            <CardTitle as="h2">How payouts work</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              Every invoice names your account or wallet as the payee. There is no platform
              balance and no withdrawal step to wait for.
            </p>
            <p>
              Buyers only see providers with an active account. To swap accounts for the same
              provider, disable the current one first.
            </p>
            <p>
              Real providers stay on sandbox keys until production payments are switched on.
            </p>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
