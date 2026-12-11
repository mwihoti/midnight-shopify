/**
 * Shared-secret check for API -> issuer calls (plan section 7: issuer runs on an isolated
 * network; section 9: least-privilege service credentials).
 *
 * M0 PLACEHOLDER. A static bearer-style header is the minimum viable control for a loopback or
 * private-network service. Before the issuer leaves a single host it should be upgraded to mTLS
 * or per-request signatures with replay protection; this hook is the seam where that goes.
 *
 * Behaviour:
 *  - `/health` is always open (liveness probes carry no secret).
 *  - If no token is configured the issuer is LOCKED: every protected route answers 503 with a
 *    clear message. Fail closed, never open.
 *  - Otherwise the request must carry `x-veilcommerce-internal-token` equal to the configured
 *    value; compared in constant time. Missing or wrong -> 401 UNAUTHENTICATED. The value is
 *    never logged (redacted in the Fastify logger config).
 */
import { timingSafeEqual } from 'node:crypto';

import { AppError } from '@veilcommerce/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';

export const INTERNAL_TOKEN_HEADER = 'x-veilcommerce-internal-token';

export interface InternalAuthOptions {
  readonly token: string | undefined;
  /** Paths (exact match) that bypass the check. */
  readonly openPaths?: readonly string[] | undefined;
}

export function tokensMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Still run a comparison so timing does not reveal the length mismatch path cheaply.
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function headerValue(request: FastifyRequest): string | undefined {
  const raw = request.headers[INTERNAL_TOKEN_HEADER];
  if (Array.isArray(raw)) {
    return raw[0];
  }
  return raw;
}

export function registerInternalAuth(app: FastifyInstance, options: InternalAuthOptions): void {
  const openPaths = new Set(options.openPaths ?? ['/health']);
  const configured = options.token;

  app.addHook('onRequest', async (request) => {
    const path = request.url.split('?')[0] ?? request.url;
    if (openPaths.has(path)) {
      return;
    }
    if (configured === undefined) {
      throw new AppError(
        'UPSTREAM_UNAVAILABLE',
        'issuer is locked: ISSUER_INTERNAL_TOKEN is not configured, refusing all internal calls',
        { details: { reason: 'internal_token_not_configured' } },
      );
    }
    const presented = headerValue(request);
    if (presented === undefined || presented.length === 0) {
      throw new AppError('UNAUTHENTICATED', `missing ${INTERNAL_TOKEN_HEADER} header`);
    }
    if (!tokensMatch(presented, configured)) {
      throw new AppError('UNAUTHENTICATED', 'invalid internal token');
    }
  });
}
