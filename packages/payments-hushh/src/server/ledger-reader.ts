// Read-only access to the two Hushh contracts through a midnight-js PublicDataProvider (the Midnight
// indexer) or any injected StateReader (tests use the compact-runtime simulator).
//
// PRIVACY / SECRETS: the indexer URL may carry a Blockfrost project id (`?project_id=`) on preprod. This
// module never logs, throws or embeds the URL: provider errors are wrapped in AppError(UPSTREAM_UNAVAILABLE)
// whose message is fixed and whose `cause` has every configured URL redacted before it is attached.
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { AppError } from '@veilcommerce/shared';

import {
  readContractState,
  type NameRecord,
  type StateReader,
} from '../../vendor/hushh-sdk/src/client.js';
import * as Registry from '../../vendor/hushh-sdk/src/contracts/registry.js';
import * as Vault from '../../vendor/hushh-sdk/src/contracts/vault.js';
import { resolveRecipient } from '../../vendor/hushh-sdk/src/resolve.js';
import type { ObservedTip } from './classify.js';
import type { ResolvedHushhNetwork } from './network.js';
import { isSimulatedHushhSource } from './simulation.js';

export type { NameRecord, StateReader };

export interface IndexerStateReaderOptions {
  /** HUSHH_INDEXER_URL, e.g. http://localhost:8088/api/v4/graphql (preprod: with ?project_id=...). */
  readonly queryURL: string;
  /** HUSHH_INDEXER_WS_URL, e.g. ws://localhost:8088/api/v4/graphql/ws */
  readonly subscriptionURL: string;
}

export interface DisposableStateReader extends StateReader {
  dispose(): Promise<void>;
}

/** Strip every configured URL (and any `project_id=` value) from a message before it can be logged. */
export function redactIndexerSecrets(message: string, urls: readonly string[]): string {
  let out = message;
  for (const url of urls) {
    if (url.length > 0) out = out.split(url).join('[redacted indexer url]');
  }
  return out.replace(/project_id=[^&\s'"]+/gi, 'project_id=[redacted]');
}

function sanitizeCause(cause: unknown, urls: readonly string[]): Error {
  const name = cause instanceof Error ? cause.name : 'Error';
  const message = cause instanceof Error ? cause.message : String(cause);
  const safe = new Error(redactIndexerSecrets(message, urls));
  safe.name = name;
  return safe;
}

/**
 * StateReader over the Midnight indexer (midnight-js 5 `indexerPublicDataProvider`). Construction is lazy
 * on the provider side; call `dispose()` to close the websocket when the worker shuts down.
 */
export function createIndexerStateReader(opts: IndexerStateReaderOptions): DisposableStateReader {
  const urls = [opts.queryURL, opts.subscriptionURL];
  const provider = indexerPublicDataProvider({
    queryURL: opts.queryURL,
    subscriptionURL: opts.subscriptionURL,
  });
  return {
    async queryContractState(address: string) {
      try {
        return await provider.queryContractState(address);
      } catch (cause) {
        throw new AppError('UPSTREAM_UNAVAILABLE', 'Hushh indexer query failed', {
          cause: sanitizeCause(cause, urls),
        });
      }
    },
    dispose: () => provider.dispose(),
  };
}

/**
 * What the adapter needs from the chain; HushhLedgerReader is the real one, tests may stub it. A source
 * fed by anything other than a real indexer MUST set `simulation: true` + `simulationLabel` (see
 * simulation.ts); `createHushhAdapter` refuses such a source outside explicitly allowed local use.
 */
export interface HushhStateSource {
  readonly network: ResolvedHushhNetwork;
  readonly simulation?: boolean | undefined;
  readonly simulationLabel?: string | undefined;
  resolveRecipient(input: string): Promise<NameRecord | null>;
  tip(commitment: bigint): Promise<ObservedTip | null>;
}

export class HushhLedgerReader implements HushhStateSource {
  /** Propagated from the underlying StateReader: true only for the in-process simulated chain. */
  readonly simulation: boolean;
  readonly simulationLabel: string | undefined;

  constructor(
    readonly network: ResolvedHushhNetwork,
    private readonly reader: StateReader,
  ) {
    const marker = isSimulatedHushhSource(reader) ? reader : null;
    this.simulation = marker !== null;
    this.simulationLabel = marker?.simulationLabel;
  }

  private async state(address: string, contract: string): Promise<unknown> {
    let data: unknown;
    try {
      data = await readContractState(this.reader, address);
    } catch (cause) {
      if (cause instanceof AppError) throw cause;
      throw new AppError('UPSTREAM_UNAVAILABLE', `could not read ${contract} state`, {
        cause: sanitizeCause(cause, []),
      });
    }
    if (data === null || data === undefined) {
      throw new AppError('UPSTREAM_UNAVAILABLE', `${contract} contract not found on-chain`, {
        details: { contract, address, networkId: this.network.networkId },
      });
    }
    return data;
  }

  async vaultLedger(): Promise<Vault.Ledger> {
    return Vault.ledger(
      (await this.state(this.network.vault, 'hushh_vault')) as Parameters<typeof Vault.ledger>[0],
    );
  }

  async registryLedger(): Promise<Registry.Ledger> {
    return Registry.ledger(
      (await this.state(this.network.registry, 'night_registry')) as Parameters<
        typeof Registry.ledger
      >[0],
    );
  }

  /** `.night` name, `@handle` or email -> passport record (fresh tipPk / boxPk), or null. */
  async resolveRecipient(input: string): Promise<NameRecord | null> {
    return resolveRecipient(await this.registryLedger(), input);
  }

  /** The vault's tip under `commitment`, or null when nobody deposited under it yet. */
  async tip(commitment: bigint): Promise<ObservedTip | null> {
    const ledger = await this.vaultLedger();
    if (!ledger.tips.member(commitment)) return null;
    const t = ledger.tips.lookup(commitment);
    return { amount: t.amount, claimed: t.claimed };
  }
}
