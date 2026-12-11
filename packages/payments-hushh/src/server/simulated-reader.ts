// SIMULATION (tests and local demos only): an in-process Hushh chain built on the vendored compact-runtime
// Simulator, exposing the REAL compiled vault and registry modules (our Compact 0.36.1 build) through the
// same `StateReader` interface the indexer provider implements. No node, indexer, prover or docker: token
// effects (receiveUnshielded / sendUnshielded) are recorded, not settled, and proofs are not generated.
//
// Never wire this into a running server. The guard is mechanical, not a comment: `stateReader` carries the
// simulation marker (`simulation: true`, `simulationLabel`), `HushhLedgerReader` propagates it, and
// `createHushhAdapter` refuses a marked source unless `allowSimulation: true` is passed under APP_ENV=local,
// in which case the adapter reports `isSimulation: true` and the label.
import { attesterPublicKey, newAttesterSecret } from '../../vendor/hushh-sdk/src/attestation.js';
import type { StateReader } from '../../vendor/hushh-sdk/src/client.js';
import * as Registry from '../../vendor/hushh-sdk/src/contracts/registry.js';
import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import type { PassportKeys } from '../../vendor/hushh-sdk/src/keys.js';
import { nameToBytes } from '../../vendor/hushh-sdk/src/names.js';
import type { SealedNote } from '../../vendor/hushh-sdk/src/notes.js';
import {
  holder,
  makeRegistryWitnesses,
  makeVaultWitnesses,
  withSecret,
  type NoteSecret,
} from '../../vendor/hushh-sdk/src/witnesses.js';
import { Simulator } from '../../vendor/hushh-sdk/test/simulator.js';
import type { ResolvedHushhNetwork } from './network.js';
import { SIMULATED_HUSHH_LABEL, type HushhSimulationMarker } from './simulation.js';

export { SIMULATED_HUSHH_LABEL, isSimulatedHushhSource } from './simulation.js';

export interface SimulatedDeposit {
  readonly commitment: bigint;
  readonly amount: bigint;
  readonly ct: SealedNote;
}

export class SimulatedHushhChain {
  readonly label = SIMULATED_HUSHH_LABEL;
  readonly network: ResolvedHushhNetwork;
  /**
   * Behaves like a midnight-js PublicDataProvider's queryContractState for the two simulated addresses,
   * and declares itself a simulation (`createHushhAdapter` refuses it without `allowSimulation: true`).
   */
  readonly stateReader: StateReader & HushhSimulationMarker;
  /** Every call made so far (circuit name + address), for assertions. */
  readonly calls: Array<{ contract: 'hushh_vault' | 'night_registry'; circuit: string }> = [];

  private constructor(
    private readonly vault: Simulator<Vault.Ledger>,
    private readonly registry: Simulator<Registry.Ledger>,
    private readonly vaultSecret: ReturnType<typeof holder<NoteSecret>>,
    private readonly nameSecret: ReturnType<typeof holder<Uint8Array>>,
  ) {
    this.network = {
      networkId: 'undeployed',
      vault: vault.address.toLowerCase(),
      registry: registry.address.toLowerCase(),
    };
    const byAddress = new Map<string, Simulator<unknown>>([
      [this.network.vault, vault],
      [this.network.registry, registry],
    ]);
    this.stateReader = {
      simulation: true,
      simulationLabel: SIMULATED_HUSHH_LABEL,
      // Mirrors the shape readContractState() consumes: `read.contractState.deserialize(...).data`.
      // The simulator holds live state objects, so "deserialize" just returns them (no era handling).
      queryContractState: async (address: string) => {
        const sim = byAddress.get(address.toLowerCase());
        if (!sim) return null;
        return { contractState: { deserialize: () => ({ data: sim.stateData() }) } };
      },
    };
  }

  static async create(): Promise<SimulatedHushhChain> {
    const vaultSecret = holder<NoteSecret>();
    const nameSecret = holder<Uint8Array>();
    const attester = newAttesterSecret();
    const vault = await Simulator.create<Vault.Ledger>(
      Vault.Contract,
      makeVaultWitnesses(vaultSecret),
      Vault.ledger,
    );
    const registry = await Simulator.create<Registry.Ledger>(
      Registry.Contract,
      makeRegistryWitnesses(nameSecret),
      Registry.ledger,
      attesterPublicKey(attester),
    );
    return new SimulatedHushhChain(vault, registry, vaultSecret, nameSecret);
  }

  /** Merchant side: `register_name(name, tipPk, boxPk)` proving ownership with the passport name secret. */
  async registerName(name: string, keys: PassportKeys): Promise<void> {
    this.calls.push({ contract: 'night_registry', circuit: 'register_name' });
    await withSecret(this.nameSecret, keys.nameSecret, () =>
      this.registry.call('register_name', nameToBytes(name), keys.tipPk, keys.boxPublicKey),
    );
  }

  /** Buyer side: `deposit(commitment, amount, ct)`; the simulator records receiveUnshielded(NIGHT). */
  async deposit(d: SimulatedDeposit): Promise<unknown> {
    this.calls.push({ contract: 'hushh_vault', circuit: 'deposit' });
    const { effects } = await this.vault.call('deposit', d.commitment, d.amount, d.ct);
    return effects;
  }

  /** Merchant side: `claim(recipient)` with the note secret (sk = tipKey, rho). Returns recorded effects. */
  async claim(tipKey: Uint8Array, rho: bigint, recipientAddress: Uint8Array): Promise<unknown> {
    this.calls.push({ contract: 'hushh_vault', circuit: 'claim' });
    const { effects } = await withSecret(this.vaultSecret, { sk: tipKey, rho }, () =>
      this.vault.call('claim', { bytes: recipientAddress }),
    );
    return effects;
  }

  vaultLedger(): Vault.Ledger {
    return this.vault.ledger();
  }

  registryLedger(): Registry.Ledger {
    return this.registry.ledger();
  }

  /**
   * Everything the two contracts expose publicly, as one searchable string, for "secret never on-chain"
   * assertions: every exported ledger field walked through the typed decoders (fields as 64-hex, bytes
   * as hex, counters as decimals) plus the runtime's own `toString()` rendering of the raw state values.
   */
  publicStateDump(): string {
    const out: string[] = [];
    const v = this.vaultLedger();
    out.push(`tip_count=${v.tip_count}`, `vault_balance=${v.vault_balance}`);
    for (const [c, t] of v.tips) out.push(`tip:${hex64(c)}:${t.amount}:${t.claimed}`);
    for (const [i, e] of v.inbox) {
      out.push(
        `inbox:${i}:${hex64(e.commitment)}:${hex(e.ct.epk)}:${hex(e.ct.nonce)}:${hex(e.ct.box)}`,
      );
    }
    const r = this.registryLedger();
    out.push(`name_count=${r.name_count}`, `attester=${r.attester.x}:${r.attester.y}`);
    for (const [name, rec] of r.names) {
      out.push(
        `name:${hex(name)}:${hex64(rec.owner)}:${hex64(rec.tip_pk)}:${hex(rec.enc_pk)}:${hex(rec.social)}:${hex(rec.email)}:${rec.index}`,
      );
    }
    for (const [k, n] of r.socials) out.push(`social:${hex(k)}:${hex(n)}`);
    for (const [k, n] of r.emails) out.push(`email:${hex(k)}:${hex(n)}`);
    for (const raw of [this.vault.stateData(), this.registry.stateData()] as unknown[]) {
      const s = raw as { toString?: (compact?: boolean) => string };
      if (typeof s.toString === 'function') out.push(s.toString(true));
    }
    return out.join('\n');
  }
}

function hex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

function hex64(field: bigint): string {
  return field.toString(16).padStart(64, '0');
}
