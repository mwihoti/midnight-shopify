import { resolve } from 'node:path';

import { redactServerEnv } from '@veilcommerce/config';
import { endpointsFromEnv } from '@veilcommerce/midnight';
import { config as loadDotenv } from 'dotenv';

import { buildIssuerApp } from './app.js';
import { resolveChainSettings } from './signer-mode.js';
import { isLoopbackHost, loadIssuerEnv, redactKeyRef } from './env.js';

loadDotenv({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

async function main(): Promise<void> {
  // Validates the shared schema, the issuer extras, and refuses mainnet unconditionally.
  const env = loadIssuerEnv();

  const app = await buildIssuerApp({
    logLevel: env.LOG_LEVEL,
    prettyLogs: env.NODE_ENV !== 'production',
    networkId: env.MIDNIGHT_NETWORK_ID,
    contractAddress: env.MIDNIGHT_CONTRACT_ADDRESS ?? null,
    issuerSecretRef: env.ISSUER_SECRET_REF,
    internalToken: env.ISSUER_INTERNAL_TOKEN,
    chain: resolveChainSettings({
      contractAddress: env.MIDNIGHT_CONTRACT_ADDRESS,
      walletSeedRef: env.MIDNIGHT_WALLET_SEED_REF,
      privateStatePassword: env.MIDNIGHT_PRIVATE_STATE_PASSWORD,
      endpoints: endpointsFromEnv(process.env),
    }),
  });

  app.log.debug({ env: redactServerEnv(env) }, 'effective configuration');
  app.log.warn(
    {
      networkId: env.MIDNIGHT_NETWORK_ID,
      contractAddress: env.MIDNIGHT_CONTRACT_ADDRESS ?? null,
      keyRef: redactKeyRef(env.ISSUER_SECRET_REF),
      internalAuth: env.ISSUER_INTERNAL_TOKEN === undefined ? 'LOCKED (no token)' : 'enabled',
    },
    'privacy-issuer M5: ISSUER_SECRET_REF resolves to a real signer only for local-dev:// ' +
      '(in-process simulation, no chain); every other scheme stays not_configured',
  );
  if (!isLoopbackHost(env.ISSUER_BIND_HOST)) {
    app.log.warn(
      { host: env.ISSUER_BIND_HOST },
      'ISSUER_BIND_HOST is not loopback; make sure this interface is a private network only',
    );
  }

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  // Loopback by default: the issuer must never be reachable from the public internet.
  await app.listen({ port: env.PRIVACY_ISSUER_PORT, host: env.ISSUER_BIND_HOST });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
