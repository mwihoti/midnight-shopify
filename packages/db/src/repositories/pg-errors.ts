/**
 * Postgres error translation shared by the repositories.
 *
 * postgres.js raises `PostgresError` with SQLSTATE `code` and `constraint_name`; drizzle wraps it in
 * a `DrizzleQueryError` whose `cause` is the driver error. Repositories map the three conditions
 * that are legitimate client-facing outcomes onto `AppError` so the API never has to inspect
 * SQLSTATEs:
 *   - 23505 unique_violation on a known constraint -> `CONFLICT` with `details.field`
 *   - 23514 check_violation on a known constraint  -> `VALIDATION_FAILED` with `details.field`
 *   - 42501 insufficient_privilege (an RLS WITH CHECK refusal) -> `FORBIDDEN` when the caller opts in
 * Everything else is rethrown untouched: it is a bug or an outage, not a client condition.
 *
 * The CHECK branch is a backstop, not a user path (M2 design section 5.3): price, hash, size and
 * state shapes are validated in zod at the API edge, so a 23514 reaching here means a validator and
 * a constraint disagree. Mapping it is still worth it - before M2 those violations surfaced as raw
 * driver errors, i.e. an opaque HTTP 500.
 */
import { AppError } from '@veilcommerce/shared';

export const PG_UNIQUE_VIOLATION = '23505';
export const PG_CHECK_VIOLATION = '23514';
export const PG_INSUFFICIENT_PRIVILEGE = '42501';

interface PgErrorShape {
  code?: unknown;
  constraint_name?: unknown;
  cause?: unknown;
}

function unwrap(error: unknown): PgErrorShape | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const shape = current as PgErrorShape;
    if (typeof shape.code === 'string') return shape;
    current = shape.cause;
  }
  return undefined;
}

/** SQLSTATE of a driver error, unwrapping drizzle's wrapper. */
export function pgErrorCode(error: unknown): string | undefined {
  const shape = unwrap(error);
  return typeof shape?.code === 'string' ? shape.code : undefined;
}

/** Violated constraint name of a driver error, when Postgres reported one. */
export function pgConstraintName(error: unknown): string | undefined {
  const shape = unwrap(error);
  return typeof shape?.constraint_name === 'string' ? shape.constraint_name : undefined;
}

export interface TranslatePgErrorOptions {
  /** `constraint name -> details.field` for unique violations that are client conflicts. */
  unique?: Record<string, string>;
  /**
   * `constraint name -> details.field` for CHECK violations. The driver reports the constraint in
   * `constraint_name` (snake case), unwrapped from `DrizzleQueryError.cause`.
   */
  check?: Record<string, string>;
  /** Map an RLS refusal (42501) to FORBIDDEN. Only where the caller is a user acting on a row. */
  rlsAsForbidden?: boolean;
  /** Message for the FORBIDDEN error (never includes client input). */
  forbiddenMessage?: string;
}

/**
 * Rethrow `error` as the matching `AppError`, or unchanged when it is not a mapped condition.
 * Written as `never` so it can be used in a `catch` as `translatePgError(error, ...)`.
 */
export function translatePgError(error: unknown, options: TranslatePgErrorOptions): never {
  const code = pgErrorCode(error);
  if (code === PG_UNIQUE_VIOLATION && options.unique) {
    const constraint = pgConstraintName(error);
    const field = constraint === undefined ? undefined : options.unique[constraint];
    if (field !== undefined) {
      throw new AppError('CONFLICT', `${field} is already taken`, {
        details: { field },
        cause: error,
      });
    }
  }
  if (code === PG_CHECK_VIOLATION && options.check) {
    const constraint = pgConstraintName(error);
    const field = constraint === undefined ? undefined : options.check[constraint];
    if (field !== undefined) {
      throw new AppError('VALIDATION_FAILED', `${field} is not valid`, {
        details: { field },
        cause: error,
      });
    }
  }
  if (code === PG_INSUFFICIENT_PRIVILEGE && options.rlsAsForbidden) {
    throw new AppError(
      'FORBIDDEN',
      options.forbiddenMessage ?? 'the caller may not write this row',
      { details: { reason: 'rls' }, cause: error },
    );
  }
  throw error;
}
