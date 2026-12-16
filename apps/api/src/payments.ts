/**
 * Environment -> payment adapter, the one `resolvePaymentAdapter()` call site in the API (M3
 * design, docs/M3_DESIGN.md), mirroring `apps/api/src/storage.ts`'s `resolveApiStorage` shape:
 *
 * 1. **Never throws.** A misconfigured provider becomes `{ configured: false, reason }` naming the
 *    unset variable, exactly like `ApiStorage`'s `UnconfiguredStorage` - only the dependent route
 *    (checkout / webhook / reconciliation) answers `503`, never a boot-time failure.
 * 2. **`fake` needs no `payment_accounts` row** (`payment_attempts.payment_account_id` is "null
 *    only for the labelled fake simulation adapter, which has no merchant account" -
 *    `packages/db/src/schema/commerce.ts`); every other provider does, resolved by the caller via
 *    `paymentAccountsRepository.getActiveForProviderService` and passed in as `account`.
 * 3. **`hushh` is multi-tenant by construction** (`createHushhAdapter`'s own `HushhAccountResolver`
 *    abstraction, ADR-0009): one adapter instance serves every store's Hushh account, resolved per
 *    call by `accountRef`. `createDbHushhAccountResolver` is the DB-backed resolver ADR-0009
 *    flagged as M3 follow-up work - it reads `payment_accounts.settlement_config`, never a secret.
 * 4. **`request-network` / `onchain-watcher` are single-account adapters**: one instance is built
 *    per resolved `payment_accounts` row, with that account's unsealed secret and settlement
 *    config baked in at construction (see each adapter's own file header).
 *
 * OWNER-BLOCKED (docs/M3_REPORT.md): `request-network`, `onchain-watcher` and `hushh` have never
 * been exercised against a live API / RPC / indexer in this environment - see each adapter's file
 * header and ADR-0007 / ADR-0009's "Required confirmations".
 */
import type { ApiEnv } from '@veilcommerce/config';
import {
  type DbHandle,
  type PaymentAccountRow,
  paymentAccountsRepository,
  withServiceScope,
} from '@veilcommerce/db';
import {
  createFakeAdapter,
  createOnchainWatcherAdapter,
  createRequestNetworkAdapter,
  fetchRequestNetworkTransport,
  type PaymentAdapter,
  type PaymentProviderId,
} from '@veilcommerce/payments';
import {
  createHushhAdapter,
  createIndexerStateReader,
  HushhLedgerReader,
  hushhNetworkFromEnv,
  type HushhAccountConfig,
  type HushhAccountResolver,
} from '@veilcommerce/payments-hushh/server';
import {
  AppError,
  hushhSettlementConfigSchema,
  onchainWatcherSettlementConfigSchema,
  openSecret,
  requestNetworkSettlementConfigSchema,
} from '@veilcommerce/shared';

import { createJsonRpcTransferSource } from './onchain-watcher-rpc.js';

export interface ConfiguredPaymentAdapter {
  readonly configured: true;
  readonly adapter: PaymentAdapter;
}

export interface UnconfiguredPaymentAdapter {
  readonly configured: false;
  readonly provider: PaymentProviderId;
  /** Non-secret explanation naming the variable(s) to set. Never a key, URL or token. */
  readonly reason: string;
}

export type ApiPaymentAdapter = ConfiguredPaymentAdapter | UnconfiguredPaymentAdapter;

function unconfigured(provider: PaymentProviderId, reason: string): UnconfiguredPaymentAdapter {
  return { configured: false, provider, reason };
}

function configured(adapter: PaymentAdapter): ConfiguredPaymentAdapter {
  return { configured: true, adapter };
}

/** `503 UPSTREAM_UNAVAILABLE` naming the configuration, mirroring `storageUnavailable`. */
export function paymentAdapterUnavailable(result: UnconfiguredPaymentAdapter): AppError {
  return new AppError(
    'UPSTREAM_UNAVAILABLE',
    `payment provider "${result.provider}" is not configured: ${result.reason}`,
    { details: { reason: 'payment_adapter_not_configured', provider: result.provider } },
  );
}

/** The configured adapter, or the `503` of {@link paymentAdapterUnavailable}. */
export function requirePaymentAdapter(result: ApiPaymentAdapter): PaymentAdapter {
  if (!result.configured) throw paymentAdapterUnavailable(result);
  return result.adapter;
}

/**
 * DB-backed `HushhAccountResolver` (ADR-0009 M3 follow-up). Opens its own service-role transaction
 * per call - `createHushhAdapter` calls `resolve` from inside `createInvoice`, which has no
 * transaction of its own to join (the checkout route's own `withServiceScope` wraps the order/
 * payment-attempt writes, not the adapter's read of the merchant's settlement config).
 */
export function createDbHushhAccountResolver(db: DbHandle): HushhAccountResolver {
  return {
    async resolve(accountRef) {
      return withServiceScope(db, async (scope) => {
        const account = await paymentAccountsRepository.getByProviderAndExternalRef(
          scope,
          'hushh',
          accountRef,
        );
        if (!account || account.status !== 'active') return null;
        const parsed = hushhSettlementConfigSchema.safeParse(account.settlementConfig);
        if (!parsed.success) return null;
        return parsed.data satisfies HushhAccountConfig;
      });
    },
  };
}

export interface ResolvePaymentAdapterOptions {
  env: ApiEnv;
  db: DbHandle;
  /** The store's ACTIVE `payment_accounts` row for this provider; null for `fake` (needs none). */
  account: PaymentAccountRow | null;
  clock?: (() => Date) | undefined;
  fetchImpl?: typeof fetch | undefined;
}

function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return 'payment adapter could not be configured';
}

/**
 * Build the adapter for one checkout / webhook / reconciliation call. Never throws: a
 * misconfiguration becomes `configured: false` (see file header).
 */
export function resolvePaymentAdapter(
  provider: PaymentProviderId,
  options: ResolvePaymentAdapterOptions,
): ApiPaymentAdapter {
  try {
    switch (provider) {
      case 'fake': {
        if (!options.env.PAYMENT_WEBHOOK_SECRET) {
          return unconfigured(provider, 'PAYMENT_WEBHOOK_SECRET is not set');
        }
        return configured(
          createFakeAdapter({
            webhookSecret: options.env.PAYMENT_WEBHOOK_SECRET,
            appEnv: options.env.APP_ENV,
            nodeEnv: options.env.NODE_ENV,
            clock: options.clock,
          }),
        );
      }
      case 'hushh': {
        const network = hushhNetworkFromEnv(options.env);
        const reader = new HushhLedgerReader(
          network,
          createIndexerStateReader({
            queryURL: options.env.HUSHH_INDEXER_URL,
            subscriptionURL: options.env.HUSHH_INDEXER_WS_URL,
          }),
        );
        return configured(
          createHushhAdapter({
            network,
            reader,
            accounts: createDbHushhAccountResolver(options.db),
            appEnv: options.env.APP_ENV,
          }),
        );
      }
      case 'request-network': {
        if (!options.account) {
          return unconfigured(provider, 'no active payment account for this store');
        }
        const settlement = requestNetworkSettlementConfigSchema.safeParse(
          options.account.settlementConfig,
        );
        if (!settlement.success) {
          return unconfigured(provider, 'payment account settlementConfig is missing payeeAddress');
        }
        if (!options.env.SECRET_ENCRYPTION_KEY) {
          return unconfigured(provider, 'SECRET_ENCRYPTION_KEY is not set');
        }
        if (!options.account.secretRef) {
          return unconfigured(provider, 'payment account has no sealed webhook secret');
        }
        const webhookSecret = openSecret(
          options.account.secretRef,
          options.env.SECRET_ENCRYPTION_KEY,
        );
        return configured(
          createRequestNetworkAdapter({
            accountRef: options.account.externalAccountRef,
            payeeAddress: settlement.data.payeeAddress,
            webhookSecret,
            chainId: options.env.REQUEST_NETWORK_CHAIN_ID,
            transport: fetchRequestNetworkTransport(
              options.env.REQUEST_NETWORK_API_BASE_URL,
              options.fetchImpl,
            ),
            clock: options.clock,
          }),
        );
      }
      case 'onchain-watcher': {
        if (!options.account) {
          return unconfigured(provider, 'no active payment account for this store');
        }
        const settlement = onchainWatcherSettlementConfigSchema.safeParse(
          options.account.settlementConfig,
        );
        if (!settlement.success) {
          return unconfigured(provider, 'payment account settlementConfig is missing payeeAddress');
        }
        if (!options.env.ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS) {
          return unconfigured(provider, 'ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS is not set');
        }
        const rpcUrls = (options.env.ONCHAIN_WATCHER_RPC_URLS ?? '')
          .split(',')
          .map((url) => url.trim())
          .filter((url) => url.length > 0);
        if (rpcUrls.length < 2) {
          return unconfigured(
            provider,
            'ONCHAIN_WATCHER_RPC_URLS needs at least two comma-separated endpoints',
          );
        }
        return configured(
          createOnchainWatcherAdapter({
            accountRef: options.account.externalAccountRef,
            payeeAddress: settlement.data.payeeAddress,
            chainId: options.env.ONCHAIN_WATCHER_CHAIN_ID,
            confirmations: options.env.ONCHAIN_WATCHER_CONFIRMATIONS,
            rpcSources: rpcUrls.map((url, index) =>
              createJsonRpcTransferSource({
                label: `rpc-${index}`,
                rpcUrl: url,
                usdcContractAddress: options.env.ONCHAIN_WATCHER_USDC_CONTRACT_ADDRESS as string,
                fetchImpl: options.fetchImpl,
              }),
            ),
            clock: options.clock,
          }),
        );
      }
      case 'coinbase':
      case 'btcpay':
        return unconfigured(provider, `${provider} is not implemented`);
    }
  } catch (error) {
    return unconfigured(provider, reasonOf(error));
  }
}
