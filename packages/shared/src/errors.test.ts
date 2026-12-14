import { describe, expect, it } from 'vitest';

import {
  AppError,
  ERROR_CODES,
  conflictError,
  httpStatusFor,
  isAppError,
  isConflictOnField,
  isErrorCode,
  toHttpResponse,
} from './errors.js';
import {
  all,
  andThen,
  err,
  fromPromise,
  isErr,
  isOk,
  map,
  mapErr,
  ok,
  tryCatch,
  unwrap,
  unwrapOr,
} from './result.js';

describe('AppError', () => {
  it('maps codes to HTTP statuses with default messages', () => {
    const error = new AppError('NOT_FOUND');
    expect(error.httpStatus).toBe(404);
    expect(error.message).toBe('Resource not found');
    expect(isAppError(error)).toBe(true);
    expect(httpStatusFor('RATE_LIMITED')).toBe(429);
    expect(isErrorCode('CONFLICT')).toBe(true);
    expect(isErrorCode('nope')).toBe(false);
  });

  it('serialises safe details only and keeps cause server-side', () => {
    const cause = new Error('SELECT * FROM secrets failed');
    const error = AppError.of('VALIDATION_FAILED', 'bad slug', {
      details: { field: 'slug' },
      cause,
    });
    const response = toHttpResponse(error);
    expect(response.statusCode).toBe(400);
    expect(response.body).toEqual({
      error: { code: 'VALIDATION_FAILED', message: 'bad slug', details: { field: 'slug' } },
    });
    expect(JSON.stringify(response.body)).not.toContain('secrets');
    expect(error.cause).toBe(cause);
  });

  it('turns unknown errors into opaque 500s', () => {
    const response = toHttpResponse(new Error('pg: connection string leaked'));
    expect(response.statusCode).toBe(ERROR_CODES.INTERNAL);
    expect(response.body.error.code).toBe('INTERNAL');
    expect(response.body.error.message).not.toContain('pg:');
  });

  it('maps the chain-watched provider codes (no webhooks, unresolved recipient)', () => {
    expect(ERROR_CODES.PAYMENT_WEBHOOKS_UNSUPPORTED).toBe(405);
    expect(ERROR_CODES.PAYMENT_RECIPIENT_UNRESOLVED).toBe(422);
    expect(httpStatusFor('PAYMENT_WEBHOOKS_UNSUPPORTED')).toBe(405);
    expect(isErrorCode('PAYMENT_RECIPIENT_UNRESOLVED')).toBe(true);

    const noWebhooks = new AppError('PAYMENT_WEBHOOKS_UNSUPPORTED');
    expect(toHttpResponse(noWebhooks)).toEqual({
      statusCode: 405,
      body: {
        error: {
          code: 'PAYMENT_WEBHOOKS_UNSUPPORTED',
          message:
            'This payment provider does not deliver webhooks; settlement is discovered by polling',
        },
      },
    });
    const unresolved = new AppError('PAYMENT_RECIPIENT_UNRESOLVED');
    expect(unresolved.httpStatus).toBe(422);
    expect(unresolved.message).toBe('The merchant payment recipient could not be resolved');
  });

  it('every code has a default message (no code falls through the switch)', () => {
    for (const code of Object.keys(ERROR_CODES)) {
      if (!isErrorCode(code)) throw new Error(`unexpected key ${code}`);
      expect(new AppError(code).message.length, code).toBeGreaterThan(0);
    }
  });

  it('conflictError builds a 409 with details.field (email / slug uniqueness)', () => {
    const pgError = new Error(
      'duplicate key value violates unique constraint "users_email_unique"',
    );
    const error = conflictError('email', undefined, pgError);
    expect(error.code).toBe('CONFLICT');
    expect(error.httpStatus).toBe(409);
    expect(error.cause).toBe(pgError);
    expect(toHttpResponse(error)).toEqual({
      statusCode: 409,
      body: {
        error: { code: 'CONFLICT', message: 'email is already taken', details: { field: 'email' } },
      },
    });
    expect(JSON.stringify(toHttpResponse(error).body)).not.toContain('users_email_unique');
    expect(conflictError('slug', 'that slug is in use').message).toBe('that slug is in use');

    expect(isConflictOnField(error)).toBe(true);
    expect(isConflictOnField(error, 'email')).toBe(true);
    expect(isConflictOnField(error, 'slug')).toBe(false);
    expect(isConflictOnField(new AppError('CONFLICT'))).toBe(false);
    expect(
      isConflictOnField(new AppError('NOT_FOUND', undefined, { details: { field: 'x' } })),
    ).toBe(false);
    expect(isConflictOnField(new Error('CONFLICT'))).toBe(false);
  });

  it('notImplemented names the milestone honestly', () => {
    const error = AppError.notImplemented('checkout', 'M3');
    expect(error.httpStatus).toBe(501);
    expect(error.message).toContain('M3');
    expect(error.toJSON().error.details).toEqual({ milestone: 'M3' });
  });
});

describe('Result helpers', () => {
  it('constructs and inspects', () => {
    const good = ok(1);
    const bad = err('boom');
    expect(isOk(good)).toBe(true);
    expect(isErr(bad)).toBe(true);
    expect(map(good, (n) => n + 1)).toEqual(ok(2));
    expect(mapErr(bad, (e) => e.toUpperCase())).toEqual(err('BOOM'));
    expect(andThen(good, (n) => ok(n * 10))).toEqual(ok(10));
    expect(unwrapOr(bad as never, 7)).toBe(7);
    expect(unwrap(good)).toBe(1);
    expect(() => unwrap(bad)).toThrow('boom');
  });

  it('captures thrown values and rejections', async () => {
    expect(tryCatch(() => 5)).toEqual(ok(5));
    expect(isErr(tryCatch(() => JSON.parse('{')))).toBe(true);
    expect(await fromPromise(Promise.resolve('x'))).toEqual(ok('x'));
    expect(isErr(await fromPromise(Promise.reject(new Error('no'))))).toBe(true);
  });

  it('collects arrays', () => {
    expect(all([ok(1), ok(2)])).toEqual(ok([1, 2]));
    expect(all([ok(1), err('e'), ok(3)])).toEqual(err('e'));
  });
});
