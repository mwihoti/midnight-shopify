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
  readonly isSimulation: true;
  /** Every message sent through this adapter instance, oldest first. Test-only inspection. */
  readonly sent: readonly EmailMessage[];
}

/** Build the fake adapter. Throws if the process is not a sandbox / test environment. */
export function createFakeEmailAdapter(options: FakeEmailAdapterOptions = {}): FakeEmailAdapter {
  const appEnv = options.appEnv ?? defaultAppEnv();
  const nodeEnv = options.nodeEnv ?? defaultNodeEnv();
  if (appEnv !== 'local' && nodeEnv !== 'test') {
    throw new AppError(
      'FORBIDDEN',
      `createFakeEmailAdapter: the fake provider is a SIMULATION and is refused outside APP_ENV=local or NODE_ENV=test (got APP_ENV="${appEnv}", NODE_ENV="${nodeEnv}")`,
      { details: { provider: 'fake', appEnv, nodeEnv } },
    );
  }
  const sent: EmailMessage[] = [];

  async function send(message: EmailMessage): Promise<SendResult> {
    sent.push(message);
    return { provider: 'fake' };
  }

  return {
    provider: 'fake',
    isSimulation: true,
    send,
    get sent(): readonly EmailMessage[] {
      return sent;
    },
  };
}
