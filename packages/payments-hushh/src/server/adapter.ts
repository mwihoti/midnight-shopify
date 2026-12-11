// `hushh` PaymentAdapter: "Pay with Hushh — NIGHT on Midnight testnet".
//
// Non-custodial: the merchant owns a Hushh passport (.night name) and claims funds with their own passport
// key; the platform never holds NIGHT or merchant keys. The adapter is stateless: everything a later call
// needs is in the invoice handle (providerInvoiceId) or in `providerData`, which the CALLER persists on
// payment_attempts.provider_data. Idempotency: `rho` is random, so two createInvoice calls with the same
// idempotencyKey produce two different commitments; the caller's unique (store_id, idempotency_key)
// constraint is the dedupe, exactly as for the other adapters (the key is validated, not forwarded: the
// chain has no invoice object to forward it to).
//
// SIMULATION GUARD (plan §13 "label simulations"): a reader that declares itself simulated (the in-process
// SimulatedHushhChain from `./testing`) is refused unless the caller passes `allowSimulation: true` AND the
// process runs with APP_ENV=local; when allowed, the adapter reports `isSimulation: true` + the label.
import type {
  Invoice,
  InvoiceInput,
  InvoiceStatus,
  PaymentAdapter,
  VerifiedEvent,
} from '@veilcommerce/payments';
import { AppError } from '@veilcommerce/shared';

import {
  NIGHT_ASSET,
  NIGHT_DECIMALS,
  bytesToHex,
  fieldToHex,
  midnightNetworkString,
} from '../common/encoding.js';
import {
  HUSHH_PAY_INSTRUCTIONS_VERSION,
  HUSHH_TESTNET_LABEL,
  type HushhPayInstructionsWire,
} from '../common/pay-instructions.js';
import { classifyTip, type TipClassification } from './classify.js';
import { decodeInvoiceHandle, encodeInvoiceHandle, toUnixSeconds } from './invoice-handle.js';
import { HushhLedgerReader, type HushhStateSource, type StateReader } from './ledger-reader.js';
import {
  resolveHushhNetwork,
  type HushhNetworkInput,
  type ResolvedHushhNetwork,
} from './network.js';
import { quoteNight } from './quote.js';
import { expectedCommitment, randomRho, type RandomBytes } from './rho.js';
import { isSimulatedHushhSource } from './simulation.js';

export const HUSHH_PROVIDER_ID = 'hushh' as const;

/** Merchant-side Hushh settings, stored on the payment account (M3 persists them in settlement_config). */
export interface HushhAccountConfig {
  /** `.night` name, `@handle` or email the merchant registered in the night_registry. */
  readonly recipient: string;
  /** NIGHT per 1.00 of the order's pricing currency, canonical decimal string (merchant-configured rate). */
  readonly nightPerCurrencyUnit: string;
  /** Shown to the buyer as payTo.address; defaults to the resolved `.night` name. */
  readonly displayName?: string | undefined;
}

export interface HushhAccountResolver {
  /** Null when the account does not exist or has no Hushh configuration. */
  resolve(accountRef: string): Promise<HushhAccountConfig | null>;
}

/** In-memory resolver for TESTS and local demos. The DB-backed resolver is M3. */
export function createInMemoryHushhAccountResolver(
  accounts: Readonly<Record<string, HushhAccountConfig>>,
): HushhAccountResolver {
  return {
    resolve: async (accountRef) => accounts[accountRef] ?? null,
  };
}

export interface HushhAdapterOptions {
  /** 'undeployed' | 'preprod' | custom {networkId, vault, registry} (our localnet deploy). Never mainnet. */
  readonly network: HushhNetworkInput;
  /** midnight-js PublicDataProvider-compatible StateReader, or an already-built HushhStateSource. */
  readonly reader: StateReader | HushhStateSource;
  readonly accounts: HushhAccountResolver;
  readonly clock?: (() => Date) | undefined;
  readonly random?: RandomBytes | undefined;
  /**
   * Required (true) to accept a reader that declares itself simulated (`SimulatedHushhChain.stateReader`
   * or a HushhStateSource with `simulation: true`). Even then the simulation is refused unless
   * `appEnv` is 'local'. The resulting adapter reports `isSimulation: true`.
   */
  readonly allowSimulation?: boolean | undefined;
  /** Defaults to `process.env.APP_ENV ?? 'local'` (the same default as `@veilcommerce/config`). */
  readonly appEnv?: string | undefined;
  /**
   * Late-deposit grace after `expiresAt` (ms) during which an absent tip is `expired` but not final, so
   * a deposit still proving at expiry is observed (classify.ts). Default DEFAULT_LATE_GRACE_MS (120 s);
   * the `InvoiceWatcher` must use the same value.
   */
  readonly lateGraceMs?: number | undefined;
}

/** Per-read hints for `getInvoice` / `inspectInvoice`; the base PaymentAdapter call passes none. */
export interface HushhInvoiceLookup {
  /**
   * `InvoiceStatus.fetchedAt` of the FIRST poll that saw this tip (`received` defined), as persisted by
   * the caller. Lateness is judged at that instant instead of now, so a settled-on-time invoice re-read
   * after expiry stays `settled`. See classify.ts TIMING POLICY.
   */
  readonly firstObservedAt?: Date | undefined;
}

export interface HushhAdapter extends PaymentAdapter {
  readonly provider: typeof HUSHH_PROVIDER_ID;
  readonly network: ResolvedHushhNetwork;
  /** Set (with `isSimulation: true`) only when the adapter was built over a simulated chain. */
  readonly simulationLabel: string | undefined;
  getInvoice(
    accountRef: string,
    invoiceId: string,
    lookup?: HushhInvoiceLookup,
  ): Promise<InvoiceStatus>;
  /** `getInvoice` plus the raw classification (reason, lateness, claimed flag) for dashboards. */
  inspectInvoice(
    accountRef: string,
    invoiceId: string,
    lookup?: HushhInvoiceLookup,
  ): Promise<{ status: InvoiceStatus; classification: TipClassification }>;
}

function isStateSource(reader: StateReader | HushhStateSource): reader is HushhStateSource {
  return typeof (reader as HushhStateSource).tip === 'function';
}

function defaultAppEnv(): string {
  const env = typeof process === 'undefined' ? undefined : process.env['APP_ENV'];
  return env === undefined || env === '' ? 'local' : env;
}

export function createHushhAdapter(opts: HushhAdapterOptions): HushhAdapter {
  const network = resolveHushhNetwork(opts.network);
  const source: HushhStateSource = isStateSource(opts.reader)
    ? opts.reader
    : new HushhLedgerReader(network, opts.reader);
  if (source.network.networkId !== network.networkId) {
    throw new AppError('VALIDATION_FAILED', 'reader network does not match adapter network');
  }

  // Simulation gate: the marker travels with the reader (SimulatedHushhChain.stateReader) or the source
  // (HushhLedgerReader propagates it; a stub may set `simulation: true` itself).
  const marker = isSimulatedHushhSource(source)
    ? source
    : isSimulatedHushhSource(opts.reader)
      ? opts.reader
      : null;
  const simulated = marker !== null;
  const simulationLabel = marker?.simulationLabel;
  if (simulated) {
    if (opts.allowSimulation !== true) {
      throw new AppError(
        'VALIDATION_FAILED',
        'createHushhAdapter: the reader is a SIMULATED Hushh chain; pass allowSimulation: true (tests and local demos only)',
        { details: { provider: HUSHH_PROVIDER_ID, simulationLabel } },
      );
    }
    const appEnv = opts.appEnv ?? defaultAppEnv();
    if (appEnv !== 'local') {
      throw new AppError(
        'FORBIDDEN',
        `createHushhAdapter: a simulated Hushh chain is only allowed with APP_ENV=local (got "${appEnv}")`,
        { details: { provider: HUSHH_PROVIDER_ID, appEnv, simulationLabel } },
      );
    }
  }

  const clock = opts.clock ?? (() => new Date());
  const random = opts.random;
  const networkString = midnightNetworkString(network.networkId);

  async function createInvoice(input: InvoiceInput, idempotencyKey: string): Promise<Invoice> {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0) {
      throw new AppError('VALIDATION_FAILED', 'idempotencyKey is required');
    }
    const now = clock();
    if (input.expected.asset !== NIGHT_ASSET) {
      throw new AppError('VALIDATION_FAILED', 'hushh settles NIGHT only', {
        details: { field: 'expected.asset' },
      });
    }
    if (input.expected.decimals !== NIGHT_DECIMALS) {
      throw new AppError('VALIDATION_FAILED', 'NIGHT has 6 decimals', {
        details: { field: 'expected.decimals' },
      });
    }
    if (input.expected.network !== networkString) {
      throw new AppError('VALIDATION_FAILED', `expected.network must be ${networkString}`, {
        details: { field: 'expected.network' },
      });
    }
    const expiresAtUnix = toUnixSeconds(input.expiresAt);
    const expiresAt = new Date(expiresAtUnix * 1000);
    if (expiresAt.getTime() <= now.getTime()) {
      throw new AppError('VALIDATION_FAILED', 'expiresAt must be in the future', {
        details: { field: 'expiresAt' },
      });
    }

    const account = await opts.accounts.resolve(input.accountRef);
    if (account === null) {
      throw new AppError('PAYMENT_RECIPIENT_UNRESOLVED', undefined, {
        details: { provider: HUSHH_PROVIDER_ID, reason: 'account_not_configured' },
      });
    }

    // The adapter always quotes from the order price with the merchant's rate. A caller-supplied
    // non-zero amount must agree (defence against stale or forged amounts); 0n means "quote for me".
    const quote = quoteNight({
      priceAmountMinor: input.priceAmountMinor,
      priceCurrency: input.priceCurrency,
      nightPerCurrencyUnit: account.nightPerCurrencyUnit,
    });
    if (
      input.expected.amountBaseUnits !== 0n &&
      input.expected.amountBaseUnits !== quote.amountBaseUnits
    ) {
      throw new AppError('VALIDATION_FAILED', 'expected.amountBaseUnits disagrees with the quote', {
        details: {
          field: 'expected.amountBaseUnits',
          quotedAmountBaseUnits: quote.amountBaseUnits.toString(),
        },
      });
    }
    const amount = quote.amountBaseUnits;

    const record = await source.resolveRecipient(account.recipient);
    if (record === null) {
      throw new AppError('PAYMENT_RECIPIENT_UNRESOLVED', undefined, {
        details: { provider: HUSHH_PROVIDER_ID, reason: 'not_in_registry' },
      });
    }

    const rho = randomRho(random);
    const commitment = expectedCommitment(record.tipPk, rho);
    const commitmentHex = fieldToHex(commitment);
    const rhoHex = fieldToHex(rho);
    const merchantTipPk = fieldToHex(record.tipPk);
    const merchantBoxPkHex = bytesToHex(record.boxPk);
    const merchantName = account.displayName ?? `${record.name}.night`;
    const providerInvoiceId = encodeInvoiceHandle({
      commitment,
      amountBaseUnits: amount,
      expiresAt: expiresAtUnix,
    });

    const payInstructions: HushhPayInstructionsWire = {
      version: HUSHH_PAY_INSTRUCTIONS_VERSION,
      networkId: network.networkId,
      vaultAddress: network.vault,
      registryAddress: network.registry,
      commitmentHex,
      rhoHex,
      amountBaseUnits: amount.toString(),
      asset: NIGHT_ASSET,
      decimals: String(NIGHT_DECIMALS),
      merchantTipPk,
      merchantBoxPkHex,
      merchantName,
      expiresAt: expiresAt.toISOString(),
      label: HUSHH_TESTNET_LABEL,
    };

    return {
      provider: HUSHH_PROVIDER_ID,
      accountRef: input.accountRef,
      providerInvoiceId,
      paymentAttemptId: input.paymentAttemptId,
      expected: {
        asset: NIGHT_ASSET,
        network: networkString,
        amountBaseUnits: amount,
        decimals: NIGHT_DECIMALS,
      },
      expiresAt,
      hostedUrl: undefined,
      payTo: {
        address: merchantName,
        asset: NIGHT_ASSET,
        network: networkString,
        amountBaseUnits: amount,
      },
      state: 'created',
      createdAt: now,
      payInstructions,
      providerData: {
        rhoHex,
        commitmentHex,
        amountBaseUnits: amount.toString(),
        merchantTipPk,
        merchantBoxPkHex,
        merchantRecipient: account.recipient,
        merchantName: record.name,
        registryAddress: network.registry,
        vaultAddress: network.vault,
        networkId: network.networkId,
        expiresAt: expiresAt.toISOString(),
      },
    };
  }

  async function verifyWebhook(): Promise<VerifiedEvent> {
    throw new AppError('PAYMENT_WEBHOOKS_UNSUPPORTED', undefined, {
      details: { provider: HUSHH_PROVIDER_ID },
    });
  }

  async function inspectInvoice(
    accountRef: string,
    invoiceId: string,
    lookup?: HushhInvoiceLookup,
  ) {
    const handle = decodeInvoiceHandle(invoiceId);
    if (
      lookup?.firstObservedAt !== undefined &&
      !Number.isFinite(lookup.firstObservedAt.getTime())
    ) {
      throw new AppError('VALIDATION_FAILED', 'firstObservedAt must be a valid Date', {
        details: { field: 'firstObservedAt' },
      });
    }
    const tip = await source.tip(handle.commitment);
    const fetchedAt = clock();
    const classification = classifyTip({
      tip,
      expectedAmount: handle.amountBaseUnits,
      expiresAt: handle.expiresAt,
      now: fetchedAt,
      firstObservedAt: lookup?.firstObservedAt,
      lateGraceMs: opts.lateGraceMs,
    });
    const status: InvoiceStatus = {
      provider: HUSHH_PROVIDER_ID,
      accountRef,
      providerInvoiceId: invoiceId,
      state: classification.state,
      expected: {
        asset: NIGHT_ASSET,
        network: networkString,
        amountBaseUnits: handle.amountBaseUnits,
        decimals: NIGHT_DECIMALS,
      },
      received:
        tip === null
          ? undefined
          : {
              asset: NIGHT_ASSET,
              network: networkString,
              amountBaseUnits: tip.amount,
              decimals: NIGHT_DECIMALS,
            },
      confirmations: undefined,
      final: classification.final,
      settlementRefs: tip === null ? undefined : [handle.commitmentHex],
      expiresAt: handle.expiresAt,
      fetchedAt,
    };
    return { status, classification };
  }

  return {
    provider: HUSHH_PROVIDER_ID,
    isSimulation: simulated,
    simulationLabel,
    network,
    createInvoice,
    verifyWebhook,
    getInvoice: async (accountRef, invoiceId, lookup) =>
      (await inspectInvoice(accountRef, invoiceId, lookup)).status,
    inspectInvoice,
  };
}
