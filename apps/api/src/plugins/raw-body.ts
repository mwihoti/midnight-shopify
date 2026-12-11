/**
 * Raw-body preservation for webhook ingress (plan section 6, step 3).
 *
 * Payment providers sign the exact bytes they send. Re-serialising a parsed JSON object breaks
 * the signature, so inside the `/v1/webhooks` scope we replace Fastify's default parsers with a
 * catch-all that keeps the body as a Buffer and exposes it as `request.rawBody`. Handlers (M3)
 * call `adapter.verifyWebhook(request.rawBody, headers, accountRef)` first and only then parse.
 *
 * `useRawBody` is a plain function (not an encapsulated plugin) so the caller decides which
 * Fastify scope the parser applies to.
 */
import type { FastifyInstance } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    /** Exact request bytes; only set inside scopes where {@link useRawBody} was applied. */
    rawBody?: Buffer;
  }
}

export const WEBHOOK_BODY_LIMIT_BYTES = 512 * 1024;

export function useRawBody(instance: FastifyInstance): void {
  instance.removeAllContentTypeParsers();
  instance.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: WEBHOOK_BODY_LIMIT_BYTES },
    (request, body, done) => {
      const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
      request.rawBody = buffer;
      done(null, buffer);
    },
  );
}
