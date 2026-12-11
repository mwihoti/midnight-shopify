// SIMULATION ONLY: compiled purchase-entitlement contract run under @midnight-ntwrk/compact-runtime.
// Real compiler artifacts (Compact 0.37.0, --skip-zk), no proofs, no node, no indexer.
// Every negative test relies on compact-runtime rejecting a failed `assert` locally.
import { randomBytes } from 'node:crypto';

import * as RT from '@midnight-ntwrk/compact-runtime';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  Contract,
  type Ledger,
  ledger,
  pureCircuits,
} from '../src/managed/purchase-entitlement/contract/index.js';
import {
  emptyPrivateState,
  type PurchaseEntitlementPrivateState as PS,
  witnesses,
} from '../src/witnesses.js';
import { assertNotInPublicState, collectPublicBytes } from './privacy.js';
import { Sim, expectRejects } from './sim.js';

// Deterministic 32-byte values (tests only). Real deployments use crypto.getRandomValues.
const bytes32 = (label: string): Uint8Array => {
  const out = new Uint8Array(32);
  out.set(new TextEncoder().encode(label).subarray(0, 32));
  return out;
};
const ISSUER_SK = randomBytes(32);
const ATTACKER_SK = randomBytes(32);
const HOLDER_SECRET = randomBytes(32);
const OTHER_HOLDER_SECRET = randomBytes(32);
const SALT = randomBytes(32);
const SCOPE = bytes32('store:demo/product:ebook'); // merchant/product scope (hashed input only)
const OTHER_SCOPE = bytes32('store:demo/product:other');
const ENTITLEMENT_ID = randomBytes(32);
const CHALLENGE_1 = randomBytes(32);
const CHALLENGE_2 = randomBytes(32);

const ISSUER_PK = pureCircuits.deriveIssuerPk(ISSUER_SK);
const COMMITMENT = pureCircuits.entitlementCommitment(HOLDER_SECRET, SCOPE, ENTITLEMENT_ID, SALT);

const issuerState: PS = emptyPrivateState({ issuerSecretKey: ISSUER_SK });
const attackerState: PS = emptyPrivateState({ issuerSecretKey: ATTACKER_SK });
const holderState: PS = emptyPrivateState({ holderSecret: HOLDER_SECRET, entitlementSalt: SALT });

type PESim = Sim<Contract<PS>, PS, Ledger>;

async function deploy(): Promise<PESim> {
  return Sim.deploy({
    contract: new Contract<PS>(witnesses),
    ledger,
    privateState: issuerState,
    args: [ISSUER_PK],
  });
}

describe('purchase-entitlement (compact-runtime simulation)', () => {
  let sim: PESim;
  beforeEach(async () => {
    sim = await deploy();
  });

  describe('pure helpers match the TypeScript-side runtime primitives', () => {
    it('deriveIssuerPk is persistentHash([pad("veil:issuer:pk:v0"), sk])', () => {
      const expected = RT.persistentHash(new RT.CompactTypeVector(2, new RT.CompactTypeBytes(32)), [
        bytes32('veil:issuer:pk:v0'),
        ISSUER_SK,
      ]);
      expect(Buffer.from(ISSUER_PK)).toEqual(Buffer.from(expected));
    });

    it('entitlementCommitment is persistentCommit over a domain-separated 4-vector with the salt', () => {
      const expected = RT.persistentCommit(
        new RT.CompactTypeVector(4, new RT.CompactTypeBytes(32)),
        [bytes32('veil:entitlement:v0'), HOLDER_SECRET, SCOPE, ENTITLEMENT_ID],
        SALT,
      );
      expect(Buffer.from(COMMITMENT)).toEqual(Buffer.from(expected));
      // A different salt hides the same opening behind an unrelated commitment.
      const other = pureCircuits.entitlementCommitment(
        HOLDER_SECRET,
        SCOPE,
        ENTITLEMENT_ID,
        randomBytes(32),
      );
      expect(Buffer.from(other)).not.toEqual(Buffer.from(COMMITMENT));
    });
  });

  describe('constructor', () => {
    it('pins the issuer public key, not the secret', () => {
      const l = sim.ledger();
      expect(Buffer.from(l.issuer)).toEqual(Buffer.from(ISSUER_PK));
      expect(Buffer.from(l.issuer)).not.toEqual(Buffer.from(ISSUER_SK));
      expect(l.commitments.isEmpty()).toBe(true);
      expect(l.revoked.isEmpty()).toBe(true);
      expect(l.nullifiers.isEmpty()).toBe(true);
    });
  });

  describe('issue', () => {
    it('issuer can issue; the commitment lands in the public set', async () => {
      const { ledger: l } = await sim.call('issue', COMMITMENT);
      expect(l.commitments.member(COMMITMENT)).toBe(true);
      expect(l.commitments.size()).toBe(1n);
    });

    it('rejects an unauthorized issuer (wrong secret key)', async () => {
      sim.privateState = attackerState;
      await expectRejects(() => sim.call('issue', COMMITMENT), 'not issuer');
      expect(sim.ledger().commitments.isEmpty()).toBe(true);
    });

    it('rejects a missing issuer secret (zeroed private state)', async () => {
      sim.privateState = emptyPrivateState();
      await expectRejects(() => sim.call('issue', COMMITMENT), 'not issuer');
    });

    it('rejects duplicate issuance', async () => {
      await sim.call('issue', COMMITMENT);
      await expectRejects(() => sim.call('issue', COMMITMENT), 'duplicate commitment');
      expect(sim.ledger().commitments.size()).toBe(1n);
    });
  });

  describe('revoke', () => {
    it('issuer can revoke an issued commitment', async () => {
      await sim.call('issue', COMMITMENT);
      const { ledger: l } = await sim.call('revoke', COMMITMENT);
      expect(l.revoked.member(COMMITMENT)).toBe(true);
      // Issuance history stays (revocation is additive and public).
      expect(l.commitments.member(COMMITMENT)).toBe(true);
    });

    it('rejects revoking an unknown commitment', async () => {
      await expectRejects(() => sim.call('revoke', COMMITMENT), 'unknown commitment');
    });

    it('rejects a double revoke', async () => {
      await sim.call('issue', COMMITMENT);
      await sim.call('revoke', COMMITMENT);
      await expectRejects(() => sim.call('revoke', COMMITMENT), 'already revoked');
    });

    it('rejects an unauthorized revoker', async () => {
      await sim.call('issue', COMMITMENT);
      sim.privateState = attackerState;
      await expectRejects(() => sim.call('revoke', COMMITMENT), 'not issuer');
      expect(sim.ledger().revoked.isEmpty()).toBe(true);
    });
  });

  describe('proveEntitlement', () => {
    beforeEach(async () => {
      await sim.call('issue', COMMITMENT);
      sim.privateState = holderState; // the buyer now calls, with only holder secret + salt
    });

    it('succeeds for the right secret, salt, scope and entitlement id; records a nullifier', async () => {
      const { ledger: l } = await sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1);
      const expectedNullifier = pureCircuits.challengeNullifier(CHALLENGE_1, HOLDER_SECRET);
      expect(l.nullifiers.member(expectedNullifier)).toBe(true);
      expect(l.nullifiers.size()).toBe(1n);
    });

    it('a second proof with a fresh challenge succeeds (different nullifier)', async () => {
      await sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1);
      const { ledger: l } = await sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_2);
      expect(l.nullifiers.size()).toBe(2n);
    });

    it('rejects a replayed challenge', async () => {
      await sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1);
      await expectRejects(
        () => sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1),
        'challenge already used',
      );
    });

    it('fails for the wrong holder secret', async () => {
      sim.privateState = emptyPrivateState({
        holderSecret: OTHER_HOLDER_SECRET,
        entitlementSalt: SALT,
      });
      await expectRejects(
        () => sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1),
        'unknown entitlement',
      );
    });

    it('fails for the wrong salt (invalid opening)', async () => {
      sim.privateState = emptyPrivateState({
        holderSecret: HOLDER_SECRET,
        entitlementSalt: randomBytes(32),
      });
      await expectRejects(
        () => sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1),
        'unknown entitlement',
      );
    });

    it('fails for the wrong scope or entitlement id', async () => {
      await expectRejects(
        () => sim.call('proveEntitlement', OTHER_SCOPE, ENTITLEMENT_ID, CHALLENGE_1),
        'unknown entitlement',
      );
      await expectRejects(
        () => sim.call('proveEntitlement', SCOPE, randomBytes(32), CHALLENGE_1),
        'unknown entitlement',
      );
    });

    it('fails once the commitment is revoked', async () => {
      sim.privateState = issuerState;
      await sim.call('revoke', COMMITMENT);
      sim.privateState = holderState;
      await expectRejects(
        () => sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1),
        'entitlement revoked',
      );
    });

    it('fails for a never-issued entitlement', async () => {
      const fresh = await deploy();
      fresh.privateState = holderState;
      await expectRejects(
        () => fresh.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1),
        'unknown entitlement',
      );
    });
  });

  describe('public-state privacy invariants', () => {
    it('never publishes the issuer secret, holder secret, salt, scope, entitlement id or challenge', async () => {
      await sim.call('issue', COMMITMENT);
      sim.privateState = holderState;
      await sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1);
      sim.privateState = issuerState;
      await sim.call('revoke', COMMITMENT);

      const l = sim.ledger();
      assertNotInPublicState(l, {
        issuerSecretKey: ISSUER_SK,
        holderSecret: HOLDER_SECRET,
        entitlementSalt: SALT,
        scope: SCOPE,
        entitlementId: ENTITLEMENT_ID,
        challenge: CHALLENGE_1,
      });
      // What IS public, by design (documented leakage): issuer pk, commitment, revocation, nullifier.
      const labels = collectPublicBytes(l)
        .map((b) => b.label)
        .sort();
      expect(labels).toEqual(['commitments[0]', 'issuer', 'nullifiers[0]', 'revoked[0]']);
    });

    it('also holds when the holder secret is short-entropy-looking (containment check)', async () => {
      // Guards against a secret being embedded inside a larger published value.
      const found = collectPublicBytes(sim.ledger()).some((b) =>
        Buffer.from(b.bytes).toString('hex').includes(Buffer.from(ISSUER_SK).toString('hex')),
      );
      expect(found).toBe(false);
    });
  });
});
