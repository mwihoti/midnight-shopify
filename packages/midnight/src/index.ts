/**
 * @veilcommerce/midnight - configuration layer for the Midnight stack (M0).
 *
 * Scope in M0: the pinned SDK tuple, network-id and endpoint helpers that refuse mainnet, and the
 * Midnight.js 6 provider/config TYPES re-exported for the apps. No wallet, proving or transaction
 * code lives here yet: real issuance is apps/privacy-issuer (M5) and the buyer-side flow is M5.
 *
 * Generated contract bindings live in contracts/purchase-entitlement/src/managed/ (gitignored;
 * `pnpm contracts:compile`) and are exposed by @veilcommerce/contracts-purchase-entitlement.
 */
import type {
  MidnightConfig,
  MidnightProviders,
  NetworkId,
} from '@midnightntwrk/midnight-js-types';
import {
  KNOWN_MIDNIGHT_NETWORK_IDS,
  isMainnetNetworkId,
  midnightNetworkIdSchema,
} from '@veilcommerce/config';

export { MIDNIGHT_TOOLCHAIN, CONTRACT_BINDINGS, type MidnightToolchain } from './toolchain.js';
export type { MidnightConfig, MidnightProviders, NetworkId };
export { PurchaseEntitlementSimulation, type CommitmentLedgerState } from './simulation.js';

export const MIDNIGHT_PACKAGE_STATUS =
  'M5: adds the in-process purchase-entitlement simulation backend (./simulation.js); real devnet/Preview providers and wallet connection are still not implemented' as const;

/** Network ids this MVP may talk to. `mainnet` is intentionally absent. */
export const ALLOWED_MIDNIGHT_NETWORK_IDS = KNOWN_MIDNIGHT_NETWORK_IDS.filter(
  (id) => !isMainnetNetworkId(id),
);
export type AllowedMidnightNetworkId = Exclude<
  (typeof KNOWN_MIDNIGHT_NETWORK_IDS)[number],
  'mainnet'
>;

/** The local standalone devnet id used by the official Compose harness and by all tests. */
export const DEFAULT_MIDNIGHT_NETWORK_ID = 'undeployed' as const satisfies AllowedMidnightNetworkId;

export class MidnightNetworkError extends Error {
  override readonly name = 'MidnightNetworkError';
}

/**
 * Parse and validate a Midnight network id (lowercase slug) and refuse anything that looks like
 * mainnet. Mainnet is out of MVP scope entirely (plan section 7), regardless of APP_ENV flags.
 */
export function parseNetworkId(raw: string | undefined): NetworkId {
  const value = raw === undefined || raw.trim() === '' ? DEFAULT_MIDNIGHT_NETWORK_ID : raw;
  const parsed = midnightNetworkIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new MidnightNetworkError(
      `MIDNIGHT_NETWORK_ID "${raw}" is invalid: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  if (isMainnetNetworkId(parsed.data)) {
    throw new MidnightNetworkError(
      `Midnight mainnet ("${parsed.data}") is out of scope for the MVP; use one of ${ALLOWED_MIDNIGHT_NETWORK_IDS.join(', ')}`,
    );
  }
  return parsed.data;
}

/**
 * Read MIDNIGHT_NETWORK_ID from the given env (default `process.env`), defaulting to `undeployed`
 * when unset and refusing mainnet. Never returns a mainnet id.
 */
export function networkIdFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): NetworkId {
  return parseNetworkId(env['MIDNIGHT_NETWORK_ID']);
}

/** Default transaction TTL passed to Midnight.js (`MidnightConfig.ttlSeconds`), as in the official examples. */
export const DEFAULT_TX_TTL_SECONDS = 3600;

/** Build the Midnight.js 6 `MidnightConfig` from env. Replaces the removed `setNetworkId()` global. */
export function midnightConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): MidnightConfig {
  return { networkId: networkIdFromEnv(env), ttlSeconds: DEFAULT_TX_TTL_SECONDS };
}

/** Service endpoints required by Midnight.js providers. */
export interface MidnightEndpoints {
  readonly networkId: NetworkId;
  readonly nodeUrl: string;
  readonly indexerUrl: string;
  readonly indexerWsUrl: string;
  readonly proofServerUrl: string;
}

/**
 * Known endpoint presets (docs.midnight.network "networks and environments", 2026-12-10).
 * `undeployed` = the standalone Compose network in contracts/purchase-entitlement/compose.midnight.yml.
 * `preview` is the only Midnight-hosted, token-free public test network; `preprod` needs a
 * Blockfrost project id and is therefore not preset here.
 */
export const MIDNIGHT_ENDPOINT_PRESETS: Readonly<
  Record<'undeployed' | 'preview', MidnightEndpoints>
> = {
  undeployed: {
    networkId: 'undeployed',
    nodeUrl: 'http://127.0.0.1:9944',
    indexerUrl: 'http://127.0.0.1:8088/api/v4/graphql',
    indexerWsUrl: 'ws://127.0.0.1:8088/api/v4/graphql/ws',
    proofServerUrl: 'http://127.0.0.1:6300',
  },
  preview: {
    networkId: 'preview',
    nodeUrl: 'https://rpc.preview.midnight.network',
    indexerUrl: 'https://indexer.preview.midnight.network/api/v4/graphql',
    indexerWsUrl: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
    // Proving stays local (or in the user's wallet); there is no hosted proof server.
    proofServerUrl: 'http://127.0.0.1:6300',
  },
};

const requireUrl = (
  name: string,
  value: string | undefined,
  protocols: readonly string[],
): string => {
  if (value === undefined || value.trim() === '') {
    throw new MidnightNetworkError(`${name} is required`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MidnightNetworkError(`${name} is not a valid URL: "${value}"`);
  }
  if (!protocols.includes(url.protocol)) {
    throw new MidnightNetworkError(
      `${name} must use ${protocols.join(' or ')}, got "${url.protocol}"`,
    );
  }
  return value;
};

/**
 * Resolve endpoints from env (MIDNIGHT_NODE_URL, MIDNIGHT_INDEXER_URL, MIDNIGHT_INDEXER_WS_URL,
 * MIDNIGHT_PROOF_SERVER_URL), falling back to the preset for the selected network id when one exists.
 * Refuses mainnet via {@link networkIdFromEnv}.
 */
export function endpointsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): MidnightEndpoints {
  const networkId = networkIdFromEnv(env);
  const preset =
    networkId === 'undeployed' || networkId === 'preview'
      ? MIDNIGHT_ENDPOINT_PRESETS[networkId]
      : undefined;
  const pick = (
    key: keyof Omit<MidnightEndpoints, 'networkId'>,
    envKey: string,
  ): string | undefined => env[envKey] ?? preset?.[key];
  return {
    networkId,
    nodeUrl: requireUrl('MIDNIGHT_NODE_URL', pick('nodeUrl', 'MIDNIGHT_NODE_URL'), [
      'http:',
      'https:',
      'ws:',
      'wss:',
    ]),
    indexerUrl: requireUrl('MIDNIGHT_INDEXER_URL', pick('indexerUrl', 'MIDNIGHT_INDEXER_URL'), [
      'http:',
      'https:',
    ]),
    indexerWsUrl: requireUrl(
      'MIDNIGHT_INDEXER_WS_URL',
      pick('indexerWsUrl', 'MIDNIGHT_INDEXER_WS_URL'),
      ['ws:', 'wss:'],
    ),
    proofServerUrl: requireUrl(
      'MIDNIGHT_PROOF_SERVER_URL',
      pick('proofServerUrl', 'MIDNIGHT_PROOF_SERVER_URL'),
      ['http:', 'https:'],
    ),
  };
}

/**
 * Validate an endpoint set for a TEST network (kept from the M0 placeholder API). Refuses mainnet.
 */
export function assertTestNetworkEndpoints(endpoints: MidnightEndpoints): MidnightEndpoints {
  return { ...endpoints, networkId: parseNetworkId(endpoints.networkId) };
}
