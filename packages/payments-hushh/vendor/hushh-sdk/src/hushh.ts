// High-level entry point.
//
//   const reader = Hushh.reader({ network: 'preprod', publicDataProvider });
//   await reader.resolve('@alice');                    // no wallet needed
//
//   const hushh = await Hushh.connect({ network: 'preprod', providers, zkAssets });
//   await hushh.pay({ to: '@alice', amount: 5_000_000n });
//   const { link } = await hushh.payLink({ amount: 1_000_000n });
//   const { tips, cursor } = await hushh.scan(keys);
//   await hushh.claim(tips[0], keys.tipKey, walletAddressBytes);

import * as Vault from './contracts/vault.js';
import * as Registry from './contracts/registry.js';
import {
  RegistryClient,
  VaultClient,
  nameForOwner,
  readContractState,
  type NameRecord,
  type SentTip,
  type StateReader,
  type TxResult,
} from './client.js';
import { compiledRegistry, compiledVault } from './compiled.js';
import { linkKeys, type PassportKeys } from './keys.js';
import { decodeLinkSecret, encodeLinkSecret } from './links.js';
import { getNetwork, type HushhNetwork, type NetworkId } from './networks.js';
import { inboxCursor, scanInbox, type OwnedTip } from './notes.js';
import { resolveRecipient } from './resolve.js';
import { holder, type NoteSecret } from './witnesses.js';

export type HushhContract = 'hushh_vault' | 'night_registry';
export type NetworkInput = NetworkId | 'local' | HushhNetwork;

export interface HushhReaderOptions {
  network: NetworkInput;
  /** Any midnight-js PublicDataProvider (e.g. indexerPublicDataProvider). */
  publicDataProvider: StateReader;
}

export interface HushhConnectOptions {
  network: NetworkInput;
  /**
   * midnight-js providers for a contract. Called once per contract because the
   * zkConfigProvider (and usually the private state store) is per contract.
   */
  providers: (contract: HushhContract) => any | Promise<any>;
  /** Where each contract's compiled ZK assets live (directory in Node, URL path in the browser). */
  zkAssets: Record<HushhContract, string>;
}

/** A payment target: a name / X handle / email, or an already-resolved record. */
export type PayTarget = string | Pick<NameRecord, 'tipPk' | 'boxPk'>;

export interface ScanResult {
  tips: OwnedTip[];
  /** Pass back as `fromIndex` to scan only newer inbox entries. */
  cursor: bigint;
}

/** Read-only access: resolve recipients, scan inboxes, inspect claim links. No wallet. */
export class HushhReader {
  readonly network: HushhNetwork;

  protected constructor(network: NetworkInput, protected readonly pdp: StateReader) {
    this.network = getNetwork(network);
  }

  async registryLedger(): Promise<Registry.Ledger> {
    const s = await readContractState(this.pdp, this.network.registry);
    if (!s) throw new Error(`night_registry not found at ${this.network.registry} on ${this.network.networkId}`);
    return Registry.ledger(s);
  }

  async vaultLedger(): Promise<Vault.Ledger> {
    const s = await readContractState(this.pdp, this.network.vault);
    if (!s) throw new Error(`hushh_vault not found at ${this.network.vault} on ${this.network.networkId}`);
    return Vault.ledger(s);
  }

  /** "@alice" | "alice" | "alice.night" | "ada@example.com" -> record, or null. */
  async resolve(input: string): Promise<NameRecord | null> {
    return resolveRecipient(await this.registryLedger(), input);
  }

  /** The .night record owned by these passport keys, if any. */
  async nameFor(keys: Pick<PassportKeys, 'nameOwner'>): Promise<NameRecord | null> {
    return nameForOwner(await this.registryLedger(), keys.nameOwner);
  }

  /** Tips addressed to these keys, oldest first. Needs only the view (box) key and tipPk. */
  async scan(
    keys: Pick<PassportKeys, 'tipPk' | 'boxSecretKey'>,
    opts: { fromIndex?: bigint } = {},
  ): Promise<ScanResult> {
    const l = await this.vaultLedger();
    return { tips: scanInbox(l, keys, opts), cursor: inboxCursor(l) };
  }

  /** The tip behind an encoded claim link (null if not on-chain yet) and its claim key. */
  async findLink(link: string): Promise<{ tip: OwnedTip | null; tipKey: Uint8Array }> {
    const k = linkKeys(decodeLinkSecret(link));
    const [tip] = scanInbox(await this.vaultLedger(), { tipPk: k.tipPk, boxSecretKey: k.boxSecretKey });
    return { tip: tip ?? null, tipKey: k.tipKey };
  }

  static reader(opts: HushhReaderOptions): HushhReader {
    return new HushhReader(opts.network, opts.publicDataProvider);
  }

  static async connect(opts: HushhConnectOptions): Promise<Hushh> {
    const network = getNetwork(opts.network);
    const vaultSecret = holder<NoteSecret>();
    const nameSecret = holder<Uint8Array>();
    const [vp, rp] = await Promise.all([opts.providers('hushh_vault'), opts.providers('night_registry')]);
    const [vault, registry] = await Promise.all([
      VaultClient.connect(vp, compiledVault(vaultSecret, opts.zkAssets.hushh_vault), network.vault, vaultSecret),
      RegistryClient.connect(
        rp,
        compiledRegistry(nameSecret, opts.zkAssets.night_registry),
        network.registry,
        nameSecret,
      ),
    ]);
    return new Hushh(network, rp.publicDataProvider, vault, registry);
  }
}

/** Full client: everything in HushhReader, plus transactions through a connected wallet. */
export class Hushh extends HushhReader {
  /** @internal use Hushh.connect */
  constructor(
    network: HushhNetwork,
    pdp: StateReader,
    /** Low-level vault client (deposit / claim). */
    readonly vault: VaultClient,
    /** Low-level registry client (register / link / unlink). */
    readonly registry: RegistryClient,
  ) {
    super(network, pdp);
  }

  /** Pay a registered passport. Only the recipient can claim. */
  async pay(p: { to: PayTarget; amount: bigint }): Promise<SentTip & { to: NameRecord | null }> {
    let record: NameRecord | null = null;
    let target: Pick<NameRecord, 'tipPk' | 'boxPk'>;
    if (typeof p.to === 'string') {
      record = await this.resolve(p.to);
      if (!record) throw new Error(`No Hushh passport found for "${p.to}"`);
      target = record;
    } else {
      target = p.to;
    }
    const sent = await this.vault.sendTip(p.amount, { tipPk: target.tipPk, boxPk: target.boxPk });
    return { ...sent, to: record };
  }

  /**
   * Pay anyone: returns an encoded claim `link` secret. Whoever holds it can
   * claim, so deliver it privately. Build your own URL around it.
   */
  async payLink(p: { amount: bigint }): Promise<SentTip & { link: string }> {
    const { linkSecret, ...sent } = await this.vault.sendLink(p.amount);
    return { ...sent, link: encodeLinkSecret(linkSecret) };
  }

  /** Claim one of your tips to a wallet's 32-byte unshielded address. */
  claim(tip: Pick<OwnedTip, 'rho'>, tipKey: Uint8Array, recipientAddress: Uint8Array): Promise<TxResult> {
    return this.vault.claim(tip, tipKey, recipientAddress);
  }

  /** Claim the tip behind an encoded claim link. */
  async claimLink(link: string, recipientAddress: Uint8Array): Promise<TxResult & { amount: bigint }> {
    const { tip, tipKey } = await this.findLink(link);
    if (!tip) throw new Error("This link's tip was not found on-chain yet. Try again in a few seconds.");
    if (tip.claimed) throw new Error('This tip was already claimed.');
    const r = await this.vault.claim(tip, tipKey, recipientAddress);
    return { ...r, amount: tip.amount };
  }
}
