/**
 * Error envelope + Fastify error handler.
 *
 * Every error leaving this service has the shape
 *   { error: { code, message, requestId, details? } }
 * where `code` is one of @veilcommerce/shared ERROR_CODES. Stack traces, SQL, provider payloads
 * and other internals are never serialized; they stay in the server log keyed by requestId.
 */
import {
  AppError,
  ERROR_CODES,
  type ErrorBody,
  type ErrorCode,
  isAppError,
  toHttpResponse,
} from '@veilcommerce/shared';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';
import { ZodError } from 'zod';

export interface ApiErrorBody {
  error: ErrorBody['error'] & { requestId: string };
}

export interface ErrorHandlerOptions {
  /**
   * When true (local/sandbox only), 5xx envelopes include `details.cause` with the underlying
   * error message to speed up debugging. Never enabled when NODE_ENV=production; stacks are
   * never included in any mode.
   */
  exposeInternalErrors: boolean;
}

/** Framework / @fastify/sensible status codes mapped onto our stable codes. */
const STATUS_TO_CODE: Readonly<Record<number, ErrorCode>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  410: 'GONE',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
  501: 'NOT_IMPLEMENTED',
  503: 'UPSTREAM_UNAVAILABLE',
};

export function withRequestId(body: ErrorBody, requestId: string): ApiErrorBody {
  return { error: { ...body.error, requestId } };
}

function sendAppError(reply: FastifyReply, requestId: string, error: AppError): FastifyReply {
  const { statusCode, body } = toHttpResponse(error);
  return reply.status(statusCode).send(withRequestId(body, requestId));
}

function zodIssueList(error: ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)',
    message: issue.message,
  }));
}

export function createErrorHandler(options: ErrorHandlerOptions) {
  return function errorHandler(
    error: FastifyError | Error,
    request: FastifyRequest,
    reply: FastifyReply,
  ): FastifyReply {
    const requestId = request.id;

    // 1. Request schema validation (fastify-type-provider-zod attaches the Zod issues).
    if (hasZodFastifySchemaValidationErrors(error)) {
      return sendAppError(
        reply,
        requestId,
        new AppError('VALIDATION_FAILED', 'Request failed validation', {
          details: {
            issues: error.validation.map((issue) => ({
              path: issue.instancePath,
              message: issue.message,
            })),
          },
        }),
      );
    }

    // 2. A ZodError thrown directly from a handler (manual `schema.parse(...)`).
    if (error instanceof ZodError) {
      return sendAppError(
        reply,
        requestId,
        new AppError('VALIDATION_FAILED', 'Request failed validation', {
          details: { issues: zodIssueList(error) },
        }),
      );
    }

    // 3. Our own domain errors carry their status and safe details.
    if (isAppError(error)) {
      if (error.httpStatus >= 500) {
        request.log.error({ err: error, requestId }, error.message);
      }
      return sendAppError(reply, requestId, error);
    }

    // 4. A response failed to match its declared schema: that is a server bug, hide it.
    if (isResponseSerializationError(error)) {
      request.log.error({ err: error, requestId }, 'response serialization failed');
      return sendAppError(reply, requestId, new AppError('INTERNAL'));
    }

    // 5. Framework errors (404/413/415/429, @fastify/sensible httpErrors, JSON parse failures).
    const statusCode =
      'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error, requestId }, 'unhandled error');
      const details = options.exposeInternalErrors ? { cause: error.message } : undefined;
      return sendAppError(reply, requestId, new AppError('INTERNAL', undefined, { details }));
    }

    const code = STATUS_TO_CODE[statusCode] ?? 'BAD_REQUEST';
    return sendAppError(
      reply,
      requestId,
      new AppError(code, error.message, { httpStatus: statusCode }),
    );
  };
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return sendAppError(
    reply,
    request.id,
    new AppError('NOT_FOUND', `Route ${request.method} ${request.url.split('?')[0]} not found`),
  );
}

export { ERROR_CODES };
