/**
 * `PUT /v1/uploads/:token` - the DEVELOPMENT upload sink of M2 design §7.3 and ADR-0012 decision 3.
 *
 * It exists because a Vercel function cannot take file bodies (ADR-0010: 4.5 MB limit, no streaming
 * in the `inject()` bridge) and because local development, CI and Playwright have no object storage.
 * The `fs` and `memory` drivers therefore point their upload intents at this route instead of at R2,
 * so the browser code is identical on every driver.
 *
 * It is a development affordance, and every one of these guards is load-bearing:
 *
 * - **registered only for a non-durable port.** `routes/v1/index.ts` registers this module only when
 *   `isNonDurableStoragePort(app.storage.port)`; under `s3` the route does not exist at all (404).
 * - **refuses unless `APP_ENV=local` or `NODE_ENV=test`.** `createStorage` already refuses to build a
 *   non-durable port elsewhere, so this is the second, per-request statement of the same rule.
 * - **its own encapsulated plugin scope with its own content-type parser**, the way `useRawBody` does
 *   for `/v1/webhooks`. `@fastify/multipart` is NOT a dependency and must not become one.
 * - **cookie-less: the token IS the credential.** The handler never reads `request.user`, so there is
 *   no ambient authority to abuse - which is why the route is listed EXPLICITLY (by its route
 *   template, not by a pattern) in `CSRF_EXEMPT_ROUTES`.
 * - **`content-length` AND the streamed length are both checked against the ceiling**, so a liar in
 *   `content-length` cannot force an unbounded read: the declared length is refused up front, the
 *   parser's `bodyLimit` stops the stream, and `acceptSinkUpload` re-checks the bytes it received
 *   against the token's own (possibly lower) `maxBytes`.
 * - **a replayed nonce is refused** by `consumeSinkToken` (409 CONFLICT), and the route is still rate
 *   limited.
 *
 * A sink token embeds the object key, so the token is as sensitive as the key: neither the URL nor
 * the token is ever logged (THREAT_MODEL T17; `LOG_REDACT_PATHS` and `redactSensitiveUrl`).
 */
import type { ApiEnv } from '@veilcommerce/config';
import { AppError } from '@veilcommerce/shared';
import type { NonDurableStoragePort } from '@veilcommerce/storage';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

/** Uploads are bigger than a JSON mutation but still per-IP: generous, not unlimited. */
export const UPLOAD_SINK_RATE_LIMIT = { max: 60, timeWindow: '1 minute' } as const;

/** Path of the sink route, inside the `/v1` prefix. */
export const UPLOAD_SINK_ROUTE_PATH = '/uploads/:token';

/**
 * The same rule as `nonDurableStorageViolations` in `@veilcommerce/config`, asked per request:
 * `APP_ENV` has no `test` member (M2 design §11, wave A deviation 16), so a test run says so
 * through `NODE_ENV`.
 */
export function uploadSinkAllowed(env: Pick<ApiEnv, 'APP_ENV' | 'NODE_ENV'>): boolean {
  return env.APP_ENV === 'local' || env.NODE_ENV === 'test';
}

export interface UploadSinkRouteOptions {
  /** The active non-durable port; `routes/v1/index.ts` has already narrowed it. */
  port: NonDurableStoragePort;
}

/** The token is opaque here: `verifySinkToken` is the only thing that interprets it. */
const sinkTokenParamsSchema = z.object({ token: z.string().min(1).max(4096) });

/** Deliberately carries no key, no URL and no token - only what the browser needs to continue. */
export const sinkUploadResponseSchema = z.object({
  /** Bytes the sink actually stored, as the server counted them. */
  sizeBytes: z.number().int().nonnegative(),
  contentType: z.string(),
});

function tooLarge(maxBytes: number, reason: string): AppError {
  return new AppError('PAYLOAD_TOO_LARGE', `an upload may be at most ${maxBytes} bytes`, {
    details: { reason, maxBytes },
  });
}

export const uploadSinkRoutes: FastifyPluginAsyncZod<UploadSinkRouteOptions> = async (
  app,
  options,
) => {
  const { port } = options;
  const maxBytes = app.env.MAX_SINK_UPLOAD_BYTES;

  /**
   * Refusal #1, in `onRequest`: the DECLARED length, before a byte is read and before the parser
   * runs. The parser's own `bodyLimit` below would also refuse this, but only with a bare framework
   * 413 - checking here is what gives the client a machine-readable reason, and it keeps the
   * refusal true even if the parser's limit is ever raised above the sink ceiling.
   */
  app.addHook('onRequest', async (request) => {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw tooLarge(maxBytes, 'content_length_exceeds_max');
    }
  });

  // Own parser in an encapsulated scope: raw bytes of any content type, with a body limit of its
  // own. Nothing outside this plugin sees it (the same mechanism `useRawBody` relies on).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: maxBytes },
    (_request, body, done) => {
      done(null, Buffer.isBuffer(body) ? body : Buffer.from(body));
    },
  );

  app.put(
    UPLOAD_SINK_ROUTE_PATH,
    {
      config: { rateLimit: UPLOAD_SINK_RATE_LIMIT },
      schema: { params: sinkTokenParamsSchema, response: { 200: sinkUploadResponseSchema } },
    },
    async (request) => {
      if (!uploadSinkAllowed(app.env)) {
        // Unreachable in practice (`createStorage` refuses a non-durable driver outside local/test),
        // which is exactly why it is asserted here too rather than assumed.
        throw new AppError('FORBIDDEN', 'the development upload sink is not available here', {
          details: { reason: 'sink_not_allowed', appEnv: app.env.APP_ENV },
        });
      }

      const body: unknown = request.body;
      if (!Buffer.isBuffer(body)) {
        throw new AppError('BAD_REQUEST', 'the upload sink expects a raw request body', {
          details: { reason: 'empty_body' },
        });
      }
      // Refusal #2: the length actually RECEIVED, whatever `content-length` claimed. (Refusal #3 is
      // the parser's `bodyLimit` above, which stops the stream itself; refusal #4 is inside
      // `acceptSinkUpload`, against the token's own `maxBytes`, which may be lower than this route's
      // because an intent can clamp the ceiling down.)
      if (body.byteLength > maxBytes) throw tooLarge(maxBytes, 'body_exceeds_max');

      // Verifies the signature in constant time, refuses an expired token, burns the nonce (a
      // replay is 409 CONFLICT) and only then stores the bytes under the key the token carries.
      const head = await port.acceptSinkUpload(
        request.params.token,
        new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
      );

      // No key, no token, no URL in the log line.
      request.log.info(
        { driver: port.driver, sizeBytes: head.sizeBytes },
        'development upload sink accepted an object',
      );
      return { sizeBytes: head.sizeBytes, contentType: head.contentType };
    },
  );
};
