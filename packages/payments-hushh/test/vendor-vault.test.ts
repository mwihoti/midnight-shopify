// Port of upstream packages/sdk/test/vault.test.ts (commit 451c67c) run against OUR Compact 0.36.1
// build of contracts/hushh_vault.compact. Only import paths and strict-TS non-null assertions changed.
import { beforeEach, describe, expect, it } from 'vitest';

import * as Vault from '../vendor/hushh-sdk/src/contracts/vault.js';
import { randomBytes32 } from '../vendor/hushh-sdk/src/hex.js';
import { deriveKeys, linkKeys, newLinkSecret } from '../vendor/hushh-sdk/src/keys.js';
import { newTip, pendingTotal, scanInbox, sealTip } from '../vendor/hushh-sdk/src/notes.js';
import {
  holder,
  makeVaultWitnesses,
  withSecret,
  type NoteSecret,
} from '../vendor/hushh-sdk/src/witnesses.js';
import { Simulator } from '../vendor/hushh-sdk/test/simulator.js';

const WALLET = { bytes: new Uint8Array(32).fill(0xaa) };

let secret: ReturnType<typeof holder<NoteSecret>>;
let sim: Simulator<Vault.Ledger>;
const alice = deriveKeys(randomBytes32());
const bob = deriveKeys(randomBytes32());

async function send(amount: bigint, to: { tipPk: bigint; boxPublicKey: Uint8Array }) {
  const t = newTip(to.tipPk, amount);
  await sim.call('deposit', t.commitment, amount, sealTip(t, to.boxPublicKey));
  return t;
}

function claimAs(sk: Uint8Array, rho: bigint) {
  return withSecret(secret, { sk, rho }, () => sim.call('claim', WALLET));
}

beforeEach(async () => {
  secret = holder<NoteSecret>();
  sim = await Simulator.create(Vault.Contract, makeVaultWitnesses(secret), Vault.ledger);
});

describe('deposit', () => {
  it('records the tip, inbox entry and vault balance', async () => {
    const t = await send(5_000_000n, bob);
    const l = sim.ledger();
    expect(l.tip_count).toBe(1n);
    expect(l.vault_balance).toBe(5_000_000n);
    expect(l.tips.lookup(t.commitment)).toEqual({ amount: 5_000_000n, claimed: false });
    expect(l.inbox.lookup(0n).commitment).toBe(t.commitment);
  });

  it('rejects zero amounts and reused commitments', async () => {
    const t = newTip(bob.tipPk, 1n);
    await expect(
      sim.call('deposit', t.commitment, 0n, sealTip(t, bob.boxPublicKey)),
    ).rejects.toThrow(/positive/);
    await sim.call('deposit', t.commitment, 1n, sealTip(t, bob.boxPublicKey));
    await expect(
      sim.call('deposit', t.commitment, 1n, sealTip(t, bob.boxPublicKey)),
    ).rejects.toThrow(/already used/);
  });
});

describe('inbox scanning', () => {
  it('finds only the tips sealed to me, with on-chain amounts', async () => {
    await send(1_000_000n, bob);
    await send(2_000_000n, alice);
    await send(3_000_000n, bob);
    const mine = scanInbox(sim.ledger(), bob);
    expect(mine.map((t) => t.amount)).toEqual([1_000_000n, 3_000_000n]);
    expect(pendingTotal(mine)).toBe(4_000_000n);
    expect(scanInbox(sim.ledger(), alice).map((t) => t.amount)).toEqual([2_000_000n]);
  });

  it('ignores a ciphertext whose commitment is not bound to my key', async () => {
    // Attacker seals a note to bob but commits it to their own key.
    const t = newTip(alice.tipPk, 9n);
    await sim.call('deposit', t.commitment, 9n, sealTip(t, bob.boxPublicKey));
    expect(scanInbox(sim.ledger(), bob)).toEqual([]);
  });
});

describe('claim', () => {
  it('pays out once and marks the tip claimed', async () => {
    const t = await send(7_000_000n, bob);
    const { effects } = await claimAs(bob.tipKey, t.rho);
    const l = sim.ledger();
    expect(l.tips.lookup(t.commitment).claimed).toBe(true);
    expect(l.vault_balance).toBe(0n);
    expect(effects).toBeDefined();
    expect(scanInbox(l, bob)[0]!.claimed).toBe(true);
  });

  it('rejects a second claim of the same tip', async () => {
    const t = await send(1n, bob);
    await claimAs(bob.tipKey, t.rho);
    await expect(claimAs(bob.tipKey, t.rho)).rejects.toThrow(/already claimed/);
  });

  it('rejects a claimer who does not know the note secret', async () => {
    const t = await send(1n, bob);
    // The sender knows rho but not bob's tip key.
    await expect(claimAs(alice.tipKey, t.rho)).rejects.toThrow(/unknown tip/);
    await expect(claimAs(bob.tipKey, t.rho + 1n)).rejects.toThrow(/unknown tip/);
  });

  it('rejects claiming with no secret loaded', async () => {
    await send(1n, bob);
    await expect(sim.call('claim', WALLET)).rejects.toThrow(/no secret is loaded/);
  });
});

describe('claim links', () => {
  it('lets whoever holds the link find and claim the tip', async () => {
    const link = newLinkSecret();
    const k = linkKeys(link);
    const t = await send(4_000_000n, { tipPk: k.tipPk, boxPublicKey: k.boxPublicKey });
    const [found] = scanInbox(sim.ledger(), k);
    expect(found!.commitment).toBe(t.commitment);
    await claimAs(k.tipKey, found!.rho);
    expect(sim.ledger().tips.lookup(t.commitment).claimed).toBe(true);
  });
});

describe('VeilCommerce flow: server-chosen rho', () => {
  // In the store the SERVER draws rho and computes the commitment for the merchant's tipPk; the buyer
  // only seals and deposits. The merchant must still be the only party able to claim.
  it('a deposit built from a server-chosen rho is found by the merchant and claimable only by them', async () => {
    const merchant = bob;
    const rho = 0x5eed_c0ffee_1234_5678_9abc_def0_1357_9bdf_2468_ace0_1122_3344_5566_77n; // < 31 bytes
    const commitment = Vault.pureCircuits.note_commitment(merchant.tipPk, rho);
    const amount = 2_500_000n;
    // Buyer side: seal the (rho, amount) note to the merchant's box key and deposit.
    await sim.call('deposit', commitment, amount, sealTip({ rho, amount }, merchant.boxPublicKey));
    expect(sim.ledger().tips.lookup(commitment)).toEqual({ amount, claimed: false });
    const [found] = scanInbox(sim.ledger(), merchant);
    expect(found).toMatchObject({ commitment, rho, amount, claimed: false });
    // Knowing rho alone (the buyer, or our server) is not enough to claim.
    await expect(claimAs(alice.tipKey, rho)).rejects.toThrow(/unknown tip/);
    await claimAs(merchant.tipKey, rho);
    expect(sim.ledger().tips.lookup(commitment).claimed).toBe(true);
  });
});
