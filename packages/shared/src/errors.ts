/**
 * Standardized error codes shared by the API, worker, issuer and web app (plan section 5:
 * "standardized error codes"). Every code maps to exactly one HTTP status so handlers never
 * improvise status codes.
 */
export const ERROR_CODES = {
  VALIDATION_FAILED: 400,
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  WEBHOOK_SIGNATURE_INVALID: 401,
  FORBIDDEN: 403,
  TENANT_SCOPE_VIOLATION: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  /**
   * The payment provider has no webhooks (chain-watched adapters such as `hushh`; settlement is
   * discovered by polling the adapter's `getInvoice`). 405 rather than 400: the webhook ingress
   * route exists for every provider so a misrouted delivery gets a loud, deterministic answer, but
   * no body could ever be accepted there, so it is not a validation failure of this request.
   */
  PAYMENT_WEBHOOKS_UNSUPPORTED: 405,
  CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_STATE_TRANSITION: 409,
  DUPLICATE_EVENT: 409,
  GONE: 410,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  UNPROCESSABLE: 422,
  PAYMENT_EXCEPTION: 422,
  /**
   * The merchant's configured settlement recipient could not be resolved at invoice time (e.g. a
   * Hushh `.night` name / handle / email missing from the night_registry). 422 rather than 404:
   * the addressed resource (order / attempt) exists; it is the merchant's configuration that
   * cannot be processed, and the buyer should see "merchant cannot accept this method right now".
   */
  PAYMENT_RECIPIENT_UNRESOLVED: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  NOT_IMPLEMENTED: 501,
  UPSTREAM_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
export type HttpStatus = (typeof ERROR_CODES)[ErrorCode];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_CODES, value);
}

export function httpStatusFor(code: ErrorCode): HttpStatus {
  return ERROR_CODES[code];
}

export interface AppErrorOptions {
  /** Safe, non-sensitive structured details to return to the client. */
  details?: Record<string, unknown> | undefined;
  /** Underlying error; never serialized to clients. */
  cause?: unknown;
  /** Override the default HTTP status for this code (rare). */
  httpStatus?: number | undefined;
}

/**
 * Application error with a stable machine-readable code. Messages must not contain secrets,
 * raw provider payloads or PII; put diagnostic context in `cause` which stays server-side.
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message?: string, options: AppErrorOptions = {}) {
    super(
      message ?? defaultMessage(code),
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.code = code;
    this.httpStatus = options.httpStatus ?? ERROR_CODES[code];
    this.details = options.details;
  }

  /** Convenience factory: `AppError.of('NOT_FOUND', 'store not found')`. */
  static of(code: ErrorCode, message?: string, options?: AppErrorOptions): AppError {
    return new AppError(code, message, options);
  }

  static notImplemented(feature: string, milestone: string): AppError {
    return new AppError(
      'NOT_IMPLEMENTED',
      `${feature} is not implemented yet (planned for ${milestone})`,
      {
        details: { milestone },
      },
    );
  }

  toJSON(): ErrorBody {
    return toErrorBody(this);
  }
}

/** `details` shape of a 409 raised by a uniqueness rule on one field (`email`, `slug`, ...). */
export interface ConflictDetails extends Record<string, unknown> {
  field: string;
}

/**
 * 409 CONFLICT for a unique field that is already taken (M1 design §3.4 / §4.2:
 * `users_email_unique` -> `conflictError('email')`, store slug -> `conflictError('slug')`). The
 * message names the field only; clients key on `details.field` to show the error next to the input.
 */
export function conflictError(field: string, message?: string, cause?: unknown): AppError {
  return new AppError('CONFLICT', message ?? `${field} is already taken`, {
    details: { field } satisfies ConflictDetails,
    cause,
  });
}

/** Narrow an unknown error to a field conflict, optionally for one specific field. */
export function isConflictOnField(error: unknown, field?: string): error is AppError {
  if (!isAppError(error) || error.code !== 'CONFLICT') return false;
  const actual = error.details?.['field'];
  return typeof actual === 'string' && (field === undefined || actual === field);
}

export function isAppError(value: unknown): value is AppError {
  return (
    value instanceof AppError ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { name?: unknown }).name === 'AppError' &&
      isErrorCode((value as { code?: unknown }).code))
  );
}

/** Wire format returned by HTTP handlers. */
export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface HttpErrorResponse {
  statusCode: number;
  body: ErrorBody;
}

export function toErrorBody(error: AppError): ErrorBody {
  const body: ErrorBody = { error: { code: error.code, message: error.message } };
  if (error.details !== undefined) {
    body.error.details = error.details;
  }
  return body;
}

/**
 * Convert any thrown value into an HTTP response. Unknown errors become opaque 500s so internal
 * messages (stack traces, SQL, provider payloads) never leak.
 */
export function toHttpResponse(error: unknown): HttpErrorResponse {
  if (isAppError(error)) {
    return { statusCode: error.httpStatus, body: toErrorBody(error) };
  }
  return {
    statusCode: ERROR_CODES.INTERNAL,
    body: { error: { code: 'INTERNAL', message: defaultMessage('INTERNAL') } },
  };
}

function defaultMessage(code: ErrorCode): string {
  switch (code) {
    case 'VALIDATION_FAILED':
      return 'Request failed validation';
    case 'BAD_REQUEST':
      return 'Bad request';
    case 'UNAUTHENTICATED':
      return 'Authentication required';
    case 'WEBHOOK_SIGNATURE_INVALID':
      return 'Webhook signature could not be verified';
    case 'FORBIDDEN':
      return 'Forbidden';
    case 'TENANT_SCOPE_VIOLATION':
      return 'Resource is outside the caller tenant scope';
    case 'NOT_FOUND':
      return 'Resource not found';
    case 'METHOD_NOT_ALLOWED':
      return 'Method not allowed';
    case 'PAYMENT_WEBHOOKS_UNSUPPORTED':
      return 'This payment provider does not deliver webhooks; settlement is discovered by polling';
    case 'CONFLICT':
      return 'Conflict';
    case 'IDEMPOTENCY_CONFLICT':
      return 'Idempotency key was already used with a different payload';
    case 'INVALID_STATE_TRANSITION':
      return 'Invalid state transition';
    case 'DUPLICATE_EVENT':
      return 'Event was already processed';
    case 'GONE':
      return 'Resource is no longer available';
    case 'PAYLOAD_TOO_LARGE':
      return 'Payload too large';
    case 'UNSUPPORTED_MEDIA_TYPE':
      return 'Unsupported media type';
    case 'UNPROCESSABLE':
      return 'Request could not be processed';
    case 'PAYMENT_EXCEPTION':
      return 'Payment requires manual review';
    case 'PAYMENT_RECIPIENT_UNRESOLVED':
      return 'The merchant payment recipient could not be resolved';
    case 'RATE_LIMITED':
      return 'Too many requests';
    case 'INTERNAL':
      return 'Internal server error';
    case 'NOT_IMPLEMENTED':
      return 'Not implemented';
    case 'UPSTREAM_UNAVAILABLE':
      return 'Upstream service unavailable';
  }
}
