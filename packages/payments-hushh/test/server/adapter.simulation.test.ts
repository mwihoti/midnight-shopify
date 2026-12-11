// SIMULATION: the real `hushh` adapter against the real compiled vault + registry modules (our Compact
// 0.36.1 build) running in-process. No node, indexer, prover or docker; effects recorded, not settled.
import type { InvoiceInput } from '@veilcommerce/payments';
import { isAppError } from '@veilcommerce/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { randomBytes32 } from '../../vendor/hushh-sdk/src/hex.js';
import { deriveKeys } from '../../vendor/hushh-sdk/src/keys.js';
import { commitmentHex, scanInbox, type SealedNote } from '../../vendor/hushh-sdk/src/notes.js';
import { buildDepositCall, parsePayInstructions } from '../../src/client/index.js';
import { bytesToHex, fieldToHex, hexToField } from '../../src/common/encoding.js';
import {
  DEFAULT_LATE_GRACE_MS,
  HUSHH_TESTNET_LABEL,
  HushhLedgerReader,
  SIMULATED_HUSHH_LABEL,
  createHushhAdapter,
  createInMemoryHushhAccountResolver,
  decodeInvoiceHandle,
  type HushhAdapter,
  type HushhAdapterOptions,
} from '../../src/server/index.js';
import { SimulatedHushhChain } from '../../src/server/simulated-reader.js';

const MERCHANT_MASTER = randomBytes32();
const merchant = deriveKeys(MERCHANT_MASTER);
const other = deriveKeys(randomBytes32());
const MERCHANT_WALLET = new Uint8Array(32).fill(0x4d);

const T0 = new Date('2030-01-01T00:00:00Z');
const TTL_MS = 30 * 60 * 1000;

let chain: SimulatedHushhChain;
let adapter: HushhAdapter;
let nowMs: number;
const clock = () => new Date(nowMs);

function input(overrides: Partial<InvoiceInput> = {}): InvoiceInput {
  return {
    accountRef: 'acct_shop',
    orderId: '11111111-1111-4111-8111-111111111111',
    paymentAttemptId: '22222222-2222-4222-8222-222222222222',
    priceCurrency: 'USD',
    priceAmountMinor: 1999n, // $19.99
    expected: { asset: 'NIGHT', network: 'midnight-undeployed', amountBaseUnits: 0n, decimals: 6 },
    expiresAt: new Date(T0.getTime() + TTL_MS),
    returnUrl: 'https://shop.example/return',
    cancelUrl: 'https://shop.example/cancel',
    description: 'order',
    ...overrides,
  };
}

const EXPECTED_AMOUNT = 39_980_000n; // $19.99 * 2 NIGHT/USD

function adapterOptions(overrides: Partial<HushhAdapterOptions> = {}): HushhAdapterOptions {
  return {
    network: chain.network,
    reader: chain.stateReader,
    accounts: createInMemoryHushhAccountResolver({
      acct_shop: { recipient: 'shop.night', nightPerCurrencyUnit: '2', displayName: 'The Shop' },
      acct_handle: { recipient: '@shop', nightPerCurrencyUnit: '0.5' },
      acct_ghost: { recipient: 'ghost.night', nightPerCurrencyUnit: '1' },
    }),
    clock,
    // The simulated chain is refused without this; tests are the one legitimate place for it.
    allowSimulation: true,
    appEnv: 'local',
    ...overrides,
  };
}

beforeEach(async () => {
  nowMs = T0.getTime();
  chain = await SimulatedHushhChain.create();
  await chain.registerName('shop', merchant);
  await chain.registerName('someone-else', other);
  adapter = createHushhAdapter(adapterOptions());
});

async function buyerPays(
  instructions: Record<string, string>,
  mutate: (d: { commitment: bigint; amount: bigint; ct: SealedNote }) => void = () => {},
) {
  const ins = parsePayInstructions(instructions);
  const call = buildDepositCall(ins, { now: clock() });
  mutate(call);
  await chain.deposit(call);
  return call;
}

describe('createHushhAdapter', () => {
  it('is the hushh provider on the chosen network and LABELS the simulated chain it was given', () => {
    expect(adapter.provider).toBe('hushh');
    expect(adapter.isSimulation).toBe(true);
    expect(adapter.simulationLabel).toBe(SIMULATED_HUSHH_LABEL);
    expect(adapter.network).toEqual(chain.network);
  });

  it('refuses the simulated chain without allowSimulation: true (the marker rides on the reader)', () => {
    expect(() => createHushhAdapter(adapterOptions({ allowSimulation: undefined }))).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        message: expect.stringMatching(/SIMULATED/),
      }),
    );
    expect(() => createHushhAdapter(adapterOptions({ allowSimulation: false }))).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    );
    // ... and on a HushhLedgerReader built over it (the marker is propagated, not lost).
    const over = new HushhLedgerReader(chain.network, chain.stateReader);
    expect(over.simulation).toBe(true);
    expect(() =>
      createHushhAdapter(adapterOptions({ reader: over, allowSimulation: undefined })),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(createHushhAdapter(adapterOptions({ reader: over })).isSimulation).toBe(true);
  });

  it.each(['sandbox', 'production', 'staging'])(
    'refuses the simulated chain even when allowed if APP_ENV is %s',
    (appEnv) => {
      expect(() => createHushhAdapter(adapterOptions({ appEnv }))).toThrow(
        expect.objectContaining({
          code: 'FORBIDDEN',
          message: expect.stringMatching(/APP_ENV=local/),
        }),
      );
    },
  );

  it('reads APP_ENV from the process when appEnv is not given (unset means local)', () => {
    const saved = process.env['APP_ENV'];
    try {
      delete process.env['APP_ENV'];
      expect(createHushhAdapter(adapterOptions({ appEnv: undefined })).isSimulation).toBe(true);
      process.env['APP_ENV'] = 'production';
      expect(() => createHushhAdapter(adapterOptions({ appEnv: undefined }))).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN' }),
      );
    } finally {
      if (saved === undefined) delete process.env['APP_ENV'];
      else process.env['APP_ENV'] = saved;
    }
  });

  it('reports isSimulation=false for an unmarked (real-chain shaped) source', () => {
    const real = createHushhAdapter(
      adapterOptions({
        reader: {
          network: chain.network,
          resolveRecipient: async () => null,
          tip: async () => null,
        },
        allowSimulation: undefined,
        appEnv: 'production',
      }),
    );
    expect(real.isSimulation).toBe(false);
    expect(real.simulationLabel).toBeUndefined();
  });

  it('refuses mainnet and a reader on another network', async () => {
    expect(() =>
      createHushhAdapter({
        network: { networkId: 'mainnet', vault: 'a'.repeat(64), registry: 'b'.repeat(64) },
        reader: chain.stateReader,
        accounts: createInMemoryHushhAccountResolver({}),
      }),
    ).toThrow(/mainnet/);
    expect(() =>
      createHushhAdapter({
        network: 'preprod',
        reader: {
          network: chain.network,
          resolveRecipient: async () => null,
          tip: async () => null,
        },
        accounts: createInMemoryHushhAccountResolver({}),
      }),
    ).toThrow(/network/);
  });
});

describe('createInvoice', () => {
  it('quotes from the price, resolves the merchant passport and returns instructions + providerData', async () => {
    const inv = await adapter.createInvoice(input(), 'idem-1');
    expect(inv.provider).toBe('hushh');
    expect(inv.state).toBe('created');
    expect(inv.expected).toEqual({
      asset: 'NIGHT',
      network: 'midnight-undeployed',
      amountBaseUnits: EXPECTED_AMOUNT,
      decimals: 6,
    });
    expect(inv.payTo).toEqual({
      address: 'The Shop',
      asset: 'NIGHT',
      network: 'midnight-undeployed',
      amountBaseUnits: EXPECTED_AMOUNT,
    });
    expect(inv.hostedUrl).toBeUndefined();
    expect(inv.expiresAt.toISOString()).toBe('2030-01-01T00:30:00.000Z');
    expect(inv.createdAt).toEqual(T0);

    const handle = decodeInvoiceHandle(inv.providerInvoiceId);
    expect(handle.amountBaseUnits).toBe(EXPECTED_AMOUNT);
    expect(handle.expiresAt).toEqual(inv.expiresAt);

    const pi = inv.payInstructions!;
    expect(Object.keys(pi).sort()).toEqual(
      [
        'amountBaseUnits',
        'asset',
        'commitmentHex',
        'decimals',
        'expiresAt',
        'label',
        'merchantBoxPkHex',
        'merchantName',
        'merchantTipPk',
        'networkId',
        'registryAddress',
        'rhoHex',
        'vaultAddress',
        'version',
      ].sort(),
    );
    expect(pi.label).toBe(HUSHH_TESTNET_LABEL);
    expect(pi.networkId).toBe('undeployed');
    expect(pi.vaultAddress).toBe(chain.network.vault);
    expect(pi.registryAddress).toBe(chain.network.registry);
    expect(pi.merchantTipPk).toBe(fieldToHex(merchant.tipPk));
    expect(pi.merchantBoxPkHex).toBe(bytesToHex(merchant.boxPublicKey));
    expect(pi.commitmentHex).toBe(handle.commitmentHex);
    expect(pi.amountBaseUnits).toBe(EXPECTED_AMOUNT.toString());
    for (const v of Object.values(pi)) expect(typeof v).toBe('string');

    const pd = inv.providerData!;
    expect(pd.rhoHex).toBe(pi.rhoHex);
    expect(pd.merchantRecipient).toBe('shop.night');
    expect(pd.merchantName).toBe('shop');
    expect(pd.vaultAddress).toBe(chain.network.vault);
    expect(pd.registryAddress).toBe(chain.network.registry);
    // The handle never carries rho; providerData does.
    expect(inv.providerInvoiceId).not.toContain(pi.rhoHex);
  });

  it('draws a fresh random rho per call (idempotency is the caller unique key)', async () => {
    const a = await adapter.createInvoice(input(), 'same-key');
    const b = await adapter.createInvoice(input(), 'same-key');
    expect(a.providerInvoiceId).not.toBe(b.providerInvoiceId);
    expect(a.providerData!.rhoHex).not.toBe(b.providerData!.rhoHex);
    await expect(adapter.createInvoice(input(), '')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('accepts a matching caller amount and rejects a disagreeing one', async () => {
    const ok = await adapter.createInvoice(
      input({ expected: { ...input().expected, amountBaseUnits: EXPECTED_AMOUNT } }),
      'k',
    );
    expect(ok.expected.amountBaseUnits).toBe(EXPECTED_AMOUNT);
    await expect(
      adapter.createInvoice(
        input({ expected: { ...input().expected, amountBaseUnits: EXPECTED_AMOUNT - 1n } }),
        'k',
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it.each([
    ['asset', { asset: 'USDC' }],
    ['decimals', { decimals: 8 }],
    ['network', { network: 'midnight-preprod' }],
  ])('rejects a wrong expected.%s', async (_f, patch) => {
    await expect(
      adapter.createInvoice(input({ expected: { ...input().expected, ...patch } }), 'k'),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('rejects an expiry in the past or at now', async () => {
    await expect(adapter.createInvoice(input({ expiresAt: T0 }), 'k')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('throws PAYMENT_RECIPIENT_UNRESOLVED for unknown accounts and unregistered names', async () => {
    await expect(adapter.createInvoice(input({ accountRef: 'nope' }), 'k')).rejects.toMatchObject({
      code: 'PAYMENT_RECIPIENT_UNRESOLVED',
    });
    await expect(
      adapter.createInvoice(input({ accountRef: 'acct_ghost' }), 'k'),
    ).rejects.toMatchObject({ code: 'PAYMENT_RECIPIENT_UNRESOLVED' });
  });

  it('resolves an @handle recipient to the .night name and defaults the display name', async () => {
    const inv = await adapter.createInvoice(input({ accountRef: 'acct_handle' }), 'k');
    expect(inv.payTo!.address).toBe('shop.night');
    expect(inv.expected.amountBaseUnits).toBe(9_995_000n); // $19.99 * 0.5
  });
});

describe('verifyWebhook', () => {
  it('always rejects with PAYMENT_WEBHOOKS_UNSUPPORTED', async () => {
    await expect(adapter.verifyWebhook(new Uint8Array(), {}, 'acct_shop')).rejects.toSatisfy(
      (e: unknown) =>
        isAppError(e) && e.code === 'PAYMENT_WEBHOOKS_UNSUPPORTED' && e.httpStatus === 405,
    );
  });
});

describe('getInvoice against the simulated chain', () => {
  it('pending -> expired when nobody pays', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    const pending = await adapter.getInvoice('acct_shop', inv.providerInvoiceId);
    expect(pending).toMatchObject({ state: 'pending', final: false, received: undefined });
    expect(pending.settlementRefs).toBeUndefined();
    nowMs += TTL_MS - 1;
    expect((await adapter.getInvoice('acct_shop', inv.providerInvoiceId)).state).toBe('pending');
    nowMs += 1;
    // At expiry: expired, but a deposit still proving may land -> not final until the grace passes.
    const expired = await adapter.getInvoice('acct_shop', inv.providerInvoiceId);
    expect(expired).toMatchObject({ state: 'expired', final: false });
    const insp = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId);
    expect(insp.classification.recheckUntil?.getTime()).toBe(nowMs + DEFAULT_LATE_GRACE_MS);
    nowMs += DEFAULT_LATE_GRACE_MS - 1;
    expect(await adapter.getInvoice('acct_shop', inv.providerInvoiceId)).toMatchObject({
      state: 'expired',
      final: false,
    });
    nowMs += 1;
    expect(await adapter.getInvoice('acct_shop', inv.providerInvoiceId)).toMatchObject({
      state: 'expired',
      final: true,
    });
  });

  it('a deposit landing inside the late-deposit grace is observed as exception/late, not lost', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    // The wallet builds the deposit 1 s before expiry (the client refuses afterwards) ...
    nowMs += TTL_MS - 1_000;
    const call = buildDepositCall(parsePayInstructions(inv.payInstructions!), { now: clock() });
    nowMs += 1_000;
    expect(await adapter.getInvoice('acct_shop', inv.providerInvoiceId)).toMatchObject({
      state: 'expired',
      final: false,
    });
    nowMs += 30_000; // ... and proving + submission land it on chain 30 s after expiry.
    await chain.deposit(call);
    const r = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId);
    expect(r.status).toMatchObject({ state: 'exception', final: true });
    expect(r.classification).toMatchObject({ reason: 'late', late: true });
    expect(r.status.received?.amountBaseUnits).toBe(inv.expected.amountBaseUnits);
  });

  it('exact deposit built by the client -> settled, and the merchant inbox scan finds and claims it', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    const call = await buyerPays(inv.payInstructions!);
    expect(fieldToHex(call.commitment)).toBe(inv.payInstructions!.commitmentHex);

    nowMs += 5_000;
    const settled = await adapter.getInvoice('acct_shop', inv.providerInvoiceId);
    expect(settled).toMatchObject({
      state: 'settled',
      final: true,
      settlementRefs: [inv.payInstructions!.commitmentHex],
    });
    expect(settled.received?.amountBaseUnits).toBe(EXPECTED_AMOUNT);
    expect(settled.confirmations).toBeUndefined();

    // Merchant side: normal Hushh inbox scan with the passport keys finds the tip ...
    const mine = scanInbox(chain.vaultLedger(), merchant);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      commitment: call.commitment,
      rho: hexToField(inv.providerData!.rhoHex!),
      amount: EXPECTED_AMOUNT,
      claimed: false,
    });
    // ... nobody else sees it, rho alone cannot claim it ...
    expect(scanInbox(chain.vaultLedger(), other)).toEqual([]);
    await expect(chain.claim(other.tipKey, mine[0]!.rho, MERCHANT_WALLET)).rejects.toThrow(
      /unknown tip/,
    );
    // ... and the merchant claims it: funds move (sendUnshielded effect recorded), balance drops.
    expect(chain.vaultLedger().vault_balance).toBe(EXPECTED_AMOUNT);
    const effects = await chain.claim(merchant.tipKey, mine[0]!.rho, MERCHANT_WALLET);
    expect(effects).toBeDefined();
    expect(chain.vaultLedger().vault_balance).toBe(0n);
    expect(chain.vaultLedger().tips.lookup(call.commitment).claimed).toBe(true);
    const inspected = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId);
    expect(inspected.status.state).toBe('settled');
    expect(inspected.classification.claimed).toBe(true);
  });

  it('underpayment -> exception/partial; the merchant can still claim the partial amount', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    await buyerPays(inv.payInstructions!, (d) => {
      (d as { amount: bigint }).amount = EXPECTED_AMOUNT - 1n;
    });
    const r = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId);
    expect(r.status).toMatchObject({ state: 'exception', final: true });
    expect(r.status.received?.amountBaseUnits).toBe(EXPECTED_AMOUNT - 1n);
    expect(r.classification.reason).toBe('partial');
    const [tip] = scanInbox(chain.vaultLedger(), merchant);
    await chain.claim(merchant.tipKey, tip!.rho, MERCHANT_WALLET);
    expect(chain.vaultLedger().vault_balance).toBe(0n);
  });

  it('overpayment -> exception/excess', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    await buyerPays(inv.payInstructions!, (d) => {
      (d as { amount: bigint }).amount = EXPECTED_AMOUNT + 1n;
    });
    const r = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId);
    expect(r.status.state).toBe('exception');
    expect(r.classification.reason).toBe('excess');
  });

  it('exact deposit first observed after expiry -> exception/late', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    await buyerPays(inv.payInstructions!);
    nowMs += TTL_MS;
    const r = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId);
    expect(r.status).toMatchObject({ state: 'exception', final: true });
    expect(r.classification).toMatchObject({ reason: 'late', late: true });
    expect(r.classification.observedAt).toEqual(clock());
  });

  it('a settled invoice re-read after expiry stays settled when the caller passes its firstObservedAt', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    await buyerPays(inv.payInstructions!);
    nowMs += 5_000;
    const first = await adapter.getInvoice('acct_shop', inv.providerInvoiceId);
    expect(first.state).toBe('settled');
    const firstObservedAt = first.fetchedAt; // what M3 persists on the payment attempt

    nowMs += TTL_MS; // reconciliation / dashboard read long after expiry
    expect((await adapter.getInvoice('acct_shop', inv.providerInvoiceId)).state).toBe('exception');
    const again = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId, {
      firstObservedAt,
    });
    expect(again.status).toMatchObject({ state: 'settled', final: true, fetchedAt: clock() });
    expect(again.classification).toMatchObject({
      reason: 'settled',
      late: false,
      observedAt: firstObservedAt,
    });
    // The hint cannot rescue a deposit that was genuinely first seen after expiry ...
    const lateHint = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId, {
      firstObservedAt: new Date(inv.expiresAt.getTime()),
    });
    expect(lateHint.classification.reason).toBe('late');
    // ... a hint in the future is ignored (now wins) ...
    const future = await adapter.inspectInvoice('acct_shop', inv.providerInvoiceId, {
      firstObservedAt: new Date(nowMs + 60_000),
    });
    expect(future.classification).toMatchObject({ reason: 'late', observedAt: clock() });
    // ... and an invalid one is rejected before the chain is read.
    const before = chain.calls.length;
    await expect(
      adapter.getInvoice('acct_shop', inv.providerInvoiceId, { firstObservedAt: new Date(NaN) }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(chain.calls.length).toBe(before);
  });

  it('garbage ciphertext with the right commitment+amount still settles; merchant recovers via rho', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    const call = await buyerPays(inv.payInstructions!, (d) => {
      d.ct.box.fill(0x00);
      d.ct.epk.fill(0x01);
    });
    expect((await adapter.getInvoice('acct_shop', inv.providerInvoiceId)).state).toBe('settled');
    // The inbox scan cannot decrypt it ...
    expect(scanInbox(chain.vaultLedger(), merchant)).toEqual([]);
    // ... but the merchant dashboard shows rho from providerData, and claim({rho}) works.
    const rho = hexToField(inv.providerData!.rhoHex!);
    await chain.claim(merchant.tipKey, rho, MERCHANT_WALLET);
    expect(chain.vaultLedger().tips.lookup(call.commitment).claimed).toBe(true);
  });

  it('rejects a bad handle with VALIDATION_FAILED without touching the chain', async () => {
    const before = chain.calls.length;
    await expect(adapter.getInvoice('acct_shop', 'hushh1:zz')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(chain.calls.length).toBe(before);
  });

  it('public chain state never contains rho or the merchant secret keys', async () => {
    const inv = await adapter.createInvoice(input(), 'k');
    await buyerPays(inv.payInstructions!);
    const dump = chain.publicStateDump();
    expect(dump.length).toBeGreaterThan(0);
    const rho = hexToField(inv.providerData!.rhoHex!);
    // Each secret in every encoding the dump could plausibly use: BE hex, LE hex, decimal.
    const encodings = (bytes: Uint8Array, field: bigint) => [
      bytesToHex(bytes),
      bytesToHex(bytes.slice().reverse()),
      field.toString(10),
    ];
    const secrets = [
      ...encodings(leBytes(rho).reverse(), rho),
      ...encodings(merchant.tipKey, beField(merchant.tipKey)),
      ...encodings(merchant.nameSecret, beField(merchant.nameSecret)),
      ...encodings(merchant.boxSecretKey, beField(merchant.boxSecretKey)),
      ...encodings(MERCHANT_MASTER, beField(MERCHANT_MASTER)),
    ];
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThanOrEqual(60);
      expect(dump).not.toContain(secret);
    }
    // Sanity: public values ARE there (commitment, merchant tipPk), so the search is meaningful.
    expect(dump).toContain(commitmentHex(hexToField(inv.payInstructions!.commitmentHex!)));
    expect(dump).toContain(fieldToHex(merchant.tipPk));
  });
});

function beField(bytes: Uint8Array): bigint {
  let x = 0n;
  for (const b of bytes) x = (x << 8n) | BigInt(b);
  return x;
}

function leBytes(v: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let x = v;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}
