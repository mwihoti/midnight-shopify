/**
 * The HTTP API, served by Next.js (M1 design §1, §5.1; ADR-0010).
 *
 * Every request under `/api/*` is handed to the Fastify instance from `@veilcommerce/api`
 * (`lib/api/instance.ts`, one cached `buildServer()` per process) through `app.inject()`, and the
 * reply is converted back into a Web `Response`. Fastify sees `/health`, `/v1/auth/login`, ...
 * exactly as it would on its own port, so the route contract (`apps/api/routes.md`) is unchanged.
 *
 * Two answers never reach Fastify:
 *
 * - `GET` / `HEAD /api/health` is liveness and is answered statically here, before `getApi()` is
 *   touched, so it does not depend on Postgres (with Neon scale-to-zero the first probe after a
 *   suspend must not be a 503). `/api/ready` and everything else go through the instance.
 * - A request that declares (`content-length`) a body larger than Fastify's `bodyLimit`
 *   (`MAX_BODY_BYTES`, 1 MiB) gets `413 PAYLOAD_TOO_LARGE` without the stream being read.
 *
 * Hardening rules live in `lib/api/bridge.ts` (pure, unit tested): `/api` prefix stripped,
 * hop-by-hop and `x-veil-*` headers dropped, body only for methods that have one, client IP taken
 * from the forwarding headers only on Vercel or when the API env's `TRUST_PROXY` names a proxy,
 * every `set-cookie` re-emitted separately, `HEAD` without a body. When the instance cannot be
 * built (bad env, unreachable Postgres, refused login) the handler answers
 * `503 { error: { code: 'UPSTREAM_UNAVAILABLE', ... } }` and the next request retries.
 *
 * Node runtime (Fastify, pino, postgres), never cached, 30 s budget (`maxDuration`; the Hobby
 * plan allows up to 300 s, but no request here should take anywhere near 30).
 */
import {
  BODYLESS_METHODS,
  exceedsBodyLimit,
  isStaticHealthRequest,
  payloadTooLargeBody,
  requestIdFor,
  staticHealthResponse,
  toInjectOptions,
  toResponse,
  trustedClientIp,
  upstreamUnavailableBody,
} from '@/lib/api/bridge';
import { getApi } from '@/lib/api/instance';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const NO_STORE = { 'cache-control': 'no-store' } as const;

async function handle(request: Request): Promise<Response> {
  const requestId = requestIdFor(request.headers);

  if (isStaticHealthRequest(request.method, request.url)) {
    return staticHealthResponse(request.method, requestId);
  }

  if (exceedsBodyLimit(request.headers)) {
    return Response.json(payloadTooLargeBody(requestId), {
      status: 413,
      headers: { ...NO_STORE, 'x-request-id': requestId },
    });
  }

  let app;
  try {
    app = await getApi();
  } catch {
    // Logged once (redacted) by getApi; the cache is already cleared for the next attempt.
    return Response.json(upstreamUnavailableBody(requestId), {
      status: 503,
      headers: { ...NO_STORE, 'x-request-id': requestId },
    });
  }

  const bodyBuffer = BODYLESS_METHODS.has(request.method.toUpperCase())
    ? undefined
    : Buffer.from(await request.arrayBuffer());

  const options = toInjectOptions(request, {
    bodyBuffer,
    trustedIp: trustedClientIp(request.headers, {
      onVercel: process.env.VERCEL === '1',
      trustProxy: app.env.TRUST_PROXY,
    }),
  });

  const response = await app.inject(options);

  return toResponse(response, { method: request.method });
}

export {
  handle as GET,
  handle as POST,
  handle as PUT,
  handle as PATCH,
  handle as DELETE,
  handle as OPTIONS,
  handle as HEAD,
};
