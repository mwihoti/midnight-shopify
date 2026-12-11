/**
 * Column helpers shared by every table so the conventions from plan section 4 are applied
 * uniformly: uuid primary keys generated in Postgres, UTC `timestamptz` audit columns.
 */
import { sql } from 'drizzle-orm';
import { timestamp, uuid } from 'drizzle-orm/pg-core';

/** `id uuid primary key default gen_random_uuid()` (pgcrypto-free; built in since PG 13). */
export const uuidPrimaryKey = () =>
  uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`);

/** `timestamptz` - Postgres stores UTC; the compose file also pins the server timezone to UTC. */
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const createdAt = () => timestamptz('created_at').notNull().defaultNow();
export const updatedAt = () => timestamptz('updated_at').notNull().defaultNow();

/**
 * ISO-4217 code, stored upper-case and validated with a CHECK constraint on each table.
 * `sql.raw` because CHECK expressions are DDL: a bound parameter would be emitted as `$1`.
 */
export const CURRENCY_CHECK_PATTERN = sql.raw(`'^[A-Z]{3}$'`);
