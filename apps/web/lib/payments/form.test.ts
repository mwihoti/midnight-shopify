import { createPaymentAccountBodySchema } from '@veilcommerce/shared';
import { describe, expect, it } from 'vitest';

import {
  MERCHANT_PROVIDER_IDS,
  isMerchantProviderId,
  readPaymentAccountForm,
  toCreatePaymentAccountBody,
} from './form';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe('readPaymentAccountForm', () => {
  it('trims values and keeps the api key out of the echoable values', () => {
    const read = readPaymentAccountForm(
      form({
        provider: 'request-network',
        externalAccountRef: '  client-1  ',
        payeeAddress: ' 0xabc ',
        apiKey: '  super-secret  ',
      }),
    );
    expect(read.values.externalAccountRef).toBe('client-1');
    expect(read.values.payeeAddress).toBe('0xabc');
    expect(read.apiKey).toBe('super-secret');
    expect(Object.values(read.values)).not.toContain('super-secret');
  });
});

describe('toCreatePaymentAccountBody', () => {
  it('refuses a provider outside the offered set', () => {
    const mapped = toCreatePaymentAccountBody(
      readPaymentAccountForm(form({ provider: 'fake', externalAccountRef: 'x' })),
    );
    expect(mapped).toEqual({ ok: false, fieldErrors: { provider: 'Choose a payment provider.' } });
  });

  it('maps onchain-watcher/request-network to a payeeAddress settlement config', () => {
    for (const provider of ['onchain-watcher', 'request-network'] as const) {
      const mapped = toCreatePaymentAccountBody(
        readPaymentAccountForm(
          form({ provider, externalAccountRef: 'acct-1', payeeAddress: '0xabc' }),
        ),
      );
      expect(mapped.ok).toBe(true);
      if (!mapped.ok) continue;
      expect(mapped.body).toEqual({
        provider,
        externalAccountRef: 'acct-1',
        settlementConfig: { payeeAddress: '0xabc' },
      });
      expect(createPaymentAccountBodySchema.safeParse(mapped.body).success).toBe(true);
    }
  });

  it('maps hushh to recipient + rate (+ optional display name) and drops stray fields', () => {
    const mapped = toCreatePaymentAccountBody(
      readPaymentAccountForm(
        form({
          provider: 'hushh',
          externalAccountRef: 'shop.night',
          recipient: 'shop.night',
          nightPerCurrencyUnit: '0.5',
          displayName: '',
          // A leftover from a previous provider selection must not leak into the strict union.
          payeeAddress: '0xdead',
        }),
      ),
    );
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.body.settlementConfig).toEqual({
      recipient: 'shop.night',
      nightPerCurrencyUnit: '0.5',
    });
    expect(createPaymentAccountBodySchema.safeParse(mapped.body).success).toBe(true);
  });

  it('includes the api key only when one was typed', () => {
    const base = {
      provider: 'onchain-watcher',
      externalAccountRef: 'acct',
      payeeAddress: '0xabc',
    };
    const without = toCreatePaymentAccountBody(readPaymentAccountForm(form(base)));
    const withKey = toCreatePaymentAccountBody(
      readPaymentAccountForm(form({ ...base, apiKey: 'k-1' })),
    );
    expect(without.ok && !('apiKey' in without.body)).toBe(true);
    expect(withKey.ok && withKey.body.apiKey === 'k-1').toBe(true);
  });

  it('field errors name the fields the form renders', () => {
    const hushh = toCreatePaymentAccountBody(
      readPaymentAccountForm(
        form({ provider: 'hushh', externalAccountRef: '', nightPerCurrencyUnit: '1,5' }),
      ),
    );
    expect(hushh.ok).toBe(false);
    if (hushh.ok) return;
    expect(Object.keys(hushh.fieldErrors).sort()).toEqual([
      'externalAccountRef',
      'nightPerCurrencyUnit',
      'recipient',
    ]);

    const watcher = toCreatePaymentAccountBody(
      readPaymentAccountForm(form({ provider: 'onchain-watcher', externalAccountRef: 'a' })),
    );
    expect(watcher.ok).toBe(false);
    if (watcher.ok) return;
    expect(Object.keys(watcher.fieldErrors)).toEqual(['payeeAddress']);
  });

  it('refuses a zero Hushh rate: it would pass every schema and then fail every buyer checkout', () => {
    for (const zero of ['0', '0.0', '000', '0.000']) {
      const mapped = toCreatePaymentAccountBody(
        readPaymentAccountForm(
          form({
            provider: 'hushh',
            externalAccountRef: 'acct',
            recipient: 'merchant',
            nightPerCurrencyUnit: zero,
          }),
        ),
      );
      expect(mapped.ok, zero).toBe(false);
      if (mapped.ok) continue;
      expect(mapped.fieldErrors['nightPerCurrencyUnit']).toContain('greater than zero');
    }
    // A fractional-but-positive rate stays accepted.
    const ok = toCreatePaymentAccountBody(
      readPaymentAccountForm(
        form({
          provider: 'hushh',
          externalAccountRef: 'acct',
          recipient: 'merchant',
          nightPerCurrencyUnit: '0.5',
        }),
      ),
    );
    expect(ok.ok).toBe(true);
  });

  it('every offered provider maps to a schema-valid body', () => {
    for (const provider of MERCHANT_PROVIDER_IDS) {
      expect(isMerchantProviderId(provider)).toBe(true);
      const mapped = toCreatePaymentAccountBody(
        readPaymentAccountForm(
          form({
            provider,
            externalAccountRef: 'ref',
            payeeAddress: '0xabc',
            recipient: 'r.night',
            nightPerCurrencyUnit: '2',
          }),
        ),
      );
      expect(mapped.ok, provider).toBe(true);
      if (mapped.ok) {
        expect(createPaymentAccountBodySchema.safeParse(mapped.body).success, provider).toBe(true);
      }
    }
  });
});
