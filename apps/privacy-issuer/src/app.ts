/**
 * Privacy issuer service (plan sections 2 and 7). Runs on loopback / an internal network only;
 * the API talks to it with a shared-secret header (`internal-auth.ts`). M0 shipped the process
 * skeleton, `/health` and `/v1/issuer/info`. M5 (docs/M5_DESIGN.md) wires real `/v1/issue`,
 * `/v1/revoke` and `/v1/commitments/:commitment` routes against whatever `resolveSigner` below
 * resolves `ISSUER_SECRET_REF` to - today that is either `MidnightSimulationSigner` (a
 * `local-dev://` reference) or `NotConfiguredSigner` (everything else: unset, or a real
 * secret-backend scheme this build does not integrate with yet).
 *
 * Trust boundary reminders:
 * - Issuer signing keys are referenced via ISSUER_SECRET_REF and resolved from secret storage;
 *   they are never read from .env or logged. Only the redacted reference is ever returned.
 * - Only test networks; `env.ts` refuses mainnet regardless of other flags.
 * - The simulation signer makes no real chain calls either - see its own file header.
 */
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import underPressure from '@fastify/under-pressure';
import { AppError, isAppError, toHttpResponse } from '@veilcommerce/shared';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';

import { redactKeyRef } from './env.js';
import { INTERNAL_TOKEN_HEADER, registerInternalAuth } from './internal-auth.js';
import { ChainIssuerSigner } from './chain-issuer-signer.js';
import { MidnightSimulationSigner } from './midnight-simulation-signer.js';
import type { ChainSignerSettings } from './signer-mode.js';
import {
  resolveIssuerSecretKey,
  resolveWalletSeed,
  UnsupportedSecretBackendError,
} from './secret-resolver.js';
import { IssuerNotConfiguredError, NotConfiguredSigner, type IssuerSigner } from './signer.js';

export const ISSUER_MILESTONE = 'M5' as const;

/**
 * Resolves `ISSUER_SECRET_REF` into a real signer when it can, and otherwise returns an honestly
 * `not_configured` `NotConfiguredSigner` - never throws, so a deployment pointed at a real
 * vault/KMS scheme (not yet integrated) stays up and answers 503/`not_configured` rather than
 * crashing the whole process at boot, the same "fail closed but keep serving" shape unset
 * ISSUER_INTERNAL_TOKEN already has.
 */
async function resolveSigner(options: {
  issuerSecretRef: string | undefined;
  networkId: string;
  contractAddress: string | null;
  redactedKeyRef: string;
  chain: ChainSignerSettings | undefined;
}): Promise<IssuerSigner> {
  if (options.issuerSecretRef === undefined) {
    return new NotConfiguredSigner({
      networkId: options.networkId,
      contractAddress: options.contractAddress,
      redactedKeyRef: options.redactedKeyRef,
    });
  }
  try {
    const issuerSecretKey = resolveIssuerSecretKey(options.issuerSecretRef);
    if (options.chain !== undefined && options.contractAddress !== null) {
      return await ChainIssuerSigner.connect({
        networkId: options.networkId,
        redactedKeyRef: options.redactedKeyRef,
        endpoints: options.chain.endpoints,
        contractAddress: options.contractAddress,
        issuerSecretKey,
        walletSeed: resolveWalletSeed(options.chain.walletSeedRef, options.networkId ?? ''),
        privateStatePassword: options.chain.privateStatePassword,
      });
    }
    return await MidnightSimulationSigner.create(issuerSecretKey, {
      networkId: options.networkId,
      redactedKeyRef: options.redactedKeyRef,
    });
  } catch (error) {
    if (error instanceof UnsupportedSecretBackendError) {
      return new NotConfiguredSigner({
        networkId: options.networkId,
        contractAddress: options.contractAddress,
        redactedKeyRef: options.redactedKeyRef,
        reason: error.message,
      });
    }
    throw error;
  }
}

export interface BuildIssuerOptions {
  logLevel?: string | undefined;
  prettyLogs?: boolean | undefined;
  networkId?: string | undefined;
  contractAddress?: string | null | undefined;
  /** Raw ISSUER_SECRET_REF; redacted before it reaches any response or log. */
  issuerSecretRef?: string | undefined;
  /** ISSUER_INTERNAL_TOKEN. Undefined = issuer locked (503 on every protected route). */
  internalToken?: string | undefined;
  /** Chain submission settings; undefined keeps the in-process simulation. */
  chain?: ChainSignerSettings | undefined;
  /** Injected for tests; defaults to `NotConfiguredSigner`. */
  signer?: IssuerSigner | undefined;
}

const issuerStatusSchema = z.enum(['not_configured', 'ready', 'degraded', 'locked']);

export const issuerInfoResponseSchema = z.object({
  service: z.literal('privacy-issuer'),
  milestone: z.literal(ISSUER_MILESTONE),
  networkId: z.string(),
  contractAddress: z.string().nullable(),
  /** Redacted reference, e.g. "vault://***abcd". */
  keyRef: z.string(),
  status: issuerStatusSchema,
  implementation: z.string(),
  capabilities: z.object({
    issue: z.boolean(),
    revoke: z.boolean(),
    reconcile: z.boolean(),
  }),
});
export type IssuerInfoResponse = z.infer<typeof issuerInfoResponseSchema>;

const issueRequestSchema = z.object({
  storeId: z.string().min(1),
  credentialId: z.string().min(1),
  /** Opaque commitment, hex-encoded; never an email, SKU or amount (plan section 7). */
  commitment: z.string().min(1),
  issuanceId: z.string().min(1),
});

const revokeRequestSchema = z.object({
  storeId: z.string().min(1),
  credentialId: z.string().min(1),
  commitment: z.string().min(1),
  reason: z.enum(['refund_confirmed', 'chargeback_confirmed', 'operator_action']),
});

const submissionReceiptSchema = z.object({
  txId: z.string(),
  networkId: z.string(),
  contractAddress: z.string(),
  submittedAt: z.string(),
});

const commitmentParamsSchema = z.object({ commitment: z.string().min(1) });

const commitmentStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('absent') }),
  z.object({ state: z.literal('issued'), txId: z.string().optional() }),
  z.object({ state: z.literal('revoked'), txId: z.string().optional() }),
  z.object({ state: z.literal('unknown'), reason: z.string() }),
]);

function toReceiptDto(receipt: {
  txId: string;
  networkId: string;
  contractAddress: string;
  submittedAt: Date;
}): z.infer<typeof submissionReceiptSchema> {
  return {
    txId: receipt.txId,
    networkId: receipt.networkId,
    contractAddress: receipt.contractAddress,
    submittedAt: receipt.submittedAt.toISOString(),
  };
}

export async function buildIssuerApp(options: BuildIssuerOptions = {}): Promise<FastifyInstance> {
  const networkId = options.networkId ?? 'undeployed';
  const redactedKeyRef =
    options.issuerSecretRef !== undefined ? redactKeyRef(options.issuerSecretRef) : '***';
  const signer =
    options.signer ??
    (await resolveSigner({
      issuerSecretRef: options.issuerSecretRef,
      networkId,
      contractAddress: options.contractAddress ?? null,
      redactedKeyRef,
      chain: options.chain,
    }));

  const app = Fastify({
    logger: {
      level: options.logLevel ?? 'info',
      ...(options.prettyLogs
        ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
        : {}),
      redact: {
        paths: [
          'req.headers.authorization',
          `req.headers["${INTERNAL_TOKEN_HEADER}"]`,
          'ISSUER_SECRET_REF',
          '*.ISSUER_SECRET_REF',
          'ISSUER_INTERNAL_TOKEN',
          '*.ISSUER_INTERNAL_TOKEN',
          'seed',
          '*.seed',
          'mnemonic',
          '*.mnemonic',
        ],
        censor: '[redacted]',
      },
    },
    bodyLimit: 256 * 1024,
    trustProxy: false,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, { global: true });
  await app.register(sensible);
  await app.register(rateLimit, { max: 60, timeWindow: '1 minute' });
  await app.register(underPressure, { maxEventLoopDelay: 1000, exposeStatusRoute: false });

  registerInternalAuth(app, { token: options.internalToken, openPaths: ['/health'] });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (isAppError(error)) {
      const { statusCode, body } = toHttpResponse(error);
      return reply.status(statusCode).send(body);
    }
    if (error instanceof IssuerNotConfiguredError) {
      // Same class as an unset ISSUER_INTERNAL_TOKEN: the issuer process is up, but this
      // operation cannot run against whatever ISSUER_SECRET_REF currently resolves to (unset, or
      // a secret-backend scheme this build does not integrate with yet) - 503, not 501: the
      // feature exists (MidnightSimulationSigner, M5), this deployment's configuration does not
      // select it.
      const { statusCode, body } = toHttpResponse(
        new AppError('UPSTREAM_UNAVAILABLE', error.message),
      );
      return reply.status(statusCode).send(body);
    }
    const statusCode = typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (statusCode >= 500) {
      request.log.error({ err: error }, 'unhandled error');
    }
    return reply
      .status(statusCode)
      .send(
        toHttpResponse(statusCode >= 500 ? error : new AppError('BAD_REQUEST', error.message)).body,
      );
  });

  app.get(
    '/health',
    {
      schema: {
        response: {
          200: z.object({
            status: z.literal('ok'),
            service: z.literal('privacy-issuer'),
            milestone: z.literal(ISSUER_MILESTONE),
            networkId: z.string(),
            issuerKeyLoaded: z.boolean(),
          }),
        },
      },
    },
    async () => ({
      status: 'ok' as const,
      service: 'privacy-issuer' as const,
      milestone: ISSUER_MILESTONE,
      networkId,
      issuerKeyLoaded: signer.status !== 'not_configured',
    }),
  );

  app.get(
    '/v1/issuer/info',
    { schema: { response: { 200: issuerInfoResponseSchema } } },
    async (): Promise<IssuerInfoResponse> => {
      const description = signer.describe();
      const writable = description.status === 'ready';
      return {
        service: 'privacy-issuer',
        milestone: ISSUER_MILESTONE,
        networkId: description.networkId,
        contractAddress: description.contractAddress,
        keyRef: description.keyRef,
        status: description.status,
        implementation: description.implementation,
        capabilities: {
          issue: writable,
          revoke: writable,
          reconcile: description.status === 'ready' || description.status === 'degraded',
        },
      };
    },
  );

  app.post(
    '/v1/issue',
    { schema: { body: issueRequestSchema, response: { 200: submissionReceiptSchema } } },
    async (request) => toReceiptDto(await signer.issue(request.body)),
  );
  app.post(
    '/v1/revoke',
    { schema: { body: revokeRequestSchema, response: { 200: submissionReceiptSchema } } },
    async (request) => toReceiptDto(await signer.revoke(request.body)),
  );
  app.get(
    '/v1/commitments/:commitment',
    {
      schema: { params: commitmentParamsSchema, response: { 200: commitmentStateSchema } },
    },
    async (request) => signer.findByCommitment(request.params.commitment),
  );

  return app;
}
