/**
 * Privacy issuer service (plan sections 2 and 7). Runs on loopback / an internal network only;
 * the API talks to it with a shared-secret header (`internal-auth.ts`). M0 ships the process
 * skeleton, `/health`, `/v1/issuer/info` and honest 501 routes for issue/revoke.
 *
 * Trust boundary reminders:
 * - Issuer signing keys are referenced via ISSUER_SECRET_REF and resolved from secret storage;
 *   they are never read from .env or logged. Only the redacted reference is ever returned.
 * - Only test networks; `env.ts` refuses mainnet regardless of other flags.
 * - No signing and no chain calls exist in this milestone (`NotConfiguredSigner`).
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
import { IssuerNotConfiguredError, NotConfiguredSigner, type IssuerSigner } from './signer.js';

export const ISSUER_MILESTONE = 'M0' as const;

export interface BuildIssuerOptions {
  logLevel?: string | undefined;
  prettyLogs?: boolean | undefined;
  networkId?: string | undefined;
  contractAddress?: string | null | undefined;
  /** Raw ISSUER_SECRET_REF; redacted before it reaches any response or log. */
  issuerSecretRef?: string | undefined;
  /** ISSUER_INTERNAL_TOKEN. Undefined = issuer locked (503 on every protected route). */
  internalToken?: string | undefined;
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

export async function buildIssuerApp(options: BuildIssuerOptions = {}): Promise<FastifyInstance> {
  const networkId = options.networkId ?? 'undeployed';
  const redactedKeyRef =
    options.issuerSecretRef !== undefined ? redactKeyRef(options.issuerSecretRef) : '***';
  const signer =
    options.signer ??
    new NotConfiguredSigner({
      networkId,
      contractAddress: options.contractAddress ?? null,
      redactedKeyRef,
    });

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
      const { statusCode, body } = toHttpResponse(
        new AppError('NOT_IMPLEMENTED', error.message, { details: { milestone: 'M5' } }),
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
            issuerKeyLoaded: z.literal(false),
          }),
        },
      },
    },
    async () => ({
      status: 'ok' as const,
      service: 'privacy-issuer' as const,
      milestone: ISSUER_MILESTONE,
      networkId,
      // Honest: no signing key material is loaded in the M0 skeleton.
      issuerKeyLoaded: false as const,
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

  app.post('/v1/issue', async () => {
    throw AppError.notImplemented('credential issuance', 'M5');
  });
  app.post('/v1/revoke', async () => {
    throw AppError.notImplemented('credential revocation', 'M5');
  });
  app.get('/v1/commitments/:commitment', async () => {
    throw AppError.notImplemented('commitment reconciliation lookup', 'M5');
  });

  return app;
}
