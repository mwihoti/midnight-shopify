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
const OTHER_SALT = randomBytes(32);
const SCOPE = bytes32('store:demo/product:ebook'); // merchant/product scope (hashed input only)
const OTHER_SCOPE = bytes32('store:demo/product:other');
const ENTITLEMENT_ID = randomBytes(32);
const OTHER_ENTITLEMENT_ID = randomBytes(32);
const CHALLENGE_1 = randomBytes(32);
const CHALLENGE_2 = randomBytes(32);
const EPOCH_1 = 1n;
const EPOCH_2 = 2n;
const NOW = 1_700_000_000; // arbitrary fixed Unix-seconds instant, deterministic for deadline tests
const FUTURE_DEADLINE = BigInt(NOW + 3600);
const PAST_DEADLINE = BigInt(NOW - 1);

const ISSUER_PK = pureCircuits.deriveIssuerPk(ISSUER_SK);
const COMMITMENT = pureCircuits.entitlementCommitment(HOLDER_SECRET, SCOPE, ENTITLEMENT_ID, SALT);
const OTHER_COMMITMENT = pureCircuits.entitlementCommitment(
  OTHER_HOLDER_SECRET,
  OTHER_SCOPE,
  OTHER_ENTITLEMENT_ID,
  OTHER_SALT,
);

const issuerState: PS = emptyPrivateState({ issuerSecretKey: ISSUER_SK });
const attackerState: PS = emptyPrivateState({ issuerSecretKey: ATTACKER_SK });

/** A holder private state wired to look up its own commitment's CURRENT path on every call. */
function holderStateFor(
  holderSecret: Uint8Array,
  salt: Uint8Array,
  scope: Uint8Array = SCOPE,
  entitlementId: Uint8Array = ENTITLEMENT_ID,
): PS {
  return emptyPrivateState({ holderSecret, entitlementSalt: salt, scope, entitlementId });
}

type PESim = Sim<Contract<PS>, PS, Ledger>;

async function deploy(): Promise<PESim> {
  const sim = await Sim.deploy({
    contract: new Contract<PS>(witnesses),
    ledger,
    privateState: issuerState,
    args: [ISSUER_PK],
  });
  sim.time = NOW;
  return sim;
}

describe('purchase-entitlement (compact-runtime simulation)', () => {
  let sim: PESim;
  beforeEach(async () => {
    sim = await deploy();
  });

  describe('pure helpers match the TypeScript-side runtime primitives', () => {
    it('deriveIssuerPk is persistentHash([pad("veil:issuer:pk:v1"), sk])', () => {
      const expected = RT.persistentHash(new RT.CompactTypeVector(2, new RT.CompactTypeBytes(32)), [
        bytes32('veil:issuer:pk:v1'),
        ISSUER_SK,
      ]);
      expect(Buffer.from(ISSUER_PK)).toEqual(Buffer.from(expected));
    });

    it('entitlementCommitment is persistentCommit over a domain-separated 4-vector with the salt', () => {
      const expected = RT.persistentCommit(
        new RT.CompactTypeVector(4, new RT.CompactTypeBytes(32)),
        [bytes32('veil:entitlement:v1'), HOLDER_SECRET, SCOPE, ENTITLEMENT_ID],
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

    it('revocationHandle is a one-way function distinct from the commitment', () => {
      const handle = pureCircuits.revocationHandle(COMMITMENT);
      expect(Buffer.from(handle)).not.toEqual(Buffer.from(COMMITMENT));
    });
  });

  describe('constructor', () => {
    it('pins the issuer public key, not the secret, with an empty tree and empty sets', () => {
      const l = sim.ledger();
      expect(Buffer.from(l.issuer)).toEqual(Buffer.from(ISSUER_PK));
      expect(Buffer.from(l.issuer)).not.toEqual(Buffer.from(ISSUER_SK));
      expect(l.entitlements.isFull()).toBe(false);
      expect(l.entitlements.firstFree()).toBe(0n);
      expect(l.revokedHandles.isEmpty()).toBe(true);
      expect(l.nullifiers.isEmpty()).toBe(true);
    });
  });

  describe('rotateIssuer', () => {
    it('the current issuer can rotate to a new key', async () => {
      const newSk = randomBytes(32);
      const newPk = pureCircuits.deriveIssuerPk(newSk);
      const { ledger: l } = await sim.call('rotateIssuer', newPk);
      expect(Buffer.from(l.issuer)).toEqual(Buffer.from(newPk));
    });

    it('rejects rotation from anyone but the current issuer', async () => {
      sim.privateState = attackerState;
      await expectRejects(
        () => sim.call('rotateIssuer', pureCircuits.deriveIssuerPk(randomBytes(32))),
        'not issuer',
      );
    });

    it('after rotation, only the new key can issue', async () => {
      const newSk = randomBytes(32);
      await sim.call('rotateIssuer', pureCircuits.deriveIssuerPk(newSk));
      await expectRejects(() => sim.call('issue', COMMITMENT), 'not issuer'); // old key, now stale
      sim.privateState = emptyPrivateState({ issuerSecretKey: newSk });
      const { ledger: l } = await sim.call('issue', COMMITMENT);
      expect(l.entitlements.findPathForLeaf(COMMITMENT)).not.toBeUndefined();
    });
  });

  describe('issue', () => {
    it('issuer can issue; the commitment becomes a leaf of the entitlements tree', async () => {
      const { ledger: l } = await sim.call('issue', COMMITMENT);
      expect(l.entitlements.findPathForLeaf(COMMITMENT)).not.toBeUndefined();
      expect(l.entitlements.firstFree()).toBe(1n);
    });

    it('rejects an unauthorized issuer (wrong secret key)', async () => {
      sim.privateState = attackerState;
      await expectRejects(() => sim.call('issue', COMMITMENT), 'not issuer');
      expect(sim.ledger().entitlements.firstFree()).toBe(0n);
    });

    it('rejects a missing issuer secret (zeroed private state)', async () => {
      sim.privateState = emptyPrivateState();
      await expectRejects(() => sim.call('issue', COMMITMENT), 'not issuer');
    });

    it('allows the same commitment to be issued twice (no contract-level dedupe; see file header item 8)', async () => {
      await sim.call('issue', COMMITMENT);
      const { ledger: l } = await sim.call('issue', COMMITMENT);
      expect(l.entitlements.firstFree()).toBe(2n);
    });
  });

  describe('revoke', () => {
    it('issuer can revoke an issued commitment, recording a handle rather than the commitment', async () => {
      await sim.call('issue', COMMITMENT);
      const { ledger: l } = await sim.call('revoke', COMMITMENT);
      const expectedHandle = pureCircuits.revocationHandle(COMMITMENT);
      expect(l.revokedHandles.member(expectedHandle)).toBe(true);
      expect(l.revokedHandles.member(COMMITMENT)).toBe(false);
      // Issuance history stays (revocation is additive and public).
      expect(l.entitlements.findPathForLeaf(COMMITMENT)).not.toBeUndefined();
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
      expect(sim.ledger().revokedHandles.isEmpty()).toBe(true);
    });
  });

  describe('proveEntitlement', () => {
    let holderState: PS;
    beforeEach(async () => {
      await sim.call('issue', COMMITMENT);
      holderState = holderStateFor(HOLDER_SECRET, SALT);
      sim.privateState = holderState; // the buyer now calls, with only holder secret + salt
    });

    it('succeeds for the right secret, salt, scope and entitlement id; records a nullifier', async () => {
      const { ledger: l } = await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      const expectedNullifier = pureCircuits.challengeNullifier(
        CHALLENGE_1,
        HOLDER_SECRET,
        EPOCH_1,
      );
      expect(l.nullifiers.member(expectedNullifier)).toBe(true);
      expect(l.nullifiers.size()).toBe(1n);
    });

    it('a second proof with a fresh challenge succeeds (different nullifier)', async () => {
      await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      const { ledger: l } = await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_2,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      expect(l.nullifiers.size()).toBe(2n);
    });

    it('rejects a replayed challenge within the same epoch', async () => {
      await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      await expectRejects(
        () =>
          sim.call(
            'proveEntitlement',
            SCOPE,
            ENTITLEMENT_ID,
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'challenge already used',
      );
    });

    it('the same challenge in a DIFFERENT epoch is a fresh nullifier, not a replay', async () => {
      await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      const { ledger: l } = await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_2,
        FUTURE_DEADLINE,
      );
      expect(l.nullifiers.size()).toBe(2n);
    });

    it('records a verifier-checkable fulfilled entry for the challenge it answered, and no other', async () => {
      sim.privateState = issuerState;
      await sim.call('issue', COMMITMENT);
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      const { ledger: l } = await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      const record = pureCircuits.proofRecord(CHALLENGE_1, SCOPE, ENTITLEMENT_ID);
      expect(l.fulfilled.member(record)).toBe(true);
      expect(l.fulfilled.member(pureCircuits.proofRecord(CHALLENGE_2, SCOPE, ENTITLEMENT_ID))).toBe(
        false,
      );
      expect(
        l.fulfilled.member(pureCircuits.proofRecord(CHALLENGE_1, OTHER_SCOPE, ENTITLEMENT_ID)),
      ).toBe(false);
    });

    it('rejects a stale proof (deadline already in the past)', async () => {
      await expectRejects(
        () =>
          sim.call('proveEntitlement', SCOPE, ENTITLEMENT_ID, CHALLENGE_1, EPOCH_1, PAST_DEADLINE),
        'challenge expired',
      );
    });

    it('fails for the wrong holder secret, even with the real path handed in explicitly', async () => {
      const realPath = sim.ledger().entitlements.findPathForLeaf(COMMITMENT);
      if (realPath === undefined) throw new Error('test setup: path missing');
      sim.privateState = emptyPrivateState({
        holderSecret: OTHER_HOLDER_SECRET,
        entitlementSalt: SALT,
        scope: SCOPE,
        entitlementId: ENTITLEMENT_ID,
        entitlementPath: realPath,
      });
      await expectRejects(
        () =>
          sim.call(
            'proveEntitlement',
            SCOPE,
            ENTITLEMENT_ID,
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'path does not open to this entitlement',
      );
    });

    it('fails for the wrong salt (invalid opening), even with the real path handed in explicitly', async () => {
      const realPath = sim.ledger().entitlements.findPathForLeaf(COMMITMENT);
      if (realPath === undefined) throw new Error('test setup: path missing');
      sim.privateState = emptyPrivateState({
        holderSecret: HOLDER_SECRET,
        entitlementSalt: randomBytes(32),
        scope: SCOPE,
        entitlementId: ENTITLEMENT_ID,
        entitlementPath: realPath,
      });
      await expectRejects(
        () =>
          sim.call(
            'proveEntitlement',
            SCOPE,
            ENTITLEMENT_ID,
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'path does not open to this entitlement',
      );
    });

    it('fails for the wrong scope or entitlement id', async () => {
      await expectRejects(
        () =>
          sim.call(
            'proveEntitlement',
            OTHER_SCOPE,
            ENTITLEMENT_ID,
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'path does not open to this entitlement',
      );
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      await expectRejects(
        () =>
          sim.call(
            'proveEntitlement',
            SCOPE,
            randomBytes(32),
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'path does not open to this entitlement',
      );
    });

    it('fails once the commitment is revoked', async () => {
      sim.privateState = issuerState;
      await sim.call('revoke', COMMITMENT);
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      await expectRejects(
        () =>
          sim.call(
            'proveEntitlement',
            SCOPE,
            ENTITLEMENT_ID,
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'entitlement revoked',
      );
    });

    it('fails for a never-issued entitlement (no path in a fresh, empty tree)', async () => {
      const fresh = await deploy();
      fresh.privateState = holderStateFor(HOLDER_SECRET, SALT);
      await expectRejects(
        () =>
          fresh.call(
            'proveEntitlement',
            SCOPE,
            ENTITLEMENT_ID,
            CHALLENGE_1,
            EPOCH_1,
            FUTURE_DEADLINE,
          ),
        'entitlementPath witness',
      );
    });
  });

  describe('anonymity: proveEntitlement discloses a root, not which leaf', () => {
    it('two different holders can each prove membership against the same current root', async () => {
      await sim.call('issue', COMMITMENT);
      await sim.call('issue', OTHER_COMMITMENT);
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      const first = await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      sim.privateState = holderStateFor(
        OTHER_HOLDER_SECRET,
        OTHER_SALT,
        OTHER_SCOPE,
        OTHER_ENTITLEMENT_ID,
      );
      const second = await sim.call(
        'proveEntitlement',
        OTHER_SCOPE,
        OTHER_ENTITLEMENT_ID,
        CHALLENGE_2,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      // Both succeeded, and nothing public distinguishes "which leaf" either proof opened: the only
      // new public state either call added is one nullifier, which is a hash of (challenge, holder
      // secret, epoch) -- never the commitment, scope or entitlement id.
      expect(second.ledger.nullifiers.size()).toBe(2n);
      assertNotInPublicState(second.ledger, {
        commitment: COMMITMENT,
        otherCommitment: OTHER_COMMITMENT,
        holderSecret: HOLDER_SECRET,
        otherHolderSecret: OTHER_HOLDER_SECRET,
      });
      void first;
    });

    it('a path captured against an OLDER root still verifies after a later issue() (HistoricMerkleTree)', async () => {
      await sim.call('issue', COMMITMENT);
      const oldLedger = sim.ledger();
      const oldPath = oldLedger.entitlements.findPathForLeaf(COMMITMENT);
      if (oldPath === undefined) throw new Error('test setup: path missing');
      // A second, unrelated issuance changes the tree's CURRENT root.
      const { ledger: newLedger } = await sim.call('issue', OTHER_COMMITMENT);
      expect(newLedger.entitlements.root().field).not.toEqual(oldLedger.entitlements.root().field);
      sim.privateState = emptyPrivateState({
        holderSecret: HOLDER_SECRET,
        entitlementSalt: SALT,
        scope: SCOPE,
        entitlementId: ENTITLEMENT_ID,
        entitlementPath: oldPath,
      });
      const { ledger: l } = await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
      expect(l.nullifiers.size()).toBe(1n);
    });
  });

  describe('public-state privacy invariants', () => {
    it('never publishes the issuer secret, holder secret, salt, scope, entitlement id or challenge', async () => {
      await sim.call('issue', COMMITMENT);
      sim.privateState = holderStateFor(HOLDER_SECRET, SALT);
      await sim.call(
        'proveEntitlement',
        SCOPE,
        ENTITLEMENT_ID,
        CHALLENGE_1,
        EPOCH_1,
        FUTURE_DEADLINE,
      );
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
      // What IS public, by design (documented leakage, file header): issuer pk, revocation handle
      // (not the commitment), nullifier. The entitlements tree itself exposes no enumerable public
      // bytes through this decoded-ledger walker -- it has no `[Symbol.iterator]`, only root/path
      // queries -- which is exactly the anonymity property this milestone adds: an indexer can see
      // THAT a leaf was inserted (via issue()'s calldata) but collectPublicBytes over the resulting
      // STATE object alone cannot enumerate tree contents the way it could for a plain Set.
      const labels = collectPublicBytes(l)
        .map((b) => b.label)
        .sort();
      expect(labels).toEqual(['fulfilled[0]', 'issuer', 'nullifiers[0]', 'revokedHandles[0]']);
    });

    it('also holds when the issuer secret is short-entropy-looking (containment check)', async () => {
      // Guards against a secret being embedded inside a larger published value.
      const found = collectPublicBytes(sim.ledger()).some((b) =>
        Buffer.from(b.bytes).toString('hex').includes(Buffer.from(ISSUER_SK).toString('hex')),
      );
      expect(found).toBe(false);
    });
  });
});
