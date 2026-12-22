import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { PurchaseEntitlementSimulation } from './simulation.js';

const issuerSecretKey = new Uint8Array(32).fill(7);
const commitmentA = new Uint8Array(32).fill(1);
const commitmentB = new Uint8Array(32).fill(2);

/** Each test generates real proofs; the default 5 s is too tight under a parallel turbo run. */
const SIM_TIMEOUT_MS = 120_000;

describe('PurchaseEntitlementSimulation', () => {
  it(
    'starts with every commitment absent',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      expect(sim.findByCommitment(commitmentA)).toBe('absent');
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'issue() makes a commitment findable as issued, not absent or revoked',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      await sim.issue(commitmentA);
      expect(sim.findByCommitment(commitmentA)).toBe('issued');
      expect(sim.findByCommitment(commitmentB)).toBe('absent');
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'revoke() moves an issued commitment to revoked',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      await sim.issue(commitmentA);
      await sim.revoke(commitmentA);
      expect(sim.findByCommitment(commitmentA)).toBe('revoked');
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'revoking a commitment that was never issued still succeeds (the contract trusts the authorised issuer, not tree membership, for revoke)',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      await sim.revoke(commitmentA);
      expect(sim.findByCommitment(commitmentA)).toBe('absent');
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'rejects double revocation',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      await sim.issue(commitmentA);
      await sim.revoke(commitmentA);
      await expect(sim.revoke(commitmentA)).rejects.toThrow('already revoked');
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'never leaks the issuer secret key or a revoked commitment via the raw ledger',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      await sim.issue(commitmentA);
      await sim.revoke(commitmentA);
      const ledger = sim.ledger();
      expect([...ledger.revokedHandles]).not.toContainEqual(commitmentA);
      expect(ledger.issuer).not.toEqual(issuerSecretKey);
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'rotateIssuer() changes who may issue/revoke next',
    async () => {
      const sim = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      const newSecretKey = new Uint8Array(randomBytes(32));
      const { pureCircuits } = await import('@veilcommerce/contracts-purchase-entitlement');
      await sim.rotateIssuer(pureCircuits.deriveIssuerPk(newSecretKey));
      await expect(sim.issue(commitmentA)).rejects.toThrow('not issuer');
    },
    SIM_TIMEOUT_MS,
  );

  it(
    'two independent deployments do not share state',
    async () => {
      const simA = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      const simB = await PurchaseEntitlementSimulation.deploy(issuerSecretKey);
      await simA.issue(commitmentA);
      expect(simA.findByCommitment(commitmentA)).toBe('issued');
      expect(simB.findByCommitment(commitmentA)).toBe('absent');
    },
    SIM_TIMEOUT_MS,
  );
});
