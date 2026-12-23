import type { ConnectedAPI, InitialAPI } from '@midnightntwrk/dapp-connector-api';
import {
  bytesToHex,
  commitmentFor,
  entitlementIdBytes,
  hexToBytes,
  openingFromWalletSignature,
  verifyClaimSignature,
  walletHolderMessage,
} from '@veilcommerce/midnight/credential';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountCredentialPanel, type MountCredentialPanelOptions } from '../src/island/mount.js';
import { storageKey, type PanelState } from '../src/island/state.js';
import { CREDENTIAL_TESTNET_LABEL, CREDENTIAL_TEXT } from '../src/island/text.js';
import type { DiscoveredWallet } from '../src/island/wallets.js';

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

function mountInto(options: { fetchImpl: typeof fetch; discover?: () => DiscoveredWallet[] }) {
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

// ── Wallet-derived claims (THREAT_MODEL T11, wallet-bound commitment) ────────────────────────────────

/** Deterministic fake connector signature; the opening tests derive from it with the real HKDF. */
const WALLET_SIGNATURE = '0f'.repeat(64);
const WALLET_OPENING = openingFromWalletSignature(WALLET_SIGNATURE);
const WALLET_COMMITMENT = bytesToHex(
  commitmentFor({
    holderSecret: WALLET_OPENING.holderSecret,
    salt: WALLET_OPENING.salt,
    scope: hexToBytes(unclaimed.scopeHex),
    entitlementId: entitlementIdBytes(ENTITLEMENT),
  }),
);
const DERIVATION_MESSAGE = walletHolderMessage('undeployed', unclaimed.scopeHex, ENTITLEMENT);

function fakeWallet(
  opts: {
    name?: string;
    sign?: (call: number) => string;
    reject?: Error;
    noSignData?: boolean;
  } = {},
): { wallet: DiscoveredWallet; signed: Array<{ data: string; options: unknown }> } {
  const signed: Array<{ data: string; options: unknown }> = [];
  let calls = 0;
  const connected = (opts.noSignData
    ? {}
    : {
        signData: async (data: string, options: unknown) => {
          if (opts.reject) throw opts.reject;
          calls += 1;
          signed.push({ data, options });
          return {
            scheme: 'schnorr_bip340',
            data,
            signature: opts.sign ? opts.sign(calls) : WALLET_SIGNATURE,
            verifyingKey: '11'.repeat(32),
          };
        },
      }) as unknown as ConnectedAPI;
  const name = opts.name ?? 'Fake Wallet';
  const api = {
    apiVersion: '4.1.0',
    name,
    rdns: 'test.fake.wallet',
    icon: '',
    connect: () => Promise.resolve(connected),
  } as unknown as InitialAPI;
  return {
    wallet: { key: 'fake', rdns: 'test.fake.wallet', name, icon: '', apiVersion: '4.1.0', api },
    signed,
  };
}

/** Routes for a full claim round-trip; after the claim the descriptor echoes the bound commitment, like the real server. */
function claimRoutes() {
  let boundCommitment: string | null = null;
  return route((method, path, body) => {
    if (method === 'GET' && path === '/credential')
      return {
        status: 200,
        body: boundCommitment === null ? unclaimed : { ...active, commitment: boundCommitment },
      };
    if (method === 'POST' && path === '/credential-claim-challenges')
      return { status: 201, body: claimChallenge };
    if (method === 'POST' && path === '/credential-claim') {
      boundCommitment = (JSON.parse(body ?? '{}') as { commitment: string }).commitment;
      return { status: 200, body: { id: 'row' } };
    }
    return { status: 500 };
  });
}

describe('credential panel (DOM) — wallet claim', () => {
  it('claims with a wallet-derived opening: the signature is the entropy, never a payload', async () => {
    const { wallet, signed } = fakeWallet();
    const { fetchImpl, posts } = claimRoutes();
    const { host, states } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull(),
    );
    expect(host.textContent).toContain(CREDENTIAL_TEXT.walletClaimIntro);
    expect(host.textContent).toContain('Claim with Fake Wallet');
    // The device claim stays available, demoted to the explicit fallback.
    const device = host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement;
    expect(device.textContent).toBe(CREDENTIAL_TEXT.claimWithoutWallet);

    (host.querySelector('[data-testid="credential-claim-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(posts).toHaveLength(2));

    // The wallet signed the fixed derivation message twice (the determinism check), unshielded key.
    expect(signed).toHaveLength(2);
    for (const call of signed) {
      expect(call.data).toBe(DERIVATION_MESSAGE);
      expect(call.options).toEqual({ encoding: 'text', keyType: 'unshielded' });
    }

    // The posted claim uses the opening derived from the wallet signature.
    const body = posts[1]?.body as {
      commitment: string;
      holderPublicKey: string;
      signature: string;
      challenge: string;
    };
    expect(body.commitment).toBe(WALLET_COMMITMENT);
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
    const stored = JSON.parse(window.localStorage.getItem(storageKey(ENTITLEMENT)) as string) as {
      holderSecret: string;
      salt: string;
      origin: string;
    };
    expect(stored.origin).toBe('wallet');
    expect(stored.holderSecret).toBe(bytesToHex(WALLET_OPENING.holderSecret));

    // The wallet signature and the derived secrets never reach the DOM, the host or the server.
    const visible = host.innerHTML + JSON.stringify(states) + JSON.stringify(posts);
    expect(visible).not.toContain(WALLET_SIGNATURE);
    expect(visible).not.toContain(stored.holderSecret);
    expect(visible).not.toContain(stored.salt);
  });

  it('a wallet with randomized signatures is refused explicitly and the device claim still works', async () => {
    const { wallet } = fakeWallet({ sign: (call) => (call === 1 ? 'aa' : 'bb').repeat(64) });
    const { fetchImpl, posts } = claimRoutes();
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(host.textContent).toContain(CREDENTIAL_TEXT.walletNondeterministic),
    );
    // Nothing was posted: the refusal happened before any claim traffic.
    expect(posts).toHaveLength(0);

    (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-prove"]')).not.toBeNull(),
    );
    const stored = JSON.parse(window.localStorage.getItem(storageKey(ENTITLEMENT)) as string) as {
      origin: string;
    };
    expect(stored.origin).toBe('device');
  });

  it('a connector without signData is refused explicitly', async () => {
    const { wallet } = fakeWallet({ noSignData: true });
    const { fetchImpl, posts } = claimRoutes();
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(host.textContent).toContain(CREDENTIAL_TEXT.walletSignUnsupported),
    );
    expect(posts).toHaveLength(0);
  });

  it('a rejected wallet signature shows an error and keeps the claim buttons available', async () => {
    const { wallet } = fakeWallet({ reject: new Error('user rejected the request') });
    const { fetchImpl, posts } = claimRoutes();
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain('user rejected the request'));
    expect(posts).toHaveLength(0);
    // The unclaimed error state re-renders both claim paths.
    expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull();
  });

  it('restores a wallet-derived opening after this browser lost it', async () => {
    const { wallet, signed } = fakeWallet();
    const { fetchImpl } = route((method, path) =>
      method === 'GET' && path === '/credential'
        ? { status: 200, body: { ...active, commitment: WALLET_COMMITMENT } }
        : { status: 500 },
    );
    const { host, states } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.missingLocalSecret));
    expect(host.textContent).toContain(CREDENTIAL_TEXT.restoreIntro);

    (host.querySelector('[data-testid="credential-restore-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-prove"]')).not.toBeNull(),
    );
    // Restore signs the SAME scoped derivation message, same options, twice — or it could never
    // reproduce the claim-time opening.
    expect(signed).toHaveLength(2);
    for (const call of signed) {
      expect(call.data).toBe(DERIVATION_MESSAGE);
      expect(call.options).toEqual({ encoding: 'text', keyType: 'unshielded' });
    }
    const stored = JSON.parse(window.localStorage.getItem(storageKey(ENTITLEMENT)) as string) as {
      holderSecret: string;
      salt: string;
      origin: string;
    };
    expect(stored.origin).toBe('wallet');
    expect(stored.holderSecret).toBe(bytesToHex(WALLET_OPENING.holderSecret));
    expect(host.textContent).not.toContain(CREDENTIAL_TEXT.missingLocalSecret);
    // The restore path leaks no secret either.
    const visible = host.innerHTML + JSON.stringify(states);
    expect(visible).not.toContain(WALLET_SIGNATURE);
    expect(visible).not.toContain(stored.holderSecret);
    expect(visible).not.toContain(stored.salt);
  });

  it('refuses to restore when the server does not report the bound commitment', async () => {
    const { wallet, signed } = fakeWallet();
    const { fetchImpl } = route((method, path) =>
      method === 'GET' && path === '/credential'
        ? { status: 200, body: active } // no commitment field: an older server
        : { status: 500 },
    );
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-restore-wallet"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-restore-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.restoreUnverifiable));
    // Nothing was derived or stored: an unverifiable opening would mask this path forever.
    expect(signed).toHaveLength(0);
    expect(window.localStorage.getItem(storageKey(ENTITLEMENT))).toBeNull();
  });

  it('restore refusals (randomized signatures, no signData) land in the error state with their own copy', async () => {
    const routes = () =>
      route((method, path) =>
        method === 'GET' && path === '/credential'
          ? { status: 200, body: { ...active, commitment: WALLET_COMMITMENT } }
          : { status: 500 },
      );
    const nondet = fakeWallet({ sign: (call) => (call === 1 ? 'aa' : 'bb').repeat(64) });
    const first = mountInto({ fetchImpl: routes().fetchImpl, discover: () => [nondet.wallet] });
    await vi.waitFor(() =>
      expect(first.host.querySelector('[data-testid="credential-restore-wallet"]')).not.toBeNull(),
    );
    (
      first.host.querySelector('[data-testid="credential-restore-wallet"]') as HTMLButtonElement
    ).click();
    await vi.waitFor(() =>
      expect(first.host.textContent).toContain(CREDENTIAL_TEXT.walletNondeterministic),
    );
    expect(window.localStorage.getItem(storageKey(ENTITLEMENT))).toBeNull();

    const bare = fakeWallet({ noSignData: true });
    const second = mountInto({ fetchImpl: routes().fetchImpl, discover: () => [bare.wallet] });
    await vi.waitFor(() =>
      expect(second.host.querySelector('[data-testid="credential-restore-wallet"]')).not.toBeNull(),
    );
    (
      second.host.querySelector('[data-testid="credential-restore-wallet"]') as HTMLButtonElement
    ).click();
    await vi.waitFor(() =>
      expect(second.host.textContent).toContain(CREDENTIAL_TEXT.walletSignUnsupported),
    );
  });

  it('refuses to restore with a wallet that does not reproduce the claimed commitment', async () => {
    const { wallet } = fakeWallet();
    const { fetchImpl } = route((method, path) =>
      method === 'GET' && path === '/credential'
        ? { status: 200, body: { ...active, commitment: 'ee'.repeat(32) } }
        : { status: 500 },
    );
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-restore-wallet"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-restore-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.walletMismatch));
    // Nothing was stored: a wrong opening must not shadow the real one.
    expect(window.localStorage.getItem(storageKey(ENTITLEMENT))).toBeNull();
    // The buyer can try another wallet.
    expect(host.querySelector('[data-testid="credential-restore-wallet"]')).not.toBeNull();
  });

  it('a stored opening that does not reproduce the bound commitment gets the mismatch copy and the restore offer', async () => {
    // This browser pre-generated a device opening, but the claim happened elsewhere: the claimed
    // commitment is the wallet one, which the stored device opening cannot reproduce.
    window.localStorage.setItem(
      storageKey(ENTITLEMENT),
      JSON.stringify({ holderSecret: '11'.repeat(32), salt: '22'.repeat(32) }),
    );
    const { wallet } = fakeWallet();
    const { fetchImpl } = route((method, path) =>
      method === 'GET' && path === '/credential'
        ? { status: 200, body: { ...active, commitment: WALLET_COMMITMENT } }
        : { status: 500 },
    );
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.localSecretMismatch));
    expect(host.querySelector('[data-testid="credential-prove"]')).toBeNull();
    // The right wallet can replace the stale opening.
    (host.querySelector('[data-testid="credential-restore-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-prove"]')).not.toBeNull(),
    );
    const stored = JSON.parse(window.localStorage.getItem(storageKey(ENTITLEMENT)) as string) as {
      holderSecret: string;
      origin: string;
    };
    expect(stored).toMatchObject({
      holderSecret: bytesToHex(WALLET_OPENING.holderSecret),
      origin: 'wallet',
    });
  });

  it('a wallet claim that 409s never overwrites the stored device opening', async () => {
    const { wallet } = fakeWallet();
    const { fetchImpl } = route((method, path) => {
      if (method === 'GET' && path === '/credential')
        // The server view: someone else already claimed with a different commitment.
        return { status: 200, body: unclaimed };
      if (method === 'POST' && path === '/credential-claim-challenges')
        return { status: 201, body: claimChallenge };
      if (method === 'POST' && path === '/credential-claim') return { status: 409 };
      return { status: 500 };
    });
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull(),
    );
    // refresh() pre-generated a device opening; remember it.
    const before = window.localStorage.getItem(storageKey(ENTITLEMENT)) as string;
    expect(before).not.toBeNull();

    (host.querySelector('[data-testid="credential-claim-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain(CREDENTIAL_TEXT.claimConflict));
    // The conflicting wallet opening was staged, never persisted: the device opening — possibly
    // the only key to a credential bound by another tab — survives.
    expect(window.localStorage.getItem(storageKey(ENTITLEMENT))).toBe(before);
    expect((JSON.parse(before) as { origin?: string }).origin ?? 'device').toBe('device');
  });

  it('a wallet whose connect() rejects shows the error and keeps both claim paths', async () => {
    const { wallet } = fakeWallet();
    (wallet.api as { connect: unknown }).connect = () =>
      Promise.reject(new Error('connection dismissed'));
    const { fetchImpl, posts } = claimRoutes();
    const { host } = mountInto({ fetchImpl, discover: () => [wallet] });

    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull(),
    );
    (host.querySelector('[data-testid="credential-claim-wallet"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain('connection dismissed'));
    expect(posts).toHaveLength(0);
    expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="credential-claim-wallet"]')).not.toBeNull();
  });

  it('without a wallet the classic device claim UI is unchanged', async () => {
    const { fetchImpl } = claimRoutes();
    const { host } = mountInto({ fetchImpl });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="credential-claim"]')).not.toBeNull(),
    );
    expect(host.querySelector('[data-testid="credential-claim-wallet"]')).toBeNull();
    expect(host.textContent).not.toContain(CREDENTIAL_TEXT.walletClaimIntro);
    expect(
      (host.querySelector('[data-testid="credential-claim"]') as HTMLButtonElement).textContent,
    ).toBe(CREDENTIAL_TEXT.claimButton);
  });
});
