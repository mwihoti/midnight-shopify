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
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          <Link href="/dashboard" className="underline-offset-4 hover:underline">
            Stores
          </Link>{' '}
          /{' '}
          <Link href={storeSettingsPath(store.id)} className="underline-offset-4 hover:underline">
            {store.name}
          </Link>{' '}
          / Payments
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Payment accounts</h1>
        <p className="text-sm text-muted-foreground">
          Checkout offers a provider once this store has an <strong>active</strong> account for it.
          Funds settle directly into your own provider account or wallet; the platform never holds
          them.
        </p>
      </div>

      {flags.created ? (
        <Alert variant="success" data-testid="banner-created">
          <AlertTitle>Payment account added</AlertTitle>
          <AlertDescription>
            It starts as <strong>pending</strong>: checkout ignores it until you activate it below.
          </AlertDescription>
        </Alert>
      ) : null}
      {flags.saved ? (
        <Alert variant="success" data-testid="banner-saved">
          <AlertTitle>Saved</AlertTitle>
          <AlertDescription>The payment account was updated.</AlertDescription>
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
            Your role in this organisation is <strong>member</strong>. Only owners and admins can
            manage payment accounts; the API refuses other changes (403).
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card data-slot="payment-account-list">
            <CardHeader>
              <CardTitle as="h2">Accounts</CardTitle>
              <CardDescription>
                One active account per provider. Disabling keeps the row (and its sealed key);
                nothing is deleted.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {accounts.length === 0 ? (
                <p className="text-sm text-muted-foreground" data-testid="payment-accounts-empty">
                  No payment accounts yet. The <code className="font-mono">fake</code> development
                  provider needs none; every real provider does.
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
                  The account reference and settlement details are provider-specific and never
                  secret; an API key, when a provider needs one, is sealed on arrival and never
                  shown again.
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
              VeilCommerce is non-custodial: every invoice names YOUR account or wallet as the
              payee. There is no platform balance and no withdrawal step.
            </p>
            <p>
              A buyer at checkout only sees providers with an active account. Activating a second
              account for the same provider is refused until the first is disabled.
            </p>
            <p>
              Real providers are exercised against sandboxes only until production payments are
              approved (<code className="font-mono">ALLOW_PRODUCTION_PAYMENTS</code> stays false).
            </p>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
