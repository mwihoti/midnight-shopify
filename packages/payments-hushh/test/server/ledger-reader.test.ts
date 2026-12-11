// HushhLedgerReader over the SIMULATED chain (real compiled modules) plus the URL-redaction guard for the
// indexer-backed reader. The real indexer is exercised in the localnet e2e stage, not here.
import { isAppError } from '@veilcommerce/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { randomBytes32 } from '../../vendor/hushh-sdk/src/hex.js';
import { deriveKeys } from '../../vendor/hushh-sdk/src/keys.js';
import { newTip, sealTip } from '../../vendor/hushh-sdk/src/notes.js';
import {
  HushhLedgerReader,
  createIndexerStateReader,
  redactIndexerSecrets,
} from '../../src/server/ledger-reader.js';
import { SimulatedHushhChain } from '../../src/server/simulated-reader.js';

const merchant = deriveKeys(randomBytes32());
let chain: SimulatedHushhChain;
let reader: HushhLedgerReader;

beforeAll(async () => {
  chain = await SimulatedHushhChain.create();
  reader = new HushhLedgerReader(chain.network, chain.stateReader);
  await chain.registerName('shop', merchant);
});

describe('HushhLedgerReader (simulation)', () => {
  it('propagates the simulation marker from the simulated StateReader (and not from a plain one)', () => {
    expect(chain.stateReader.simulation).toBe(true);
    expect(reader.simulation).toBe(true);
    expect(reader.simulationLabel).toBe(chain.label);
    const plain = new HushhLedgerReader(chain.network, {
      queryContractState: chain.stateReader.queryContractState,
    });
    expect(plain.simulation).toBe(false);
    expect(plain.simulationLabel).toBeUndefined();
  });

  it('resolves a .night name, @handle form and bare name to the same fresh record', async () => {
    const r1 = await reader.resolveRecipient('shop.night');
    const r2 = await reader.resolveRecipient('@shop');
    const r3 = await reader.resolveRecipient('  Shop ');
    expect(r1?.tipPk).toBe(merchant.tipPk);
    expect(r2?.tipPk).toBe(merchant.tipPk);
    expect(r3?.name).toBe('shop');
    expect(Array.from(r1!.boxPk)).toEqual(Array.from(merchant.boxPublicKey));
    expect(await reader.resolveRecipient('nobody.night')).toBeNull();
    expect(await reader.resolveRecipient('nobody@example.com')).toBeNull();
    expect(await reader.resolveRecipient('')).toBeNull();
  });

  it('reads tips by commitment: null until deposited, then amount/claimed', async () => {
    const t = newTip(merchant.tipPk, 42n);
    expect(await reader.tip(t.commitment)).toBeNull();
    await chain.deposit({
      commitment: t.commitment,
      amount: 42n,
      ct: sealTip(t, merchant.boxPublicKey),
    });
    expect(await reader.tip(t.commitment)).toEqual({ amount: 42n, claimed: false });
    const l = await reader.vaultLedger();
    expect(l.tip_count).toBe(1n);
    expect((await reader.registryLedger()).name_count).toBe(1n);
  });

  it('reports a missing contract as UPSTREAM_UNAVAILABLE', async () => {
    const wrong = new HushhLedgerReader(
      { ...chain.network, vault: 'f'.repeat(64) },
      chain.stateReader,
    );
    await expect(wrong.tip(1n)).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.code === 'UPSTREAM_UNAVAILABLE',
    );
  });

  it('wraps reader failures without leaking anything but a fixed message', async () => {
    const failing = new HushhLedgerReader(chain.network, {
      queryContractState: async () => {
        throw new Error('boom http://indexer.example/api?project_id=SECRET123');
      },
    });
    try {
      await failing.vaultLedger();
      expect.unreachable();
    } catch (e) {
      expect(isAppError(e) && e.code).toBe('UPSTREAM_UNAVAILABLE');
      expect((e as Error).message).not.toContain('SECRET123');
      expect(String((e as Error).cause)).not.toContain('SECRET123');
    }
  });
});

describe('indexer state reader', () => {
  it('redacts configured URLs and project ids from messages', () => {
    const url = 'https://indexer.preprod.example/api/v4/graphql?project_id=preprodABC';
    expect(redactIndexerSecrets(`failed to fetch ${url} (503)`, [url])).toBe(
      'failed to fetch [redacted indexer url] (503)',
    );
    expect(redactIndexerSecrets('GET /x?project_id=abc&y=1', [])).toBe(
      'GET /x?project_id=[redacted]&y=1',
    );
  });

  it('wraps a failing provider call as UPSTREAM_UNAVAILABLE with a redacted cause', async () => {
    // Unroutable address: the provider rejects quickly; we only check the error shape.
    const r = createIndexerStateReader({
      queryURL: 'http://127.0.0.1:9/api/v4/graphql?project_id=TOPSECRET',
      subscriptionURL: 'ws://127.0.0.1:9/api/v4/graphql/ws',
    });
    try {
      await expect(r.queryContractState('0'.repeat(64))).rejects.toSatisfy((e: unknown) => {
        if (!isAppError(e) || e.code !== 'UPSTREAM_UNAVAILABLE') return false;
        const text = `${e.message} ${String((e as Error).cause)} ${String((e.cause as Error)?.message)}`;
        return !text.includes('TOPSECRET');
      });
    } finally {
      await r.dispose().catch(() => undefined);
    }
  }, 30_000);
});
