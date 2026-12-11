// SIMULATION ONLY: compiled hello-world (official counter) contract run under compact-runtime.
// Proves the compile -> generated JS -> Vitest path with real compiler artifacts; no proofs.
import { describe, expect, it } from 'vitest';

import { Contract, ledger } from '../src/managed/hello-world/contract/index.js';
import { Sim } from './sim.js';

describe('hello-world counter (compact-runtime simulation)', () => {
  it('starts at zero', async () => {
    const sim = await Sim.deploy({ contract: new Contract({}), ledger, privateState: {} });
    expect(sim.ledger().round).toBe(0n);
  });

  it('increments the public counter once per call', async () => {
    const sim = await Sim.deploy({ contract: new Contract({}), ledger, privateState: {} });
    const first = await sim.call('increment');
    expect(first.ledger.round).toBe(1n);
    const second = await sim.call('increment');
    expect(second.ledger.round).toBe(2n);
    expect(sim.ledger().round).toBe(2n);
  });

  it('exposes the increment circuit as provable (has a ZK key slot)', async () => {
    const contract = new Contract({});
    expect(Object.keys(contract.provableCircuits)).toEqual(['increment']);
  });
});
