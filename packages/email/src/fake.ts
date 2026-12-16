/**
 * `fake` adapter (M4 design, docs/M4_DESIGN.md §7): a visibly labelled SIMULATION, never a
 * provider. Same construction guard as `@veilcommerce/payments`' `createFakeAdapter` - refuses to
 * construct outside `APP_ENV=local` or `NODE_ENV=test` - and the same reason: nothing here may
 * ever be mistaken for a delivered e-mail outside a sandbox or a test run.
 *
 * Records every send in an in-process array instead of delivering anything, so a test can assert
 * on exact message content (a magic-link URL, a receipt total) with no network and no real inbox.
 */
import { AppError } from '@veilcommerce/shared';

import type { EmailAdapter, EmailMessage, SendResult } from './adapter.js';

export interface FakeEmailAdapterOptions {
  appEnv?: string | undefined;
  nodeEnv?: string | undefined;
}

function defaultAppEnv(): string {
  const env = typeof process === 'undefined' ? undefined : process.env['APP_ENV'];
  return env === undefined || env === '' ? 'local' : env;
}

function defaultNodeEnv(): string {
  const env =
    typeof process === 'undefined'
      ? undefined
      : (process.env as Record<string, string | undefined>)['NODE_ENV'];
  return env === undefined || env === '' ? 'development' : env;
}

export interface FakeEmailAdapter extends EmailAdapter {
  readonly provider: 'fake';
