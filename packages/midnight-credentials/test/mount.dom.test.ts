import { verifyClaimSignature } from '@veilcommerce/midnight/credential';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountCredentialPanel, type MountCredentialPanelOptions } from '../src/island/mount.js';
import { storageKey, type PanelState } from '../src/island/state.js';
import { CREDENTIAL_TESTNET_LABEL, CREDENTIAL_TEXT } from '../src/island/text.js';

const ENTITLEMENT = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const ORDER = '6a1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const OPTIONS: MountCredentialPanelOptions = {
  apiBaseUrl: 'https://shop.example',
  storeSlug: 'demo',
  orderId: ORDER,
  entitlementId: ENTITLEMENT,
  zkAssetsBase: '/midnight/zk',
};
const BASE = `https://shop.example/v1/public/stores/demo/orders/${ORDER}/entitlements/${ENTITLEMENT}`;

const unclaimed = {
  entitlementId: ENTITLEMENT,
  scopeHex: 'aa'.repeat(32),
  networkId: 'undeployed',
  contractAddress: '02'.repeat(32),
  claimed: false,
  credentialStatus: null,
};
const active = { ...unclaimed, claimed: true, credentialStatus: 'active' };

/** The server-issued claim nonce (T11); the island must fetch it and sign over it. */
const CLAIM_CHALLENGE = 'cd'.repeat(32);
const claimChallenge = {
  challenge: CLAIM_CHALLENGE,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
};

type Responder = (
  method: string,
  path: string,
  body: string | undefined,
) => { status: number; body?: unknown };

function route(responder: Responder) {
  const posts: Array<{ path: string; body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const path = url.slice(BASE.length) || '/';
    const method = init.method ?? 'GET';
    if (method === 'POST') posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) });
    const reply = responder(method, path, init.body as string | undefined);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, posts };
}

let teardown: Array<() => void> = [];
afterEach(() => {
  for (const undo of teardown) undo();
  teardown = [];
  document.body.innerHTML = '';
  window.localStorage.clear();
});

function mountInto(options: { fetchImpl: typeof fetch; discover?: () => never[] }) {
  const host = document.createElement('div');
  document.body.append(host);
  const states: PanelState[] = [];
  const unmount = mountCredentialPanel(
    host,
    { ...OPTIONS, onStateChange: (state) => states.push(state) },
    { fetchImpl: options.fetchImpl, discover: options.discover ?? (() => []), pollIntervalMs: 10 },
  );
  teardown.push(unmount);
  return { host, states };
}

function storedSecrets(): string[] {
  const raw = window.localStorage.getItem(storageKey(ENTITLEMENT));
  if (raw === null) return [];
  const parsed = JSON.parse(raw) as { holderSecret: string; salt: string };
  return [parsed.holderSecret, parsed.salt];
}

describe('credential panel (DOM)', () => {
  it('says so when credentials are not enabled for the store', async () => {
    const { fetchImpl } = route((method, path) =>
      method === 'GET' && path === '/credential'
        ? { status: 200, body: { ...unclaimed, contractAddress: null } }
        : { status: 500 },
    );
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.notEnabled));
    expect(host.querySelector('[data-testid="credential-claim"]')).toBeNull();
  });

  it('claims with a commitment, holder key and a signature over the server nonce, never showing the holder secret', async () => {
    let claimed = false;
    const { fetchImpl, posts } = route((method, path) => {
      if (method === 'GET' && path === '/credential')
        return { status: 200, body: claimed ? active : unclaimed };
      if (method === 'POST' && path === '/credential-claim-challenges')
        return { status: 201, body: claimChallenge };
      if (method === 'POST' && path === '/credential-claim') {
        claimed = true;
        return { status: 200, body: { id: 'row' } };
      }
      return { status: 500 };
    });
    const { host, states } = mountInto({ fetchImpl });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull(),
    );
    expect(host.textContent).toContain(CREDENTIAL_TESTNET_LABEL);
    expect(host.textContent).toContain(CREDENTIAL_TEXT.deviceWarning);

    (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[0]?.path).toBe('/credential-claim-challenges');
    const body = posts[1]?.body as {
      commitment: string;
      holderPublicKey: string;
      signature: string;
      challenge: string;
    };
    expect(body.commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(body.holderPublicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(body.signature).toMatch(/^[0-9a-f]{128}$/);
    expect(body.challenge).toBe(CLAIM_CHALLENGE);
    // The signature really covers the server nonce (claimMessage v2, T11).
    expect(
      verifyClaimSignature({
        holderPublicKeyHex: body.holderPublicKey,
        entitlementId: ENTITLEMENT,
        commitmentHex: body.commitment,
        challengeHex: CLAIM_CHALLENGE,
        signatureHex: body.signature,
      }),
    ).toBe(true);

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-prove"]')).not.toBeNull(),
    );

    const [secret, salt] = storedSecrets();
    const visible = host.innerHTML + JSON.stringify(states) + JSON.stringify(posts);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(visible).not.toContain(secret as string);
    expect(visible).not.toContain(salt as string);
  });

  it('maps a claim conflict to a clear message', async () => {
    const { fetchImpl } = route((method, path) => {
      if (method === 'GET' && path === '/credential') return { status: 200, body: unclaimed };
      if (method === 'POST' && path === '/credential-claim-challenges')
        return { status: 201, body: claimChallenge };
      if (method === 'POST') return { status: 409 };
      return { status: 500 };
    });
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.claimConflict));
  });

  it('a spent or expired nonce 400 says "try again", not that the device key was rejected (T11)', async () => {
    const { fetchImpl } = route((method, path) => {
      if (method === 'GET' && path === '/credential') return { status: 200, body: unclaimed };
      if (method === 'POST' && path === '/credential-claim-challenges')
        return { status: 201, body: claimChallenge };
      if (method === 'POST' && path === '/credential-claim')
        return {
          status: 400,
          body: { error: { code: 'BAD_REQUEST', message: 'invalid or expired claim challenge' } },
        };
      return { status: 500 };
    });
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.staleChallenge));
    expect(host.textContent).not.toContain(CREDENTIAL_TEXT.invalidSignature);
  });

  it('any other claim 400 still reads as a rejected device signature', async () => {
    const { fetchImpl } = route((method, path) => {
      if (method === 'GET' && path === '/credential') return { status: 200, body: unclaimed };
      if (method === 'POST' && path === '/credential-claim-challenges')
        return { status: 201, body: claimChallenge };
      if (method === 'POST' && path === '/credential-claim')
        return {
          status: 400,
          body: { error: { code: 'BAD_REQUEST', message: 'invalid holder signature' } },
        };
      return { status: 500 };
    });
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.invalidSignature));
  });

  it('reports a claimed credential whose secret this device does not hold', async () => {
    const { fetchImpl } = route((method, path) =>
      method === 'GET' && path === '/credential' ? { status: 200, body: active } : { status: 500 },
    );
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.missingLocalSecret));
    expect(host.querySelector('[data-testid="credential-prove"]')).toBeNull();
  });

  it('asks for a wallet before proving and says so when none is installed', async () => {
    let claimed = false;
    const { fetchImpl } = route((method, path) => {
      if (method === 'GET' && path === '/credential')
        return { status: 200, body: claimed ? active : unclaimed };
      if (method === 'POST' && path === '/credential-claim-challenges')
        return { status: 201, body: claimChallenge };
      if (method === 'POST' && path === '/credential-claim') {
        claimed = true;
        return { status: 200, body: {} };
      }
      return { status: 500 };
    });
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-prove"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-prove"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.noWallet));
  });
});
